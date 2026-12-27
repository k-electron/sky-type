import assert from 'node:assert/strict';
import type * as THREE from 'three';
import { test } from 'vitest';
import { createAscent, flightAt, RESULTS_AT, SKIP_AFTER } from '../src/ascent.ts';
import {
  ASSISTS,
  type AssistPlan,
  type Cue,
  createAssists,
  cueIndex,
  FLICKER,
  flickerAt,
} from '../src/assists.ts';
import { FINGERS, type Joints, type Point, solveHand } from '../src/hud/hand-rig.ts';
import { createPose, fingerFor, handFor, type Job, keyTip, restTip } from '../src/hud/hands.ts';
import {
  BOARD_W,
  computeLayout,
  type FingerName,
  type Hand,
  KEY,
  KEYS,
  type Key,
  keyInWorld,
  RANGE,
  worldPerPx,
} from '../src/layout.ts';
import { buildSequence, LEVEL, type Target } from '../src/level.ts';
import { Run, type RunEvent } from '../src/run.ts';
import { buildHulls } from '../src/world/fx-hulls.ts';

const keyOf = (code: string) => KEY[code] as Key;
const seqOf = (s: string) => buildSequence([s]);
const begin = (s: string, log: unknown[][] = []) => {
  const run = new Run(seqOf(s), (...[type, e]: RunEvent) => log.push([type, e]));
  run.start();
  while (run.phase === 'intro') run.update(1 / 60);
  return run;
};
const settle = (run: Run) => {
  for (let i = 0; i < 60 && !run.inRange; i++) run.update(1 / 60);
};

test('every row of the ANSI block is exactly 15u with no overlaps', () => {
  for (let r = 0; r < 5; r++) {
    const row = KEYS.filter((k) => k.row === r);
    let x = 0;
    for (const k of row) {
      assert.equal(k.x, x);
      x += k.w;
    }
    assert.equal(x, BOARD_W);
  }
  assert.equal(KEYS.length, 61);
  assert.ok(KEYS.every((k) => k.finger && k.color));
  assert.deepEqual(
    [keyOf('KeyQ').x, keyOf('KeyA').x, keyOf('KeyZ').x, keyOf('Space').x],
    [1.5, 1.75, 2.25, 3.75],
  );
});

test('keyboard sits wholly below the vanishing point and on screen', () => {
  for (const [w, h] of [
    [1024, 600],
    [1280, 720],
    [1920, 1080],
    [2560, 1080],
    [800, 1000],
  ]) {
    const l = computeLayout(w, h);
    assert.ok(l.board.top > l.vanish.y && l.board.top + l.board.h < h && l.board.left > 0);
    const k = keyInWorld(l, 'KeyP');
    const px = k.x / worldPerPx(l, RANGE) + w / 2;
    assert.ok(Math.abs(px - l.rects.KeyP.cx) < 1e-6);
  }
});

test('level is typeable and uses every letter and the space bar', () => {
  const seq = buildSequence(LEVEL.lines);
  const chars = new Set(seq.map((s) => s.char));
  assert.ok(
    [...'abcdefghijklmnopqrstuvwxyz '].every((c) => chars.has(c)),
    'pangram',
  );
  assert.throws(() => seqOf('A'));
});

test('a wrong key is a dud and the ship waits', () => {
  const log: unknown[][] = [];
  const run = begin('ab', log);
  assert.equal(run.press('KeyX'), 'dud');
  for (let i = 0; i < 600; i++) run.update(1 / 60);
  assert.equal(run.head, 0);
  assert.ok(run.inRange);
  assert.equal(run.press('KeyA'), 'hit');
  assert.equal(run.head, 1);
});

test('the next ship cannot be destroyed until it arrives, but its key is not lost', () => {
  const run = begin('abc');
  run.press('KeyA');
  assert.equal(run.press('KeyB'), 'queued');
  assert.equal(run.head, 1);
  settle(run);
  assert.equal(run.head, 2);
});

test('modifiers and backspace are inert, and intro presses are not punished', () => {
  const run = new Run(seqOf('ab'));
  assert.equal(run.press('KeyA'), 'ignored');
  run.start();
  assert.equal(run.press('KeyX'), 'ignored');
  while (run.phase === 'intro') run.update(1 / 60);
  for (const c of ['ShiftLeft', 'Backspace', 'CapsLock', 'AltLeft', 'F5'])
    assert.equal(run.press(c), 'ignored');
  assert.equal(run.duds, 0);
  assert.equal(run.press('Enter'), 'dud');
});

test('a full level at 150 wpm loses nothing and front never passes head', () => {
  const run = new Run(buildSequence(LEVEL.lines));
  run.start();
  let next = 0,
    t = 0,
    due = 0;
  while (run.phase !== 'done' && t < 200) {
    run.update(1 / 60);
    t += 1 / 60;
    assert.ok(run.front <= run.head);
    if (run.phase === 'playing' && t >= due && next < run.seq.length) {
      assert.notEqual(run.press(run.seq[next].code), 'dud');
      next++;
      due = t + 0.08;
    }
  }
  assert.equal(run.phase, 'done');
  assert.equal(run.duds, 0);
  assert.equal(run.kills.length, run.seq.length);
});

test('queued shots keep up even at 15 frames a second', () => {
  const run = begin('the quick brown fox');
  let n = 0;
  for (let f = 0; run.phase !== 'done' && f < 200; f++) {
    if (n < run.seq.length) run.press(run.seq[n++].code);
    run.update(1 / 15);
    assert.ok(run.pending <= 2);
  }
  assert.equal(run.phase, 'done');
});

test('typing counts from the moment of launch, and wrong keys only once a right one has landed', () => {
  const run = new Run(seqOf('wake up'));
  run.start();
  for (const c of ['Space', 'KeyX']) assert.equal(run.press(c), 'ignored'); // a double tap on launch
  for (const c of ['KeyW', 'KeyA', 'KeyK']) assert.equal(run.press(c), 'queued');
  assert.equal(run.press('KeyX'), 'dud');
  assert.equal(run.press('KeyE'), 'queued');
  let t = 0;
  while (run.head < 1) {
    run.update(1 / 60);
    t += 1 / 60;
  }
  assert.ok(t < 0.35, `first kill after ${t}`);
  while (run.head < 4) {
    run.update(1 / 60);
    t += 1 / 60;
  }
  assert.ok(t < 0.45, `caught up after ${t}`);
  assert.equal(run.duds, 1);
  assert.equal(run.perKey.KeyA.hits, 1);
});

test('however fast the typist, from launch on, shots stay close behind the keys and the convoy never jumps or goes back', () => {
  for (const [wpm, most] of [
    [60, 0.2],
    [150, 0.2],
    [300, 0.2],
    [500, 0.2],
  ])
    for (const fps of [120, 60, 30]) {
      const kills: number[] = [],
        run = new Run(buildSequence(LEVEL.lines), (...[type, e]: RunEvent) => {
          if (type === 'kill') kills[e.i] = t;
        });
      const pressed: number[] = [],
        gap = 12 / wpm;
      let t = 0,
        last = run.front,
        fastest = 0;
      run.start();
      while (run.phase !== 'done' && t < 300) {
        while (pressed.length < run.seq.length && t >= pressed.length * gap) {
          assert.equal(run.press(run.seq[pressed.length].code) === 'dud', false);
          pressed.push(t);
        }
        run.update(1 / fps);
        t += 1 / fps;
        assert.ok(run.front >= last - 1e-9 && run.front <= run.head);
        fastest = Math.max(fastest, run.front - last);
        last = run.front;
      }
      const late = kills.map((k, i) => k - pressed[i]);
      assert.equal(run.head, run.seq.length);
      assert.equal(run.duds, 0);
      assert.ok(Math.max(...late) < most, `${wpm} wpm ${fps} fps: worst ${Math.max(...late)}`);
      assert.ok(
        Math.max(...late.slice(20)) < (wpm >= 300 ? 0.125 : 0.05),
        `${wpm} wpm ${fps} fps settled: ${Math.max(...late.slice(20))}`,
      );
      assert.ok(fastest <= 60 / fps + 1e-6, `moved ${fastest} places in a frame`);
      assert.ok(run.wpm < wpm * 1.03, `${wpm} typed, ${run.wpm} shown`); // an early start must not flatter the score
    }
});

test('the clock counts real time even when ship movement is clamped', () => {
  const run = begin('ab');
  for (let i = 0; i < 10; i++) run.update(0.1, 0.2);
  assert.ok(Math.abs(run.time - 2) < 1e-9);
});

test('while a ship waits the queue keeps closing, never reaches range, and never jumps', () => {
  const run = begin('abcdef');
  let last = [1, 2, 3].map((i) => run.ahead(i));
  const step = (biggest: number) => {
    run.update(1 / 60);
    const now = [1, 2, 3].map((i) => run.ahead(i));
    now.forEach((a, k) => {
      assert.ok(a <= last[k] + 1e-9 && last[k] - a < biggest);
    });
    last = now;
  };
  for (let i = 0; i < 300; i++) step(0.01);
  assert.equal(run.ahead(0), 0);
  assert.ok(run.ahead(1) < 0.8 && run.ahead(1) > 0.7);
  run.press('KeyA');
  assert.ok(Math.abs(run.ahead(1) - last[0]) < 1e-9);
  step(0.2);
});

test('slow keys: jitter is not coaching, a real struggle is', () => {
  const type = (delay: (code: string) => number) => {
    const run = begin(LEVEL.lines.join(' '));
    let s = 7;
    const rnd = () => {
      s = (s * 16807) % 2147483647;
      return s / 2147483647;
    };
    while (run.phase !== 'done') {
      const code = (run.expected as Target).code;
      for (let t = 0; t < delay(code) * (0.75 + 0.5 * rnd()); t += 1 / 120) run.update(1 / 120);
      run.press(code);
      if (!run.expected) for (let i = 0; i < 60; i++) run.update(1 / 60);
    }
    return run.slowKeys();
  };
  assert.deepEqual(
    type(() => 0.2),
    [],
  );
  const slow = type((c) => (c === 'KeyP' || c === 'KeyY' ? 0.6 : 0.2));
  assert.deepEqual(slow.slice().sort(), ['KeyP', 'KeyY']);
});

test('hands: home row at rest, and the right fingertip is on the key when its ship arrives', () => {
  const seq = buildSequence(LEVEL.lines);
  const on = (tip: number[], code: string) => {
    const k = keyOf(code);
    return (
      tip[0] > k.x + 0.2 && tip[0] < k.x + k.w - 0.2 && tip[1] > k.y + 0.2 && tip[1] < k.y + 0.8
    );
  };
  const homes = {
    L: ['KeyA', 'KeyS', 'KeyD', 'KeyF', 'Space'],
    R: ['Semicolon', 'KeyL', 'KeyK', 'KeyJ', 'Space'],
  };
  const names: FingerName[] = ['pinky', 'ring', 'middle', 'index', 'thumb'];
  const pose = createPose();
  for (const hand of ['L', 'R'] as const)
    names.forEach((f, i) => {
      assert.ok(on(restTip(hand, f), homes[hand][i]));
    });
  seq.forEach((s, i) => {
    const who = fingerFor(seq, i),
      key = keyOf(s.code);
    assert.equal(who.finger, key.finger);
    if (key.hand !== 'B') assert.equal(who.hand, key.hand);
    for (let t = 0; t <= 4; t++) pose.update(1 / 60, { id: i, code: s.code, ...who }, t / 4); // a fast typist's 80 ms
    for (const f of pose.all) assert.ok(f.tip.every(Number.isFinite));
    const f = pose.all.find(
      (x) => x.hand === who.hand && x.finger === who.finger,
    ) as (typeof pose.all)[number];
    assert.ok(on(f.tip, s.code), `${s.char} at ${f.tip}`);
    assert.equal(f.glow, 1);
  });
  for (let t = 0; t < 60; t++) pose.update(1 / 60, null, 0);
  for (const f of pose.all)
    assert.ok(
      Math.hypot(f.tip[0] - restTip(f.hand, f.finger)[0], f.tip[1] - restTip(f.hand, f.finger)[1]) <
        0.01 && f.glow < 0.01,
    );
});

test('hands: a space goes to the thumb of the hand that did not just type', () => {
  const seq = buildSequence(['a j k']);
  assert.deepEqual(
    [1, 3].map((i) => fingerFor(seq, i)),
    [
      { hand: 'R', finger: 'thumb' },
      { hand: 'L', finger: 'thumb' },
    ],
  );
});

test('guns: the shot comes from the hand that presses the key, whatever key was wanted', () => {
  const seq = buildSequence(LEVEL.lines),
    left = 'QWERTASDFGZXCVB',
    right = 'YUIOPHJKLNM';
  for (let i = 0; i < seq.length; i++) {
    for (const c of left) assert.equal(handFor(seq, i, `Key${c}`), 'L');
    for (const c of right) assert.equal(handFor(seq, i, `Key${c}`), 'R');
    if (seq[i].code === 'Space') assert.equal(handFor(seq, i, 'Space'), fingerFor(seq, i).hand); // the thumb on screen
  }
  // the wanted key has no say: swap it for one on either hand and every shot stays where it was
  for (let i = 0; i < seq.length; i++)
    for (const k of KEYS)
      if (k.fires) {
        const [l, r] = ['KeyF', 'KeyJ'].map((code) =>
          handFor(seq.with(i, { ...seq[i], code }), i, k.code),
        );
        assert.ok(l === r && l === handFor(seq, i, k.code), `${k.code} pressed at ${i}`);
      }
  for (const k of KEYS) if (k.fires) assert.match(handFor(seq, 0, k.code), /^[LR]$/, k.code);
  const s = buildSequence(['a j k']);
  assert.deepEqual(
    [1, 2, 3, 4].map((i) => handFor(s, i, 'Space')),
    ['R', 'R', 'L', 'L'],
  ); // pressed again by mistake: same thumb
});

test('hands: a ship that has already crept closer does not make the finger jump', () => {
  const pose = createPose();
  const f = pose.all.find(
      (x) => x.hand === 'R' && x.finger === 'index',
    ) as (typeof pose.all)[number],
    from = [...f.tip];
  const job: Job = { id: 1, code: 'KeyY', hand: 'R', finger: 'index' };
  pose.update(1 / 60, job, 0.24);
  assert.deepEqual(f.tip, from);
  pose.update(1 / 60, job, 1);
  assert.ok(
    Math.abs(f.tip[0] - (keyOf('KeyY').x + 0.5)) < 0.2 &&
      Math.abs(f.tip[1] - (keyOf('KeyY').y + 0.5)) < 0.2,
  );
});

const rests = (hand: Hand) => FINGERS.map((f) => restTip(hand, f));
const reach = (hand: Hand, finger: FingerName, tip: Point) => {
  const r = rests(hand);
  return solveHand(
    hand,
    r.map((p, i) => (FINGERS[i] === finger ? tip : p)),
    r,
  );
};
const gap = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1]);

test('hand rig: every reach ends on its key with the joints in order and none folded over', () => {
  for (const s of new Set(buildSequence(LEVEL.lines).map((x) => x.code))) {
    const key = keyOf(s),
      hand = key.hand === 'B' ? 'L' : key.hand;
    if (key.finger === 'thumb') continue;
    const tip = keyTip(hand, key.finger, s),
      i = FINGERS.indexOf(key.finger);
    const { joints, axis } = reach(hand, key.finger, tip).fingers[i];
    assert.deepEqual(
      joints[3].map((v: number) => +v.toFixed(6)),
      tip.map((v) => +v.toFixed(6)),
      s,
    );
    const along = joints.map(
      (p) => (p[0] - joints[0][0]) * axis[0] + (p[1] - joints[0][1]) * axis[1],
    );
    for (let j = 1; j < 4; j++)
      assert.ok(along[j] - along[j - 1] > 0.2, `${s} joint ${j}: ${along}`);
  }
});

test('hand rig: joints glide, never pop, as a fingertip crosses the board; the hands mirror', () => {
  const start = restTip('L', 'index'),
    i = FINGERS.indexOf('index');
  for (const code of ['KeyT', 'KeyB', 'KeyR', 'KeyV', 'KeyG']) {
    const end = [keyOf(code).x + 0.57, keyOf(code).y + 0.66],
      steps = 200,
      stride = gap(start, end) / steps;
    let last: Joints | null = null;
    for (let n = 0; n <= steps; n++) {
      const { joints } = reach(
        'L',
        'index',
        start.map((v, k) => v + (end[k] - v) * (n / steps)) as Point,
      ).fingers[i];
      if (last)
        joints.forEach((p, j) => {
          assert.ok(
            gap(p, (last as Joints)[j]) < stride * 4 + 1e-6,
            `${code} joint ${j} step ${n}: ${gap(p, (last as Joints)[j]) / stride}`,
          );
        });
      last = joints;
    }
  }
  const [l, r] = (['L', 'R'] as const).map((h) => solveHand(h, rests(h), rests(h)));
  for (const f of l.fingers.slice(4))
    f.joints.forEach(([x, y], j) => {
      assert.ok(gap([13.5 - x, y], r.fingers[4].joints[j]) < 1e-6);
    });
});

test('assists: the level loses the keyboard and hands about two thirds in and the colours about three quarters in, at a word', () => {
  const seq = buildSequence(LEVEL.lines),
    cues: string[] = [],
    a = createAssists(LEVEL.assists, seq, (c) => cues.push(c.map((x) => x.name).join('+')));
  const [keyboard, hands, colour] = ASSISTS.map(
    (n) => (a.cues.find((c) => c.name === n) as Cue).from,
  );
  assert.equal(keyboard, hands);
  assert.ok(
    Math.abs(keyboard / seq.length - 2 / 3) < 0.04 && Math.abs(colour / seq.length - 3 / 4) < 0.04,
    `${keyboard} ${colour}`,
  );
  for (const i of [keyboard, colour]) assert.equal(seq[i - 1].code, 'Space');
  for (let head = 0; head < seq.length; head++) {
    for (let t = 0; t < 12; t++) a.update(1 / 60, head);
    if (head < keyboard) assert.deepEqual([a.keyboard, a.hands, a.colour], [1, 1, 1]);
    if (head < colour) assert.equal(a.paint(0xff3b8d), 0xff3b8d);
  }
  assert.deepEqual([a.keyboard, a.hands, a.colour], [0, 0, 0]);
  assert.equal(a.paint(0xff3b8d), LEVEL.assists.colour.grey);
  assert.deepEqual(cues, ['keyboard+hands', 'colour']);
  a.reset();
  assert.deepEqual([a.keyboard, a.hands, a.colour, a.paint(0x22e6ff)], [1, 1, 1, 0x22e6ff]);
});

test('assists: a level can keep any of them, start without them, take them in any order, and is told when a setting is wrong', () => {
  const seq = seqOf('one two three four'),
    run = (plan: AssistPlan | undefined, head: number) => {
      const a = createAssists(plan, seq);
      a.update(0, head);
      for (let i = 0; i < 200; i++) a.update(1 / 60, head);
      return [a.keyboard, a.hands, a.colour];
    };
  assert.deepEqual(run(undefined, 17), [1, 1, 1]);
  assert.deepEqual(run({ keyboard: null, colour: { at: 0.5 } }, 17), [1, 1, 0]);
  assert.deepEqual(run({ hands: { at: 0.4 } }, 17), [1, 0, 1]);
  const bare = createAssists({ keyboard: { at: 0 }, hands: { at: 0 } }, seq);
  assert.deepEqual([bare.keyboard, bare.hands, bare.colour], [0, 0, 1]);
  bare.update(1 / 60, 0);
  assert.equal(bare.keyboard, 0);
  assert.deepEqual(
    [0, 0.2, 0.5, 1].map((at) => cueIndex(seq, at)),
    [0, 4, 8, 18],
  );
  assert.throws(() => createAssists({ colour: { at: 75 } }, seq), /colour\.at/);
});

test('assists: a cue part way through never turns into always or never, even in a drill with no spaces', () => {
  const drill = seqOf('fjfjfjfjfj'),
    four = seqOf('one two three four');
  assert.deepEqual(
    [0, 0.02, 0.4, 0.6, 0.99, 1].map((at) => cueIndex(drill, at)),
    [0, 1, 4, 6, 9, 10],
  );
  assert.deepEqual(
    [0, 0.05, 0.9, 1].map((at) => cueIndex(four, at)),
    [0, 1, 16, 18],
  );
  const real = buildSequence(LEVEL.lines);
  assert.deepEqual(
    [2 / 3, 3 / 4].map((at) => cueIndex(real, at)),
    [143, 165],
  );
});

test('assists: the flicker dips at most three times, ends dark, and only fades when it is short or motion is reduced', () => {
  const dips = (f: (k: number) => number, n = 600) => {
    let count = 0,
      falling = false;
    for (let i = 1; i <= n; i++) {
      const d = f(i / n) - f((i - 1) / n);
      if (d < -1e-9 && !falling) {
        falling = true;
      } else if (d > 1e-9 && falling) {
        falling = false;
        count++;
      }
    }
    return count;
  };
  assert.equal(dips(flickerAt), 3);
  assert.deepEqual(
    [flickerAt(0), flickerAt(1), (FLICKER.at(-1) as [number, number])[1]],
    [1, 0, 0],
  );
  const levels = (flicker: number, calm: boolean) => {
    const a = createAssists({ keyboard: { at: 0.5, flicker } }, seqOf('ab cd'));
    const out: number[] = [];
    for (let i = 0; i < 200; i++) {
      a.update(1 / 60, 3, calm);
      out.push(a.keyboard);
    }
    return out;
  };
  const steady = (v: number[]) => v.every((x, i) => !i || x <= v[i - 1] + 1e-9) && v.at(-1) === 0;
  assert.ok(!steady(levels(1.5, false)) && steady(levels(1.5, true)) && steady(levels(0.5, false)));
});

test('wrecks: every hull breaks into several pieces that together are the whole ship', () => {
  const area = (g: THREE.BufferGeometry) => {
    const p = g.attributes.position.array;
    let sum = 0;
    for (let i = 0; i < p.length; i += 9) {
      const u = [0, 1, 2].map((k) => p[i + 3 + k] - p[i + k]),
        v = [0, 1, 2].map((k) => p[i + 6 + k] - p[i + k]);
      sum +=
        Math.hypot(
          u[1] * v[2] - u[2] * v[1],
          u[2] * v[0] - u[0] * v[2],
          u[0] * v[1] - u[1] * v[0],
        ) / 2;
    }
    return sum;
  };
  const { small, wide } = buildHulls();
  for (const { whole, wreck } of small) {
    assert.ok(
      wreck.userData.pieces >= 6 && wreck.userData.pieces <= 24,
      `${wreck.userData.pieces} pieces`,
    );
    assert.ok(
      Math.abs(area(whole) - area(wreck)) < 1e-4 * area(whole),
      `${area(whole)} ${area(wreck)}`,
    );
    for (const a of Object.values<THREE.BufferAttribute>(wreck.attributes))
      assert.ok(a.array.every(Number.isFinite));
  }
  assert.ok(wide.wreck.userData.pieces >= 12, `${wide.wreck.userData.pieces} pieces`);
});

test('ascent: still for the last kill, then up out of the city, into cloud before space, and never a jolt', () => {
  for (const calm of [false, true]) {
    const a = createAscent(),
      step = 1 / 120;
    a.reset(calm);
    let last = { ...flightAt(0, calm), altitude: 0, travel: 0 };
    while (a.t < RESULTS_AT + 3) {
      a.update(step);
      if (a.t < 0.3) assert.ok(a.pitch === 0 && a.altitude === 0);
      assert.ok(a.altitude >= last.altitude && a.travel > last.travel);
      for (const k of ['pitch', 'cloud', 'space', 'thrust', 'drift'] as const)
        assert.ok(Math.abs(a[k] - last[k]) < 0.06, `${k} jumps at ${a.t}`);
      if (a.space > 0 && a.space < 1) assert.equal(a.cloud, 1); // the change of sky happens out of sight
      last = { ...a };
    }
    assert.ok(a.space === 1 && a.cloud === 0 && a.thrust === 0);
    a.reset();
    assert.deepEqual([a.t, a.altitude, a.travel, a.pitch, a.space], [0, 0, 0, 0, 0]);
  }
  for (const calm of [false, true]) {
    const high = createAscent();
    high.reset(calm);
    while (high.cloud < 1) high.update(1 / 60);
    assert.ok(high.altitude > 352, `over the tallest tower at ${high.altitude}`);
    high.finish();
    assert.ok(high.t >= RESULTS_AT && high.space === 1 && high.cloud === 0);
  }
  assert.ok(flightAt(9, true).pitch === flightAt(9).pitch && SKIP_AFTER < RESULTS_AT);
});
