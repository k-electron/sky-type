import test from 'node:test';
import assert from 'node:assert/strict';
import { createPose, fingerFor, restTip } from '../src/hud/hands.js';
import { KEYS, KEY, BOARD_W, computeLayout, keyInWorld, worldPerPx, RANGE } from '../src/layout.js';
import { LEVEL, buildSequence } from '../src/level.js';
import { Run } from '../src/run.js';

const seqOf = (s) => buildSequence([s]);
const begin = (s, log = []) => {
  const run = new Run(seqOf(s), (type, e) => log.push([type, e]));
  run.start();
  while (run.phase === 'intro') run.update(1 / 60);
  return run;
};
const settle = (run) => { for (let i = 0; i < 60 && !run.inRange; i++) run.update(1 / 60); };

test('every row of the ANSI block is exactly 15u with no overlaps', () => {
  for (let r = 0; r < 5; r++) {
    const row = KEYS.filter((k) => k.row === r);
    let x = 0;
    for (const k of row) { assert.equal(k.x, x); x += k.w; }
    assert.equal(x, BOARD_W);
  }
  assert.equal(KEYS.length, 61);
  assert.ok(KEYS.every((k) => k.finger && k.color));
  assert.deepEqual([KEY.KeyQ.x, KEY.KeyA.x, KEY.KeyZ.x, KEY.Space.x], [1.5, 1.75, 2.25, 3.75]);
});

test('keyboard sits wholly below the vanishing point and on screen', () => {
  for (const [w, h] of [[1024, 600], [1280, 720], [1920, 1080], [2560, 1080], [800, 1000]]) {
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
  assert.ok([...'abcdefghijklmnopqrstuvwxyz '].every((c) => chars.has(c)), 'pangram');
  assert.throws(() => seqOf('A'));
});

test('a wrong key is a dud and the ship waits', () => {
  const log = [];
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
  for (const c of ['ShiftLeft', 'Backspace', 'CapsLock', 'AltLeft', 'F5']) assert.equal(run.press(c), 'ignored');
  assert.equal(run.duds, 0);
  assert.equal(run.press('Enter'), 'dud');
});

test('a full level at 150 wpm loses nothing and front never passes head', () => {
  const run = new Run(buildSequence(LEVEL.lines));
  run.start();
  let next = 0, t = 0, due = 0;
  while (run.phase !== 'done' && t < 200) {
    run.update(1 / 60); t += 1 / 60;
    assert.ok(run.front <= run.head);
    if (run.phase === 'playing' && t >= due && next < run.seq.length) {
      assert.notEqual(run.press(run.seq[next].code), 'dud'); next++; due = t + 0.08;
    }
  }
  assert.equal(run.phase, 'done');
  assert.equal(run.duds, 0);
  assert.equal(run.kills.length, run.seq.length);
});

test('queued shots keep up even at 15 frames a second', () => {
  const run = begin('the quick brown fox');
  let n = 0;
  for (let f = 0; run.phase !== 'done' && f < 200; f++) { if (n < run.seq.length) run.press(run.seq[n++].code); run.update(1 / 15); assert.ok(run.pending <= 2); }
  assert.equal(run.phase, 'done');
});

test('typing ahead during the last of the fly-in is kept, whole word and all', () => {
  const run = new Run(seqOf('wake up'));
  run.start();
  while (run.front < -0.9) run.update(1 / 60);
  for (const c of ['KeyW', 'KeyA', 'KeyK', 'KeyX', 'KeyE']) run.press(c);
  for (let i = 0; i < 120; i++) run.update(1 / 60);
  assert.equal(run.head, 4);
  assert.equal(run.duds, 0);
  assert.equal(run.perKey.KeyA.hits, 1);
});

test('the clock counts real time even when ship movement is clamped', () => {
  const run = begin('ab');
  for (let i = 0; i < 10; i++) run.update(0.1, 0.2);
  assert.ok(Math.abs(run.time - 2) < 1e-9);
});

test('while a ship waits the queue keeps closing, never reaches range, and never jumps', () => {
  const run = begin('abcdef');
  let last = [1, 2, 3].map((i) => run.ahead(i));
  const step = (biggest) => {
    run.update(1 / 60);
    const now = [1, 2, 3].map((i) => run.ahead(i));
    now.forEach((a, k) => { assert.ok(a <= last[k] + 1e-9 && last[k] - a < biggest); });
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
  const type = (delay) => {
    const run = begin(LEVEL.lines.join(' '));
    let s = 7;
    const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
    while (run.phase !== 'done') {
      const code = run.expected.code;
      for (let t = 0; t < delay(code) * (0.75 + 0.5 * rnd()); t += 1 / 120) run.update(1 / 120);
      run.press(code);
      if (!run.expected) for (let i = 0; i < 60; i++) run.update(1 / 60);
    }
    return run.slowKeys();
  };
  assert.deepEqual(type(() => 0.2), []);
  const slow = type((c) => (c === 'KeyP' || c === 'KeyY' ? 0.6 : 0.2));
  assert.deepEqual(slow.slice().sort(), ['KeyP', 'KeyY']);
});

test('hands: home row at rest, and the right fingertip is on the key when its ship arrives', () => {
  const seq = buildSequence(LEVEL.lines);
  const on = (tip, code) => { const k = KEY[code]; return tip[0] > k.x + 0.2 && tip[0] < k.x + k.w - 0.2 && tip[1] > k.y + 0.2 && tip[1] < k.y + 0.8; };
  const homes = { L: ['KeyA', 'KeyS', 'KeyD', 'KeyF', 'Space'], R: ['Semicolon', 'KeyL', 'KeyK', 'KeyJ', 'Space'] };
  const names = ['pinky', 'ring', 'middle', 'index', 'thumb'];
  const pose = createPose();
  for (const hand of ['L', 'R']) names.forEach((f, i) => assert.ok(on(restTip(hand, f), homes[hand][i])));
  seq.forEach((s, i) => {
    const who = fingerFor(seq, i), key = KEY[s.code];
    assert.equal(who.finger, key.finger);
    if (key.hand !== 'B') assert.equal(who.hand, key.hand);
    for (let t = 0; t <= 4; t++) pose.update(1 / 60, { id: i, code: s.code, ...who }, t / 4); // a fast typist's 80 ms
    for (const f of pose.all) assert.ok(f.tip.every(Number.isFinite));
    const f = pose.all.find((x) => x.hand === who.hand && x.finger === who.finger);
    assert.ok(on(f.tip, s.code), `${s.char} at ${f.tip}`);
    assert.equal(f.glow, 1);
  });
  for (let t = 0; t < 60; t++) pose.update(1 / 60, null, 0);
  for (const f of pose.all) assert.ok(Math.hypot(f.tip[0] - restTip(f.hand, f.finger)[0], f.tip[1] - restTip(f.hand, f.finger)[1]) < 0.01 && f.glow < 0.01);
});

test('hands: a space goes to the thumb of the hand that did not just type', () => {
  const seq = buildSequence(['a j k']);
  assert.deepEqual([1, 3].map((i) => fingerFor(seq, i)), [{ hand: 'R', finger: 'thumb' }, { hand: 'L', finger: 'thumb' }]);
});

test('hands: a ship that has already crept closer does not make the finger jump', () => {
  const pose = createPose();
  const f = pose.all.find((x) => x.hand === 'R' && x.finger === 'index'), from = [...f.tip];
  const job = { id: 1, code: 'KeyY', hand: 'R', finger: 'index' };
  pose.update(1 / 60, job, 0.24);
  assert.deepEqual(f.tip, from);
  pose.update(1 / 60, job, 1);
  assert.ok(Math.abs(f.tip[0] - (KEY.KeyY.x + 0.5)) < 0.2 && Math.abs(f.tip[1] - (KEY.KeyY.y + 0.5)) < 0.2);
});
