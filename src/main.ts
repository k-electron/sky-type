import '@fontsource/saira/latin-300.css';
import '@fontsource/saira/latin-400.css';
import '@fontsource/saira/latin-500.css';
import '@fontsource/saira/latin-600.css';
import '@fontsource/geist-mono/latin-400.css';
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { type Ascent, createAscent, LINGER, RESULTS_AT, SKIP_AFTER } from './ascent.ts';
import { type AssistName, type Assists, createAssists } from './assists.ts';
import { createAudio } from './audio.ts';
import { fingerFor, handFor } from './hud/hands.ts';
import { createKeyboardHud, type Heat } from './hud/keyboard.ts';
import { createOverlay } from './hud/overlay.ts';
import {
  computeLayout,
  depthAt,
  FOV,
  KEY,
  type Key,
  keyInWorld,
  type Layout,
  muzzle,
} from './layout.ts';
import { buildSequence, LEVEL, type Target } from './level.ts';
import { type Phase, Run, type RunEvent } from './run.ts';
import { createCockpit } from './world/cockpit.ts';
import { createEnvironment } from './world/environment.ts';
import { createFireworks } from './world/fireworks.ts';
import { createFleet } from './world/ships.ts';
import type { FrameState, Ship } from './world/types.ts';
import { createWeapons } from './world/weapons.ts';

const LOOKAHEAD = 7; // ships visible behind the one in range
const BEST_KEY = 'sky-type:last-light:best';

/** The best flight so far, as stored. `kills` is when each ship was shot. */
interface Best {
  wpm: number;
  /** Written, never read back, so never checked. */
  accuracy?: number;
  kills: number[];
}

/** The state of the game, as `render_game_to_text` writes it out. */
interface GameState {
  phase: Phase;
  index: number;
  inRange: boolean;
  duds: number;
  streak: number;
  paused: boolean;
  results: boolean;
  canFlyAgain: boolean;
  expected: string | null;
  time: number;
  flight: number;
  text: string;
  assists: Record<AssistName, number>;
  ships: Pick<Ship, 'color' | 'shown'>[];
  layout: Pick<Layout, 'width' | 'u' | 'board'>;
  docked: { ship: Box; key: Box } | null;
}
type Box = [left: number, top: number, right: number, bottom: number];

/** The insides, on `__sky` in the dev server. */
interface Insides {
  assists: Assists;
  ascent: Ascent;
  readonly run: Run;
  readonly layout: Layout;
  readonly scale: number;
  camera: THREE.PerspectiveCamera;
  scene: THREE.Scene;
  renderer: THREE.WebGLRenderer;
  fleet: ReturnType<typeof createFleet>;
  hands: Awaited<ReturnType<typeof createKeyboardHud>>['hands'];
  weapons: ReturnType<typeof createWeapons>;
  seq: Target[];
  convoy(): Ship[];
  stepFrame(dt: number, wall?: number): void;
  redraw(): void;
  THREE: typeof THREE;
}

declare global {
  interface Window {
    render_game_to_text?: () => string;
    __sky?: Insides;
  }
}

const stage = document.querySelector('#stage') as HTMLElement;
const seq = buildSequence(LEVEL.lines);
let layout = computeLayout(innerWidth, innerHeight);

// ---- renderer ----
const renderer = new THREE.WebGLRenderer({
  canvas: document.querySelector('#world') as HTMLCanvasElement,
  antialias: false,
  powerPreference: 'high-performance',
});
renderer.toneMapping = THREE.NeutralToneMapping; // keeps hues true, so a ship matches its key
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x05070a);
const camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 4000); // never moves: ships are aligned to it
const composer = new EffectComposer(
  renderer,
  new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 4 }),
);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(4, 4), 0.5, 0.5, 0.8);
composer.addPass(bloom);
composer.addPass(new OutputPass());

const environment = createEnvironment({ scene, camera, renderer, layout });
const cockpit = createCockpit({ scene, camera, renderer, layout });
const fleet = createFleet({ scene, camera, renderer, layout });
const weapons = createWeapons({ scene, camera, renderer, layout });
const audio = createAudio();
const fireworks = createFireworks({ scene, onBurst: (e) => audio.pop(e) });
const ascent = createAscent();
const assists = createAssists(LEVEL.assists, seq, (cues) =>
  audio.fail({
    seconds: Math.max(...cues.map((c) => c.flicker)),
    deep: cues.some((c) => c.name !== 'colour'),
  }),
);
const keyboard = await createKeyboardHud({
  canvas: document.querySelector('#hud') as HTMLCanvasElement,
});

// ---- game ----
let run: Run,
  paused = false,
  best = loadBest(),
  shake = 0,
  lean = 0,
  resultsUp = false,
  resultsFor = 0,
  boot = 0,
  helpers = 1,
  speed = 0.3,
  ghostAt = 0,
  handsShown = 0;
let calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

function loadBest(): Best | null {
  try {
    // With nothing stored this parses null. What is stored is trusted only as far as the next line.
    const b = JSON.parse(localStorage.getItem(BEST_KEY) as string) as Partial<Best> | null;
    // a finite wpm means there is a b
    return Number.isFinite(b?.wpm) && (b as Partial<Best>).kills?.length === seq.length
      ? (b as Best)
      : null;
  } catch {
    return null;
  }
}

function onEvent(...[type, e]: RunEvent) {
  if (type === 'range') audio.range();
  if (type === 'kill') {
    const key = KEY[e.code] as Key;
    const p = keyInWorld(layout, e.code);
    const hand = handFor(seq, e.i, e.code);
    const endsWord = e.code === 'Space',
      color = assists.paint(key.color);
    fleet.shatter({
      ...p,
      i: e.i,
      code: e.code,
      color: key.color,
      from: muzzle(layout, hand),
      heat: run.heat,
      rhythm: Math.min(run.rhythm, run.pace),
    });
    weapons.hit({ ...p, color, hand, heat: run.heat, endsWord });
    environment.hit(color, run.heat);
    cockpit.recoil(hand);
    keyboard.press(e.code);
    audio.hit({
      heat: run.heat,
      streak: e.streak,
      pan: p.x / 8,
      endsWord,
      char: e.char,
      index: e.i,
      last: e.last,
    });
    shake = Math.min(1, shake + (endsWord ? 0.3 : 0.14));
    lean += (key.hand === 'L' ? -1 : key.hand === 'R' ? 1 : 0) * 0.25;
  }
  if (type === 'dud') {
    const p = keyInWorld(layout, e.code);
    const hand = handFor(seq, e.expected.i, e.code); // the side that key belongs to, whatever was expected
    weapons.dud({ ...p, hand, ship: run.inRange ? keyInWorld(layout, e.expected.code) : null });
    cockpit.recoil(hand);
    keyboard.wrong(e.code);
    audio.dud({ pan: hand === 'L' ? -0.6 : 0.6 });
  }
  if (type === 'done') {
    resultsUp = false;
    overlay.screen('ending'); // no panel yet: clear the text away and let the finale play
    ascent.reset(calm);
    fireworks.start();
    environment.celebrate();
    audio.finale();
  }
}

/** The results stay a moment before Enter can leave them. */
const canFlyAgain = () => resultsUp && resultsFor > LINGER;

function newRun() {
  run = new Run(seq, onEvent);
  if (assists.keyboard < 1) boot = 0; // power comes back the way it first came on
  assists.reset();
  if (ascent.t > 0) {
    ascent.reset(false);
    fireworks.clear();
    environment.arrive();
  }
  keyboard.setHeat(null);
  resultsUp = false;
  ghostAt = 0;
}

function launch() {
  audio.unlock();
  if (run.phase !== 'ready') newRun();
  paused = false;
  overlay.screen(null);
  audio.start();
  run.start();
}

function setPaused(p: boolean) {
  if (!p) (document.activeElement as HTMLElement | null)?.blur(); // or the next space would press a menu button
  if (p === paused || (p && (run.phase === 'ready' || resultsUp))) return;
  paused = p;
  overlay.screen(p ? 'pause' : run.phase === 'done' ? 'ending' : null);
  p ? audio.pause() : audio.resume();
}

function showResults() {
  resultsUp = true;
  resultsFor = 0;
  if (ascent.t < RESULTS_AT) {
    ascent.finish();
    fireworks.clear();
    environment.arrive();
    audio.land();
  } // skipped: cut to space through the dark
  boot = 0;
  assists.restore(); // the keyboard is where the slow keys are shown
  const wpm = run.wpm;
  const slow = run.slowKeys();
  const heat: Heat = Object.fromEntries(
    Object.keys(KEY).map((c): [string, Heat[string]] => [c, [0x4a5878, 0.02]]), // keys the level never used
  );
  for (const code of Object.keys(run.perKey)) heat[code] = [0xb4c2ce, 0.16];
  slow.forEach((code, i) => {
    heat[code] = [0xff4030, 1 - i * 0.15];
  });
  keyboard.setHeat(heat);
  best = loadBest() ?? best; // another tab may have flown since
  const isBest = !best || wpm > best.wpm;
  overlay.results({ wpm, accuracy: run.accuracy, bestStreak: run.bestStreak, best, isBest, slow });
  if (isBest) {
    best = { wpm, accuracy: run.accuracy, kills: run.kills.map((t) => +t.toFixed(3)) };
    try {
      localStorage.setItem(BEST_KEY, JSON.stringify(best));
    } catch {
      /* private mode: play on without a saved best */
    }
  }
  overlay.screen('results');
}

const overlay = createOverlay(document.querySelector('#overlay') as HTMLElement, {
  level: LEVEL,
  on: {
    start: launch,
    again: launch,
    resume: () => setPaused(false),
    restart: () => {
      newRun();
      launch();
    },
    mute: () => {
      audio.setMuted(!audio.muted);
      overlay.setting('mute', !audio.muted);
    },
    calm: () => {
      calm = !calm;
      overlay.setting('calm', !calm);
    },
  },
});
overlay.setting('calm', !calm);
overlay.setting('mute', !audio.muted);

addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return; // leave browser shortcuts alone
  if (e.code === 'Tab' && (paused || run.phase === 'ready' || resultsUp)) return; // menus stay reachable
  // the window and the document have no closest
  const onButton =
    (e.target as Partial<Element>).closest?.('button') &&
    (e.code === 'Enter' || e.code === 'Space');
  if (onButton) {
    e.preventDefault();
    if (!e.repeat) ((e.target as Element).closest('button') as HTMLButtonElement).click();
    return;
  } // on the way down, so no letter typed before the release is lost
  if (KEY[e.code]) e.preventDefault(); // space scrolls, ' and / open quick find
  if (e.repeat) return;
  if (e.code === 'Escape') {
    setPaused(!paused);
    return;
  }
  if (paused) {
    if (e.code === 'Enter') setPaused(false);
    return;
  }
  if (run.phase === 'ready') {
    if (e.code === 'Space' || e.code === 'Enter') launch();
    return;
  }
  if (run.phase === 'done') {
    if (e.code === 'Enter') {
      if (resultsUp) {
        if (canFlyAgain()) launch();
      } else if (ascent.t > SKIP_AFTER) showResults();
    }
    return;
  }
  run.press(e.code);
});
addEventListener('blur', () => setPaused(true));
document.addEventListener('visibilitychange', () => {
  if (document.hidden) setPaused(true);
});

// ---- resolution ----
let scale = 1,
  factor = 1,
  dirty = true;
function resize() {
  layout = computeLayout(innerWidth, innerHeight);
  scale = Math.min(devicePixelRatio || 1, 1.5) * factor;
  dirty = true; // redraw once even if paused
  camera.aspect = layout.width / layout.height;
  // Slide the picture, never tilt the camera: the view axis lands on the vanishing point and
  // ships keep their exact on-screen size at every key.
  camera.setViewOffset(
    layout.width,
    layout.height,
    0,
    layout.height / 2 - layout.vanish.y,
    layout.width,
    layout.height,
  );
  renderer.setPixelRatio(scale);
  renderer.setSize(layout.width, layout.height, false);
  composer.setPixelRatio(scale);
  composer.setSize(layout.width, layout.height);
  for (const part of [environment, cockpit, fleet, weapons, keyboard, overlay]) part.resize(layout);
}
addEventListener('resize', resize);
(function watchDensity() {
  matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener(
    'change',
    () => {
      resize();
      watchDensity();
    },
    { once: true },
  );
})();
for (const c of document.querySelectorAll('#stage canvas')) {
  c.addEventListener('webglcontextlost', () => setPaused(true));
  c.addEventListener('webglcontextrestored', () => {
    dirty = true;
  });
}

// ---- frame ----
function convoy() {
  const out: Ship[] = [];
  const from = Math.max(0, run.head);
  const to = Math.min(seq.length - 1, Math.floor(run.front) + LOOKAHEAD);
  for (let i = from; i <= to; i++) {
    const s = seq[i],
      ahead = run.ahead(i);
    out.push({
      i,
      char: s.char,
      code: s.code,
      ahead,
      depth: depthAt(ahead),
      ...keyInWorld(layout, s.code),
      color: (KEY[s.code] as Key).color,
      shown: assists.paint((KEY[s.code] as Key).color),
      inRange: run.inRange && i === run.head,
    });
  }
  return out;
}

const timer = new THREE.Timer();
timer.connect(document);
let clock = 0;
newRun();
resize();
overlay.screen('title');
// Build every shader now, not on the first shot.
renderer.setRenderTarget(composer.renderTarget1);
renderer.compile(scene, camera);
renderer.setRenderTarget(null);

function stepFrame(dt: number, wall = dt) {
  if (!paused) {
    clock += dt;
    run.update(dt, wall);
    if (!resultsUp) assists.update(dt, run.head, calm);
    boot = Math.min(1, boot + dt / 1.1);
    if (run.phase === 'done') {
      ascent.update(dt);
      if (resultsUp) resultsFor += dt;
      if (ascent.t > RESULTS_AT && !resultsUp) showResults();
    }
    helpers = run.phase === 'done' && !resultsUp ? Math.max(0, helpers - dt / 0.4) : 1; // nothing but the view on the way up
    const surge = run.phase === 'playing' && run.pending ? Math.min(1, run.speed / 40) : 0; // the city goes by faster while the convoy catches up
    const want =
      run.phase === 'ready'
        ? 0.25
        : run.phase === 'done'
          ? 1
          : 0.4 + 0.6 * Math.max(run.heat, surge);
    speed += (want - speed) * Math.min(1, dt * (surge ? 5 : 1.5));
    lean *= Math.exp(-dt * 2.2);
    shake = Math.max(0, shake - dt * 2.6);
    audio.update({ heat: run.heat, rhythm: run.rhythm, phase: run.phase });
    // Shake moves world and HUD as one sheet, so ships never slide off their keys.
    const k = calm ? 0 : shake * shake * 5 + (run.phase === 'done' ? ascent.thrust * 0.9 : 0);
    stage.style.transform =
      k > 0.02 ? `translate3d(${Math.sin(clock * 71) * k}px,${Math.sin(clock * 93) * k}px,0)` : '';
  }
  if (!paused || dirty) {
    const step = paused ? 0 : dt;
    const s: FrameState = {
      speed,
      heat: run.heat,
      lean,
      phase: run.phase,
      calm,
      paint: assists.paint,
      legend: assists.keyboard,
      ascent,
    };
    environment.update(step, clock, s);
    cockpit.update(step, clock, s);
    fleet.update(step, clock, convoy(), s);
    weapons.update(step, clock, s);
    fireworks.update(step, ascent, calm);
    composer.render(step);
    dirty = false;
  }
  const head = run.phase === 'playing' || run.phase === 'intro' ? seq[run.head] : null;
  // Hands leave for the results, where the keyboard is a report. On the title they are only hinted at.
  if (!paused) {
    const want = run.phase === 'done' ? 0 : run.phase === 'ready' ? 0.55 : 1;
    handsShown += (want - handsShown) * Math.min(1, dt * 5);
  }
  keyboard.update(paused ? 0 : dt, clock, {
    hands: {
      job: head ? { id: run.head, code: head.code, ...fingerFor(seq, run.head) } : null,
      show: handsShown * assists.hands,
    },
    targetCode: run.inRange ? head?.code : null,
    nearCode: head && !run.inRange ? head.code : null,
    nearness: head ? Math.max(0, 1 - (run.head - run.front)) : 0,
    boot,
    dim: paused ? 0.45 : 1,
    power: assists.keyboard * helpers,
  });
  const racing = best && (run.phase === 'playing' || run.phase === 'done');
  while (racing && (best as Best).kills[ghostAt] <= run.time) ghostAt++;
  overlay.update(run, racing ? ghostAt : null, assists.paint);
}

function frame() {
  timer.update();
  const raw = Math.max(timer.getDelta(), 0);
  if (!paused && raw < 0.25) governResolution(raw); // before drawing: resizing clears the canvas
  stepFrame(Math.min(raw, 0.1), raw);
}

// Trade resolution for frame rate, but only where that works. Step down while frames are slow;
// if even the floor is slow, the pixels were not the cost, so go back to the sharpest
// setting that was about as fast.
type Try = { factor: number; mean: number };
const pace = { sum: 0, n: 0, tried: [] as Try[], settled: false };
function governResolution(raw: number) {
  if (pace.settled) return;
  pace.sum += raw;
  if (++pace.n < 90) return;
  const mean = pace.sum / pace.n;
  pace.sum = pace.n = 0;
  if (mean <= 0.021) {
    pace.tried.length = 0;
    return;
  }
  pace.tried.push({ factor, mean });
  if (factor > 0.5) factor = Math.max(0.5, factor * 0.8);
  else {
    factor = (pace.tried.find((t) => t.mean <= mean * 1.1) as Try).factor;
    pace.settled = true;
  }
  resize();
}
renderer.setAnimationLoop(frame);

// The state of the game, for the browser journeys and tools. On in the dev server and in the
// journeys' `--mode journeys` build, and in no other.
if (import.meta.env.DEV || import.meta.env.MODE === 'journeys') {
  // The ship in range and the key it should be filling, each [left, top, right, bottom] in CSS px.
  const docked = (): GameState['docked'] => {
    const points = fleet.vertices(run.head).map((v) => v.project(camera));
    const xs = points.map((p) => ((p.x + 1) / 2) * layout.width);
    const ys = points.map((p) => ((1 - p.y) / 2) * layout.height);
    const key = layout.rects[seq[run.head].code];
    return {
      ship: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
      key: [key.left, key.top, key.left + key.w, key.top + key.h],
    };
  };
  window.render_game_to_text = () =>
    JSON.stringify({
      phase: run.phase,
      index: run.head,
      inRange: run.inRange,
      duds: run.duds,
      streak: run.streak,
      paused,
      results: resultsUp,
      canFlyAgain: canFlyAgain(),
      expected: run.expected?.code ?? null,
      time: run.time,
      flight: ascent.t, // seconds into the flight that follows the last shot
      text: seq.map((s) => s.char).join(''),
      assists: { keyboard: assists.keyboard, hands: assists.hands, colour: assists.colour },
      // each ship's finger colour, and the colour it is drawn in
      ships: convoy().map(({ color, shown }) => ({ color, shown })),
      layout: { width: layout.width, u: layout.u, board: layout.board },
      docked: run.inRange ? docked() : null,
    } satisfies GameState);
}

// The insides, for the tools run by hand against the dev server.
if (import.meta.env.DEV) {
  window.__sky = {
    assists,
    ascent,
    get run() {
      return run;
    },
    get layout() {
      return layout;
    },
    get scale() {
      return scale;
    },
    camera,
    scene,
    renderer,
    fleet,
    hands: keyboard.hands,
    weapons,
    seq,
    convoy,
    stepFrame,
    redraw: () => composer.render(0),
    THREE,
  };
}
