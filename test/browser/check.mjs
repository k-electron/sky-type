// Browser checks against a running dev server, through real key events. Reads state, never writes it.
//   node test/browser/check.mjs [outDir] [part]      URL=http://127.0.0.1:5173
// With no part, every part runs at once in its own process.
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
import { mkdir } from 'node:fs/promises';

const url = process.env.URL ?? 'http://127.0.0.1:5173';
const [, , out, part] = process.argv;
const SIZES = {
  '1024x600': [1024, 600, 1],
  '1280x720': [1280, 720, 2],
  '1920x1080': [1920, 1080, 1],
};
const PARTS = [...Object.keys(SIZES), 'rules', 'guns', 'assists', 'launch', 'finish'];
if (!part) {
  const codes = await Promise.all(
    PARTS.map(
      (name) =>
        new Promise((done) => {
          let text = '';
          const c = spawn(process.execPath, [process.argv[1], out ?? '', name]);
          c.stdout.on('data', (d) => (text += d));
          c.stderr.on('data', (d) => (text += d));
          c.on('close', (code) => {
            console.log(`-- ${name}\n${text.trimEnd()}`);
            done(code);
          });
        }),
    ),
  );
  process.exit(codes.some(Boolean) ? 1 : 0);
}
if (out) await mkdir(out, { recursive: true });
const browser = await chromium.launch({
  channel: 'chrome',
  args: ['--use-angle=metal', '--enable-gpu', '--mute-audio'],
});
let failed = 0;
const ok = (name, pass, detail = '') => {
  if (!pass) failed++;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name} ${detail}`);
};
const state = (p) => p.evaluate(() => JSON.parse(window.render_game_to_text()));
const until = (p, want) =>
  p.waitForFunction(
    (w) => {
      const s = JSON.parse(window.render_game_to_text());
      return Object.entries(w).every(([k, v]) => s[k] === v);
    },
    want,
    { timeout: 15000 },
  );
const shot = (p, n) => (out ? p.screenshot({ path: `${out}/${n}.png` }) : null);

async function open(viewport, deviceScaleFactor = 1) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  page.on('console', (m) => {
    if (['error', 'warning'].includes(m.type())) page.errors.push(m.text());
  });
  await page.goto(url);
  await page.waitForFunction(() => window.__sky);
  // Watch every frame for the "only one ship in shoot range" rule and the worst frame.
  await page.evaluate(() => {
    window.__watch = { maxInRange: 0, frames: 0, past: 0, dts: [] };
    let prev = performance.now();
    const tick = (now) => {
      const { run, convoy } = window.__sky;
      const near = convoy().filter((s) => s.depth <= 12.0001).length;
      const w = window.__watch;
      w.frames++;
      w.maxInRange = Math.max(w.maxInRange, near);
      if (run.front > run.head) w.past++;
      w.dts.push(now - prev);
      prev = now;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  return page;
}

// How far the docked ship's outline is from its key, in px, worst side.
const overlap = (p) =>
  p.evaluate(() => {
    const { run, layout, camera, fleet, seq } = window.__sky;
    const vs = fleet.vertices(run.head);
    if (!vs.length) return { code: seq[run.head].code, off: 999 };
    const b = { l: 1e9, t: 1e9, r: -1e9, b: -1e9 };
    for (const v of vs) {
      const q = v.clone().project(camera);
      const x = ((q.x + 1) / 2) * layout.width,
        y = ((1 - q.y) / 2) * layout.height;
      b.l = Math.min(b.l, x);
      b.r = Math.max(b.r, x);
      b.t = Math.min(b.t, y);
      b.b = Math.max(b.b, y);
    }
    const k = layout.rects[seq[run.head].code];
    return {
      code: seq[run.head].code,
      off: Math.max(
        Math.abs(b.l - k.left),
        Math.abs(b.r - k.left - k.w),
        Math.abs(b.t - k.top),
        Math.abs(b.b - k.top - k.h),
      ),
    };
  });

// The lit finger is the one the key's colour asks for, and its tip is inside that key.
const fingerOnKey = (p) =>
  p.evaluate(() => {
    const { run, layout, seq, hands, convoy } = window.__sky;
    const r = layout.rects[seq[run.head].code],
      lit = hands.tips().reduce((a, b) => (b.glow > a.glow ? b : a));
    const x = layout.board.left + lit.tip[0] * layout.u,
      y = layout.board.top + lit.tip[1] * layout.u;
    const colour = {
      pinky: 0xff3b8d,
      ring: 0xff9a3c,
      middle: 0xb6ff3c,
      index: 0x22e6ff,
      thumb: 0xb78bff,
    }[lit.finger];
    return (
      lit.glow > 0.95 &&
      colour === convoy()[0].color &&
      x > r.left &&
      x < r.left + r.w &&
      y > r.top &&
      y < r.top + r.h
    );
  });

const frames = (p, n = 2) =>
  p.evaluate(
    (k) =>
      new Promise((r) => {
        const f = () => (k-- ? requestAnimationFrame(f) : r());
        f();
      }),
    n,
  );
const codesOf = (p) => p.evaluate(() => window.__sky.seq.map((s) => s.code));

/** Rollover typing: the next key goes down before the last one comes up. */
async function burst(p, codes, from, to, ms) {
  let prev = null;
  const t0 = Date.now();
  for (let i = from; i < to; i++) {
    if (prev === codes[i]) {
      await p.keyboard.up(prev);
      prev = null;
    }
    await p.keyboard.down(codes[i]);
    if (prev) await p.keyboard.up(prev);
    prev = codes[i];
    await p.waitForTimeout(Math.max(0, (i - from + 1) * ms - (Date.now() - t0)));
  }
  if (prev) await p.keyboard.up(prev);
}

// Outline against key for every key the level uses, including after a mid-level resize.
if (SIZES[part]) {
  const [w, h, d] = SIZES[part];
  const p = await open({ width: w, height: h }, d);
  await shot(p, `title-${part}`);
  await p.keyboard.press('Space');
  const codes = await codesOf(p);
  const worst = {},
    astray = [];
  let at = 0;
  const measure = async (i) => {
    await burst(p, codes, at, i, 60);
    await until(p, { index: i, inRange: true });
    await frames(p);
    const o = await overlap(p);
    worst[o.code] = Math.max(worst[o.code] ?? 0, o.off);
    if (!(await fingerOnKey(p))) astray.push(o.code);
    at = i;
  };
  await until(p, { index: 0, inRange: true });
  for (let i = 0; i < codes.length; i++)
    if (codes.indexOf(codes[i]) === i) {
      await measure(i);
      if (i === 0 || i === 4 || i === 8) await shot(p, `range-${part}-${codes[i]}`);
    }
  const max = Math.max(...Object.values(worst));
  ok('the right fingertip is on the key', !astray.length, astray.join(' '));
  ok(
    'ship outline matches key',
    max <= 2,
    `worst ${max.toFixed(2)}px over ${Object.keys(worst).length} keys`,
  );
  await p.setViewportSize({ width: 1100, height: 760 });
  await frames(p, 4);
  const o = await overlap(p);
  ok('still matches after a resize', o.off <= 2, `${o.off.toFixed(2)}px`);
  const axis = await p.evaluate(() => {
    const { camera, layout, THREE } = window.__sky;
    const q = new THREE.Vector3(0, 0, -3000).project(camera);
    return Math.hypot(
      ((q.x + 1) / 2) * layout.width - layout.vanish.x,
      ((1 - q.y) / 2) * layout.height - layout.vanish.y,
    );
  });
  ok('ships come from the vanishing point', axis < 0.01, `${axis.toFixed(3)}px off`);
  const watch = await p.evaluate(() => window.__watch);
  ok(
    'one ship in range at most',
    watch.maxInRange === 1 && watch.past === 0,
    `${watch.frames} frames`,
  );
  ok('no browser errors', !p.errors.length, p.errors.slice(0, 3).join(' | '));
}

if (part === 'rules') {
  const p = await open({ width: 1280, height: 720 });
  await p.keyboard.down('Space'); // still held when play begins
  await until(p, { inRange: true });
  for (let i = 0; i < 5; i++) await p.keyboard.down('Space'); // OS key repeat
  ok('held launch key does nothing', (await state(p)).duds === 0);
  await p.keyboard.up('Space');
  await p.keyboard.press('KeyP');
  await frames(p, 1);
  await shot(p, 'dud');
  await p.waitForTimeout(500);
  let s = await state(p);
  ok('wrong key: dud, ship waits', s.duds === 1 && s.index === 0 && s.inRange);
  await p.keyboard.press('Backspace');
  await p.keyboard.press('Shift');
  ok('modifiers are inert', (await state(p)).duds === 1);
  await p.keyboard.press('KeyW');
  await p.keyboard.press('KeyA'); // A lands before its ship
  await until(p, { index: 2 });
  await p.keyboard.press('Escape');
  await p.keyboard.press('KeyK');
  await shot(p, 'pause');
  s = await state(p);
  ok('pause swallows keys', s.paused && s.index === 2 && s.duds === 1);
  await p.keyboard.press('Enter');
  await until(p, { inRange: true });
  ok('resume carries on', (await state(p)).index === 2);
  ok('no browser errors', !p.errors.length, p.errors.slice(0, 3).join(' | '));
}

// Reads the beams really drawn: every shot, right or wrong, leaves one gun, on the side of the hand that presses that key.
if (part === 'guns') {
  const p = await open({ width: 1280, height: 720 });
  await p.evaluate(() => {
    const { weapons, scene } = window.__sky;
    let a;
    scene.traverse((o) => {
      if (o.geometry?.attributes.aB) a = o.geometry.attributes;
    });
    window.__guns = [];
    for (const kind of ['hit', 'dud']) {
      const fire = weapons[kind];
      weapons[kind] = (o) => {
        const was = Array.from(a.aLife.array);
        fire(o);
        const fresh = Array.from({ length: a.aA.count }, (_, i) => i).filter(
          (i) => a.aLife.array[i * 4 + 3] !== was[i * 4 + 3] && Math.abs(a.aA.getZ(i) + 5) < 0.01,
        );
        window.__guns.push(kind + fresh.map((i) => (a.aA.getX(i) < 0 ? 'L' : 'R')).join(''));
      };
    }
  });
  const side = (code) => ('QWERTASDFGZXCVB'.includes(code.at(-1)) ? 'L' : 'R');
  await p.keyboard.press('Space');
  await until(p, { index: 0, inRange: true });
  const codes = await codesOf(p),
    want = [];
  for (const c of ['KeyE', 'KeyU', 'KeyB', 'KeyY', 'KeyQ', 'KeyP']) {
    await p.keyboard.press(c);
    want.push(`dud${side(c)}`);
  } // W is wanted
  await p.keyboard.press('Space');
  want.push('dudR'); // nothing typed yet: the right thumb, though W is on the left
  let before = 'L';
  for (const c of codes) {
    // a space comes from the hand that did not just type
    if (c === 'Space') want.push(`hit${before === 'L' ? 'R' : 'L'}`);
    else {
      before = side(c);
      want.push(`hit${before}`);
    }
  }
  await burst(p, codes, 0, codes.length, 80);
  await until(p, { phase: 'done' });
  const got = await p.evaluate(() => window.__guns),
    bad = want.map((w, i) => (w === got[i] ? '' : `${i}: ${got[i]} not ${w}`)).filter(Boolean);
  ok(
    'every shot leaves the gun of the hand that pressed',
    got.length === want.length && !bad.length,
    `${got.length} shots ${bad.slice(0, 4).join(', ')}`,
  );
  ok('no browser errors', !p.errors.length, p.errors.slice(0, 3).join(' | '));
}

// Someone who types from the instant they launch, without waiting for a ship to arrive.
if (part === 'launch') {
  const p = await open({ width: 1280, height: 720 });
  const codes = await codesOf(p);
  await p.keyboard.press('Space');
  await p.keyboard.press('Space'); // a double tap
  await burst(p, codes, 0, 40, 80); // 150 wpm
  await frames(p, 4);
  let s = await state(p);
  ok(
    '150 wpm from the first instant: every key counts',
    s.index >= 39 && s.duds === 0,
    `ship ${s.index} of 40, ${s.duds} misses`,
  );
  await p.keyboard.press('Escape');
  await p.click('[data-do=restart]');
  await p.keyboard.press(codes[0]);
  await p.keyboard.press('KeyP');
  await frames(p, 25);
  s = await state(p);
  ok('after a restart too, and once begun a wrong key is a miss', s.index === 1 && s.duds === 1);
  const watch = await p.evaluate(() => window.__watch);
  ok(
    'one ship in range at most',
    watch.maxInRange === 1 && watch.past === 0,
    `${watch.frames} frames`,
  );
  await p.reload();
  await p.waitForFunction(() => window.__sky);
  await p.focus('[data-do=start]');
  await p.keyboard.down('Space');
  await p.keyboard.press(codes[0]);
  await p.keyboard.up('Space');
  await p.keyboard.press(codes[1]);
  await frames(p, 30);
  s = await state(p);
  ok(
    'launched from the button, a letter typed before space is released still counts',
    s.index === 2 && s.duds === 0,
    `ship ${s.index}`,
  );
  ok('no browser errors', !p.errors.length, p.errors.slice(0, 3).join(' | '));
}

// The level takes the keyboard, the hands and then the colours away, and gives them back.
if (part === 'assists') {
  const p = await open({ width: 1280, height: 720 });
  const hud = () =>
    p.evaluate(() => {
      // brightest and most solid pixel of the keyboard canvas, straight after a draw
      window.__sky.stepFrame(0);
      const c = document.querySelector('#hud'),
        t = Object.assign(document.createElement('canvas'), { width: c.width, height: c.height }),
        g = t.getContext('2d');
      g.drawImage(c, 0, 0);
      return g.getImageData(0, 0, t.width, t.height).data.reduce((a, v) => Math.max(a, v), 0);
    });
  const look = () =>
    p.evaluate(() => {
      const { assists, convoy } = window.__sky,
        grey = (n) => {
          const v = [16, 8, 0].map((s) => (n >> s) & 255);
          return Math.max(...v) - Math.min(...v) < 24;
        };
      const now = getComputedStyle(document.querySelector('#line'))
        .getPropertyValue('--now')
        .trim();
      return {
        keyboard: assists.keyboard,
        hands: assists.hands,
        colour: assists.colour,
        ships: convoy().every((s) => grey(s.shown)),
        coloured: convoy().every((s) => s.shown === s.color),
        cursor: grey(parseInt(now.slice(1), 16)),
      };
    });
  await p.keyboard.press('Space');
  await until(p, { index: 0, inRange: true });
  const codes = await codesOf(p),
    from = await p.evaluate(() =>
      Object.fromEntries(window.__sky.assists.cues.map((c) => [c.name, c.from])),
    );
  const until2 = async (i) => {
    await until(p, { index: i, inRange: true });
  };
  await burst(p, codes, 0, from.keyboard - 1, 60);
  await until2(from.keyboard - 1);
  let s = await look();
  ok(
    'before: keyboard, hands and colours all there',
    s.keyboard === 1 && s.hands === 1 && s.coloured && !s.cursor && (await hud()) > 200,
  );
  await p.keyboard.press(codes[from.keyboard - 1]);
  await p.waitForFunction(() => window.__sky.assists.keyboard === 0, null, { timeout: 8000 });
  await until2(from.keyboard);
  s = await look();
  ok(
    'two thirds in: keyboard and hands gone, colours kept',
    s.hands === 0 && (await hud()) === 0 && s.coloured && !s.cursor,
  );
  ok('a ship still fills its key', (await overlap(p)).off <= 2);
  await p.keyboard.press('KeyP');
  await frames(p, 3);
  await shot(p, 'dark-misfire');
  ok('a wrong key in the dark shows no key', (await state(p)).duds === 1 && (await hud()) === 0);
  await p.keyboard.press('Escape');
  await frames(p, 3);
  ok('pausing does not bring the keyboard back', (await hud()) === 0);
  await p.keyboard.press('Enter');
  await burst(p, codes, from.keyboard, from.colour, 60);
  await p.waitForFunction(() => window.__sky.assists.colour === 0, null, { timeout: 8000 });
  await until2(from.colour);
  s = await look();
  ok('three quarters in: ships and cursor grey', s.ships && s.cursor);
  await shot(p, 'grey');
  await p.keyboard.press('Escape');
  await p.click('[data-do=restart]');
  await until(p, { index: 0, inRange: true });
  s = await look();
  ok(
    'restart brings everything back',
    s.keyboard === 1 && s.hands === 1 && s.coloured && !s.cursor && (await hud()) > 200,
  );
  await burst(p, codes, 0, codes.length, 60);
  await until(p, { results: true });
  await p.waitForFunction(() => window.__sky.ascent.t > 7.6);
  ok('the results show the keyboard', (await hud()) > 200);
  await p.keyboard.press('Enter');
  await until(p, { index: 0, inRange: true });
  s = await look();
  ok(
    'fly again starts with everything',
    s.keyboard === 1 && s.hands === 1 && s.coloured && !s.cursor,
  );
  ok('no browser errors', !p.errors.length, p.errors.slice(0, 3).join(' | '));
}

if (part === 'finish') {
  const p = await open({ width: 1440, height: 900 });
  await p.keyboard.press('Space');
  await until(p, { inRange: true });
  const codes = await codesOf(p);
  await burst(p, codes, 0, 100, 92); // about 130 wpm
  await shot(p, 'burst');
  await burst(p, codes, 100, codes.length, 92);
  await until(p, { phase: 'done' });
  await shot(p, 'done');
  let s = await state(p);
  ok('130 wpm rollover loses nothing', s.index === codes.length && s.duds === 0);
  await p.keyboard.press('Space');
  await p.keyboard.press('Enter');
  ok('stray keys cannot skip the ending', (await state(p)).phase === 'done');
  await p.waitForFunction(() => window.__sky.ascent.t > 1.6);
  const horizon = await p.evaluate(() => {
    // where the shaders put the horizon, against where the tilted city really has it
    const { scene, camera, ascent, layout, THREE } = window.__sky;
    let u,
      tilt = 0;
    scene.traverse((o) => {
      if (o.material?.uniforms?.uLift) u = o.material.uniforms;
      if (o.rotation.x < 0) tilt = o.rotation.x;
    });
    const far = new THREE.Vector3(0, 0, -1e3)
      .applyAxisAngle(new THREE.Vector3(1, 0, 0), tilt)
      .project(camera);
    return { off: Math.abs(far.y - (u.uAxis.value - u.uLift.value)), up: ascent.altitude, tilt };
  });
  ok(
    'the sky keeps to the horizon as the nose lifts',
    horizon.off < 0.02 && horizon.tilt < -0.1 && horizon.up > 20,
    JSON.stringify(horizon),
  );
  await shot(p, 'climb');
  await p.keyboard.press('Escape');
  const held = await p.evaluate(() => window.__sky.ascent.t);
  await p.waitForTimeout(400);
  ok(
    'escape holds the flight',
    (await state(p)).paused && (await p.evaluate(() => window.__sky.ascent.t)) === held,
  );
  await p.keyboard.press('Enter');
  await until(p, { results: true });
  await p.keyboard.press('Enter');
  ok('an enter just as the results appear does not throw them away', (await state(p)).results);
  ok('results come after the flight', (await p.evaluate(() => window.__sky.ascent.t)) > 6);
  await p.waitForFunction(() => window.__sky.ascent.t > 7.2); // game seconds: they fall behind the clock when the machine is busy
  await shot(p, 'results');
  await p.keyboard.press('Space');
  ok('space does not leave the results', (await state(p)).results);
  await p.keyboard.press('Enter');
  await burst(p, codes, 0, 30, 80); // straight back into it
  await frames(p, 5);
  s = await state(p);
  const home = await p.evaluate(() => {
    const { ascent, scene } = window.__sky;
    let live = 0;
    scene.traverse((o) => {
      if (o.geometry?.attributes.aSky && o.visible) live++;
    });
    return { ...ascent, live };
  });
  ok(
    'fly again is back in the city at once, and counts every key',
    s.index >= 29 &&
      s.duds === 0 &&
      home.t === 0 &&
      home.altitude === 0 &&
      home.pitch === 0 &&
      home.live === 0,
    `ship ${s.index} of 30`,
  );
  await burst(p, codes, 30, codes.length, 45);
  await until(p, { phase: 'done' });
  await p.waitForFunction(() => window.__sky.ascent.t > 2.1);
  await p.keyboard.press('Enter');
  await p.keyboard.press('Enter');
  s = await p.evaluate(() => ({
    results: JSON.parse(window.render_game_to_text()).results,
    space: window.__sky.ascent.space,
  }));
  ok(
    'enter skips to the results once under way, and a second one leaves them up',
    s.results && s.space === 1,
  );
  await p.waitForFunction(() => window.__sky.ascent.t > 7.2);
  await p.keyboard.press('Enter');
  await until(p, { inRange: true });
  s = await state(p);
  ok('fly again resets', s.index === 0 && s.duds === 0 && s.streak === 0);
  await p.waitForTimeout(1000);
  await shot(p, 'second-run');
  ok('no browser errors', !p.errors.length, p.errors.slice(0, 3).join(' | '));
}
await browser.close();
process.exitCode = failed ? 1 : 0;
