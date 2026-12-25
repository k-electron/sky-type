import test from 'node:test';
import assert from 'node:assert/strict';
import { createHands, createPose, fingerFor, handFor, keyTip, restTip } from '../src/hud/hands.js';
import { FINGERS, girth, solveHand } from '../src/hud/hand-rig.js';
import { KEYS, KEY, BOARD_W, computeLayout, keyInWorld, worldPerPx, RANGE } from '../src/layout.js';
import { LEVEL, buildSequence } from '../src/level.js';
import { Run } from '../src/run.js';
import { ASSISTS, FLICKER, createAssists, cueIndex, flickerAt } from '../src/assists.js';
import { buildHulls } from '../src/world/fx-hulls.js';
import { RESULTS_AT, SKIP_AFTER, createAscent, flightAt } from '../src/ascent.js';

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

test('typing counts from the moment of launch, and wrong keys only once a right one has landed', () => {
  const run = new Run(seqOf('wake up'));
  run.start();
  for (const c of ['Space', 'KeyX']) assert.equal(run.press(c), 'ignored'); // a double tap on launch
  for (const c of ['KeyW', 'KeyA', 'KeyK']) assert.equal(run.press(c), 'queued');
  assert.equal(run.press('KeyX'), 'dud');
  assert.equal(run.press('KeyE'), 'queued');
  let t = 0;
  while (run.head < 1) { run.update(1 / 60); t += 1 / 60; }
  assert.ok(t < 0.35, `first kill after ${t}`);
  while (run.head < 4) { run.update(1 / 60); t += 1 / 60; }
  assert.ok(t < 0.45, `caught up after ${t}`);
  assert.equal(run.duds, 1);
  assert.equal(run.perKey.KeyA.hits, 1);
});

test('however fast the typist, from launch on, shots stay close behind the keys and the convoy never jumps or goes back', () => {
  for (const [wpm, most] of [[60, 0.2], [150, 0.2], [300, 0.2], [500, 0.2]]) for (const fps of [120, 60, 30]) {
    const kills = [], run = new Run(buildSequence(LEVEL.lines), (type, e) => type === 'kill' && (kills[e.i] = t));
    const pressed = [], gap = 12 / wpm;
    let t = 0, last = run.front, fastest = 0;
    run.start();
    while (run.phase !== 'done' && t < 300) {
      while (pressed.length < run.seq.length && t >= pressed.length * gap) { assert.equal(run.press(run.seq[pressed.length].code) === 'dud', false); pressed.push(t); }
      run.update(1 / fps); t += 1 / fps;
      assert.ok(run.front >= last - 1e-9 && run.front <= run.head);
      fastest = Math.max(fastest, run.front - last); last = run.front;
    }
    const late = kills.map((k, i) => k - pressed[i]);
    assert.equal(run.head, run.seq.length); assert.equal(run.duds, 0);
    assert.ok(Math.max(...late) < most, `${wpm} wpm ${fps} fps: worst ${Math.max(...late)}`);
    assert.ok(Math.max(...late.slice(20)) < (wpm >= 300 ? 0.125 : 0.05), `${wpm} wpm ${fps} fps settled: ${Math.max(...late.slice(20))}`);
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

test('guns: the shot comes from the hand that presses the key, whatever key was wanted', () => {
  const seq = buildSequence(LEVEL.lines), left = 'QWERTASDFGZXCVB', right = 'YUIOPHJKLNM';
  for (let i = 0; i < seq.length; i++) {
    for (const c of left) assert.equal(handFor(seq, i, `Key${c}`), 'L');
    for (const c of right) assert.equal(handFor(seq, i, `Key${c}`), 'R');
    if (seq[i].code === 'Space') assert.equal(handFor(seq, i, 'Space'), fingerFor(seq, i).hand); // the thumb on screen
  }
  // the wanted key has no say: swap it for one on either hand and every shot stays where it was
  for (let i = 0; i < seq.length; i++) for (const k of KEYS) if (k.fires) {
    const [l, r] = ['KeyF', 'KeyJ'].map((code) => handFor(seq.with(i, { ...seq[i], code }), i, k.code));
    assert.ok(l === r && l === handFor(seq, i, k.code), `${k.code} pressed at ${i}`);
  }
  for (const k of KEYS) if (k.fires) assert.match(handFor(seq, 0, k.code), /^[LR]$/, k.code);
  const s = buildSequence(['a j k']);
  assert.deepEqual([1, 2, 3, 4].map((i) => handFor(s, i, 'Space')), ['R', 'R', 'L', 'L']); // pressed again by mistake: same thumb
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

const rests = (hand) => FINGERS.map((f) => restTip(hand, f));
const reach = (hand, finger, tip) => { const r = rests(hand); return solveHand(hand, r.map((p, i) => (FINGERS[i] === finger ? tip : p)), r); };
const gap = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

test('hand rig: every reach ends on its key with the joints in order and none folded over', () => {
  for (const s of new Set(buildSequence(LEVEL.lines).map((x) => x.code))) {
    const key = KEY[s], hand = key.hand === 'B' ? 'L' : key.hand;
    if (key.finger === 'thumb') continue;
    const tip = keyTip(hand, key.finger, s), i = FINGERS.indexOf(key.finger);
    const { joints, axis } = reach(hand, key.finger, tip).fingers[i];
    assert.deepEqual(joints[3].map((v) => +v.toFixed(6)), tip.map((v) => +v.toFixed(6)), s);
    const along = joints.map((p) => (p[0] - joints[0][0]) * axis[0] + (p[1] - joints[0][1]) * axis[1]);
    for (let j = 1; j < 4; j++) assert.ok(along[j] - along[j - 1] > 0.2, `${s} joint ${j}: ${along}`);
  }
});

test('hand rig: a far key straightens the finger and a near one curls it; at rest middle and ring curl, index and pinky barely do', () => {
  for (const [hand, up, home, down, finger] of [['L', 'KeyE', 'KeyD', 'KeyC', 'middle'], ['R', 'KeyO', 'KeyL', 'Period', 'ring'], ['L', 'KeyR', 'KeyF', 'KeyV', 'index']]) {
    const [a, b, c] = [up, home, down].map((k) => reach(hand, finger, [KEY[k].x + 0.57, KEY[k].y + 0.66]).fingers[FINGERS.indexOf(finger)].bend);
    assert.ok(a < b && b < c, `${finger}: ${a} ${b} ${c}`);
  }
  const bends = solveHand('L', rests('L'), rests('L')).fingers.slice(0, 4).map((f) => f.bend);
  assert.ok(Math.min(bends[1], bends[2]) > 1.5 * Math.max(bends[0], bends[3]), `${bends}`);
});

test('hand rig: joints glide, never pop, as a fingertip crosses the board; the hands mirror', () => {
  const start = restTip('L', 'index'), i = FINGERS.indexOf('index');
  for (const code of ['KeyT', 'KeyB', 'KeyR', 'KeyV', 'KeyG']) {
    const end = [KEY[code].x + 0.57, KEY[code].y + 0.66], steps = 200, stride = gap(start, end) / steps;
    let last = null;
    for (let n = 0; n <= steps; n++) {
      const { joints } = reach('L', 'index', start.map((v, k) => v + (end[k] - v) * (n / steps))).fingers[i];
      if (last) joints.forEach((p, j) => assert.ok(gap(p, last[j]) < stride * 4 + 1e-6, `${code} joint ${j} step ${n}: ${gap(p, last[j]) / stride}`));
      last = joints;
    }
  }
  const [l, r] = ['L', 'R'].map((h) => solveHand(h, rests(h), rests(h)));
  l.fingers.slice(4).forEach((f) => f.joints.forEach(([x, y], j) => assert.ok(gap([13.5 - x, y], r.fingers[4].joints[j]) < 1e-6)));
});

// How far a finger turns from its first bone to its last, in degrees. Positive is clockwise on screen.
const turned = ([a, b, c, d]) => {
  const p = [b[0] - a[0], b[1] - a[1]], q = [d[0] - c[0], d[1] - c[1]];
  return (Math.atan2(p[0] * q[1] - p[1] * q[0], p[0] * q[0] + p[1] * q[1]) * 180) / Math.PI;
};

test('hand rig: fingers curl clockwise on the left hand and counter-clockwise on the right, and the thumb the opposite way', () => {
  for (const [hand, way] of [['L', 1], ['R', -1]]) {
    const [pinky, ring, middle, index, thumb] = solveHand(hand, rests(hand), rests(hand)).fingers.map((f) => turned(f.joints) * way);
    assert.ok(Math.min(middle, ring) > 1.5 * Math.max(index, pinky) && Math.min(index, pinky) > 3 && thumb < -20, `${hand}: ${[pinky, ring, middle, index, thumb]}`);
  }
  for (const code of new Set(buildSequence(LEVEL.lines).map((x) => x.code))) {
    const key = KEY[code];
    if (key.finger === 'thumb') continue;
    const t = turned(reach(key.hand, key.finger, keyTip(key.hand, key.finger, code)).fingers[FINGERS.indexOf(key.finger)].joints) * (key.hand === 'L' ? 1 : -1);
    assert.ok(t > 0 && t < 30, `${code} turns ${t}`); // more than this looks broken, not bent
  }
});

test('hand rig: at rest the thumb stands clear of the hand all the way down the screen', () => {
  const { fingers, wrist } = solveHand('L', rests('L'), rests('L')), index = fingers[3].joints, thumb = fingers[4].joints;
  const xAt = (pts, y) => { for (let i = 1; i < pts.length; i++) { const [a, b] = [pts[i - 1], pts[i]]; if ((a[1] - y) * (b[1] - y) <= 0) return a[0] + ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]); } return NaN; };
  const palm = [[wrist[0] + (index[0][0] - fingers[1].joints[0][0]) * 0.6, wrist[1]], ...index];
  for (let y = 4.5; y <= 5.6; y += 0.05) {
    const gap = xAt(thumb, y) - xAt(palm, y) - girth('thumb')[1] - girth('index')[0];
    assert.ok(gap > 0.05, `gap ${gap} at ${y}`); // widest half-widths, so the drawn gap is larger
  }
});

test('hands: the gap beside the thumb stays open down the whole screen while the index reaches', () => {
  const hands = createHands(), W = (v) => [v.x, v.y];
  hands.resize({ height: 720, u: 58.2, board: { left: 204, top: 397 } });
  const limb = (p, a, b, ra, rb) => { // the shader's own shape for one bone, at its widest
    const d = [b[0] - a[0], b[1] - a[1]], t = Math.min(1, Math.max(0, ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / (d[0] ** 2 + d[1] ** 2)));
    return gap(p, [a[0] + d[0] * t, a[1] + d[1] * t]) - (ra + (rb - ra) * t * t * (3 - 2 * t));
  };
  // B is left out: there the index crosses the thumb's place, and the thumb drops out of sight
  'KeyF KeyG KeyR KeyT KeyV KeyJ KeyH KeyU KeyY KeyN KeyM'.split(' ').forEach((code, id) => {
    const { hand, finger } = KEY[code], way = hand === 'L' ? 1 : -1;
    for (let i = 0; i < 90; i++) hands.update(1 / 60, { job: { id, code, hand, finger }, nearness: Math.min(1, i / 20) });
    const u = hands.group.children[hand === 'L' ? 0 : 1].material.uniforms, J = u.uJoint.value.map(W), R = u.uR.value.map((v) => v.toArray()), wrist = W(u.uWrist.value);
    const palm = [wrist[0] + (J[12][0] - J[4][0]) * 0.6, wrist[1] + (J[12][1] - J[4][1]) * 0.6];
    for (let y = 4.7; y < 5.55; y += 0.1) {
      let open = 0;
      for (let n = 0; n < 400; n++) {
        const p = [J[12][0] + way * n * 0.005, y];
        if (Math.min(...[0, 1, 2].map((j) => limb(p, J[16 + j], J[17 + j], R[4][j], R[4][j + 1]))) < 0) break;
        if (Math.min(limb(p, J[12], palm, R[3][0], 0.62), ...[0, 1, 2].map((j) => limb(p, J[12 + j], J[13 + j], R[3][j], R[3][j + 1]))) > 0) open += 0.005;
      }
      assert.ok(open > 0.1, `${code}: ${open.toFixed(2)} open at ${y.toFixed(1)}`);
    }
  });
});

test('hands: the two thumbs never touch, whatever the fingers are doing', () => {
  const hands = createHands();
  hands.resize({ height: 720, u: 58.2, board: { left: 204, top: 397 } });
  [...new Set(buildSequence(LEVEL.lines).map((x) => x.code))].forEach((code, id) => {
    const { finger } = KEY[code], hand = KEY[code].hand === 'B' ? 'R' : KEY[code].hand;
    for (let i = 0; i < 90; i++) hands.update(1 / 60, { job: { id, code, hand, finger }, nearness: Math.min(1, i / 20) });
    const [l, r] = hands.group.children.map((m) => m.material.uniforms.uJoint.value.slice(16));
    const w = girth('thumb'), inner = (j) => r[j].x - w[j] - (l[j].x + w[j]);
    for (const j of [2, 3]) if (Math.max(l[j].y, r[j].y) - w[j] < 5.55) assert.ok( // further down is off the screen
      inner(j) > 0.1, `${code} joint ${j}: ${inner(j).toFixed(2)} apart`);
  });
});

test('assists: the level loses the keyboard and hands about two thirds in and the colours about three quarters in, at a word', () => {
  const seq = buildSequence(LEVEL.lines), cues = [], a = createAssists(LEVEL.assists, seq, (c) => cues.push(c.map((x) => x.name).join('+')));
  const [keyboard, hands, colour] = ASSISTS.map((n) => a.cues.find((c) => c.name === n).from);
  assert.equal(keyboard, hands);
  assert.ok(Math.abs(keyboard / seq.length - 2 / 3) < 0.04 && Math.abs(colour / seq.length - 3 / 4) < 0.04, `${keyboard} ${colour}`);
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
  const seq = seqOf('one two three four'), run = (plan, head) => { const a = createAssists(plan, seq); a.update(0, head); for (let i = 0; i < 200; i++) a.update(1 / 60, head); return [a.keyboard, a.hands, a.colour]; };
  assert.deepEqual(run(undefined, 17), [1, 1, 1]);
  assert.deepEqual(run({ keyboard: null, colour: { at: 0.5 } }, 17), [1, 1, 0]);
  assert.deepEqual(run({ hands: { at: 0.4 } }, 17), [1, 0, 1]);
  const bare = createAssists({ keyboard: { at: 0 }, hands: { at: 0 } }, seq);
  assert.deepEqual([bare.keyboard, bare.hands, bare.colour], [0, 0, 1]);
  bare.update(1 / 60, 0);
  assert.equal(bare.keyboard, 0);
  assert.deepEqual([0, 0.2, 0.5, 1].map((at) => cueIndex(seq, at)), [0, 4, 8, 18]);
  assert.throws(() => createAssists({ colour: { at: 75 } }, seq), /colour\.at/);
});

test('assists: a cue part way through never turns into always or never, even in a drill with no spaces', () => {
  const drill = seqOf('fjfjfjfjfj'), four = seqOf('one two three four');
  assert.deepEqual([0, 0.02, 0.4, 0.6, 0.99, 1].map((at) => cueIndex(drill, at)), [0, 1, 4, 6, 9, 10]);
  assert.deepEqual([0, 0.05, 0.9, 1].map((at) => cueIndex(four, at)), [0, 1, 16, 18]);
  const real = buildSequence(LEVEL.lines);
  assert.deepEqual([2 / 3, 3 / 4].map((at) => cueIndex(real, at)), [143, 165]);
});

test('assists: the flicker dips at most three times, ends dark, and only fades when it is short or motion is reduced', () => {
  const dips = (f, n = 600) => { let count = 0, falling = false; for (let i = 1; i <= n; i++) { const d = f(i / n) - f((i - 1) / n); if (d < -1e-9 && !falling) { falling = true; } else if (d > 1e-9 && falling) { falling = false; count++; } } return count; };
  assert.equal(dips(flickerAt), 3);
  assert.deepEqual([flickerAt(0), flickerAt(1), FLICKER.at(-1)[1]], [1, 0, 0]);
  const levels = (flicker, calm) => { const a = createAssists({ keyboard: { at: 0.5, flicker } }, seqOf('ab cd')); const out = []; for (let i = 0; i < 200; i++) { a.update(1 / 60, 3, calm); out.push(a.keyboard); } return out; };
  const steady = (v) => v.every((x, i) => !i || x <= v[i - 1] + 1e-9) && v.at(-1) === 0;
  assert.ok(!steady(levels(1.5, false)) && steady(levels(1.5, true)) && steady(levels(0.5, false)));
});

test('wrecks: every hull breaks into several pieces that together are the whole ship', () => {
  const area = (g) => { const p = g.attributes.position.array; let sum = 0; for (let i = 0; i < p.length; i += 9) { const u = [0, 1, 2].map((k) => p[i + 3 + k] - p[i + k]), v = [0, 1, 2].map((k) => p[i + 6 + k] - p[i + k]); sum += Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2; } return sum; };
  const { small, wide } = buildHulls();
  for (const { whole, wreck } of small) {
    assert.ok(wreck.userData.pieces >= 6 && wreck.userData.pieces <= 24, `${wreck.userData.pieces} pieces`);
    assert.ok(Math.abs(area(whole) - area(wreck)) < 1e-4 * area(whole), `${area(whole)} ${area(wreck)}`);
    for (const a of Object.values(wreck.attributes)) assert.ok(a.array.every(Number.isFinite));
  }
  assert.ok(wide.wreck.userData.pieces >= 12, `${wide.wreck.userData.pieces} pieces`);
});

test('ascent: still for the last kill, then up out of the city, into cloud before space, and never a jolt', () => {
  for (const calm of [false, true]) {
    const a = createAscent(), step = 1 / 120;
    a.reset(calm);
    let last = { ...flightAt(0, calm), altitude: 0, travel: 0 };
    while (a.t < RESULTS_AT + 3) {
      a.update(step);
      if (a.t < 0.3) assert.ok(a.pitch === 0 && a.altitude === 0);
      assert.ok(a.altitude >= last.altitude && a.travel > last.travel);
      for (const k of ['pitch', 'cloud', 'space', 'thrust', 'drift']) assert.ok(Math.abs(a[k] - last[k]) < 0.06, `${k} jumps at ${a.t}`);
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
