import * as THREE from 'three';
import { KEY } from '../layout.js';

// A pair of hands resting on the keyboard, seen from above: a hairline outline, and a breath of
// the finger's colour on the one finger that has work to do. Everything is in board units (1 = one
// key pitch) so it fits any screen. Only the fingertips are aimed; the rest of the hand follows.

const FINGERS = ['pinky', 'ring', 'middle', 'index', 'thumb'];
const HOME = {
  L: { pinky: 'KeyA', ring: 'KeyS', middle: 'KeyD', index: 'KeyF' },
  R: { pinky: 'Semicolon', ring: 'KeyL', middle: 'KeyK', index: 'KeyJ' },
};
const MID = 6.75; // halfway between F and J: the hands mirror about it

// Left hand at rest, right hand mirrored. Each finger: knuckle, middle joint bow, radii base/joint/tip.
const SHAPE = {
  pinky: { base: [2.70, 4.86], bow: 0.11, r: [0.33, 0.315, 0.245] },
  ring: { base: [3.46, 4.50], bow: 0.06, r: [0.37, 0.365, 0.28] },
  middle: { base: [4.28, 4.38], bow: 0.00, r: [0.38, 0.375, 0.29] },
  index: { base: [5.08, 4.56], bow: -0.08, r: [0.38, 0.37, 0.285] },
  thumb: { base: [5.02, 6.05], bow: -0.20, r: [0.50, 0.40, 0.32] },
};
const THUMB_REST = [6.12, 4.58];
const PAD = [0.07, 0.16]; // fingertips land a little off the middle of the cap, clear of the letter

const cap = (code) => { const k = KEY[code]; return [k.x + k.w / 2 + PAD[0], k.y + 0.5 + PAD[1]]; };
const flip = ([x, y]) => [2 * MID - x, y];

/** Where a finger rests. */
export function restTip(hand, finger) {
  if (finger === 'thumb') return hand === 'L' ? THUMB_REST : flip(THUMB_REST);
  return cap(HOME[hand][finger]);
}

/** Which finger types seq[i]. A space goes to the thumb of the hand that did not type the letter before it. */
export function fingerFor(seq, i) {
  const key = KEY[seq[i].code];
  if (key.hand !== 'B') return { hand: key.hand, finger: key.finger };
  const before = i > 0 ? KEY[seq[i - 1].code].hand : 'L';
  return { hand: before === 'L' ? 'R' : 'L', finger: 'thumb' };
}

/** Where that finger's tip must be. A thumb stays on its own side of the space bar. */
export const keyTip = (hand, finger, code) => (finger === 'thumb' ? restTip(hand, finger) : cap(code));

/** Both hands' poses, moved by the convoy so that a tip lands exactly when its ship does. */
export function createPose() {
  const all = ['L', 'R'].flatMap((hand) => FINGERS.map((finger) => {
    const tip = restTip(hand, finger);
    return { hand, finger, tip: [...tip], from: [...tip], glow: 0, tap: 0 };
  }));
  const find = ({ hand, finger }) => all.find((f) => f.hand === hand && f.finger === finger);
  let active = null, job = null, begun = 0;
  return {
    all,
    /** job: { id, code, hand, finger } for the ship to be shot next, or null. nearness: 0 far, 1 in range. */
    update(dt, next, nearness) {
      if (next?.id !== job?.id) {
        if (active) active.tap = 1; // it just pressed
        job = next;
        active = next ? find(next) : null;
        if (active) active.from = [...active.tip];
        begun = Math.min(nearness, 0.9); // a ship that crept closer while the last one waited is already part way
      }
      for (const f of all) {
        f.tap = Math.max(0, f.tap - dt / 0.14);
        if (f === active) {
          const to = keyTip(f.hand, f.finger, job.code);
          const t = Math.min(1, Math.max(0, (nearness - begun) / (1 - begun))), k = t * t * (3 - 2 * t);
          f.tip = f.from.map((v, i) => v + (to[i] - v) * k);
          f.glow = Math.max(f.glow, k); // consecutive work for one finger keeps it lit
        } else {
          const home = restTip(f.hand, f.finger), k = 1 - Math.exp(-dt / 0.09);
          f.tip = f.tip.map((v, i) => v + (home[i] - v) * k);
          f.glow *= Math.exp(-dt / 0.11);
        }
      }
    },
  };
}

const vert = /* glsl */ `
uniform vec2 uOrigin; uniform float uU; uniform vec4 uBox; varying vec2 vP;
void main() { vP = mix(uBox.xy, uBox.zw, uv); gl_Position = projectionMatrix * vec4(uOrigin + vP * uU, 0., 1.); }`;

const frag = /* glsl */ `
precision highp float;
uniform vec2 uBase[5], uJoint[5], uTip[5]; uniform vec3 uR[5], uHue[5]; uniform float uGlow[5];
uniform vec2 uWrist; uniform float uU, uShow, uFloor;
varying vec2 vP;

// distance to a capsule with a different radius at each end; t is how far along it the nearest point is
float cone(vec2 p, vec2 a, vec2 b, float ra, float rb, out float t) {
  vec2 ab = b - a; t = clamp(dot(p - a, ab) / dot(ab, ab), 0., 1.);
  return length(p - a - ab * t) - mix(ra, rb, t * t * (3. - 2. * t));
}
float smin(float a, float b, float k) { float h = max(k - abs(a - b), 0.) / k; return min(a, b) - h * h * k * .25; }

void main() {
  float t, palm = 9.;
  for (int i = 0; i < 4; i++) palm = smin(palm, cone(vP, uBase[i], uWrist + (uBase[i] - uBase[1]) * .55, uR[i].x + .06, .62, t), .6);
  float d = palm;
  vec3 wash = vec3(0.); float washA = 0., last = 9., index_ = 9.;
  for (int i = 0; i < 5; i++) {
    float t1, t2;
    float a = cone(vP, uBase[i], uJoint[i], uR[i].x, uR[i].y, t1), b = cone(vP, uJoint[i], uTip[i], uR[i].y, uR[i].z, t2);
    float f = min(a, b);
    d = min(d, smin(f, palm, i == 4 ? .8 : .4));
    if (i > 0 && i < 4) { // skin between neighbours: rounds the valley, and only near the knuckles
      float k = .55 * smoothstep(-.95, .05, vP.y - .5 * (uBase[i].y + uBase[i - 1].y));
      d = min(d, smin(f, last, k + .001));
    }
    last = f;
    if (i == 3) index_ = f;
    // the finger's colour, strongest at the tip and gone by the knuckle
    float along = b < a ? .45 + .55 * t2 : .45 * t1;
    float in_ = 1. - smoothstep(-.05, .02, f);
    float w = in_ * pow(along, 1.6) * uGlow[i];
    wash = max(wash, uHue[i] * w); washA = max(washA, w);
  }
  float px = 1. / uU, fade = 1. - .85 * smoothstep(uFloor - 1.3, uFloor, vP.y);
  // in true pixels, so the line keeps one weight where the fingers blend into the hand
  float slope = max(length(vec2(dFdx(d), dFdy(d))), px * .35);
  float line = 1. - smoothstep(.45, 1.35, abs(d / slope + 1.));
  float inside = 1. - smoothstep(-px, px, d);
  float rim = inside * exp(d * 7.);
  // nails and knuckle creases, fainter still
  float marks = 0.;
  for (int i = 0; i < 5; i++) {
    vec2 ax = normalize(uTip[i] - uJoint[i]), q = vP - uTip[i];
    q = vec2(dot(q, vec2(-ax.y, ax.x)), dot(q, ax)) / uR[i].z;
    vec2 n = q - vec2(0., .22);
    float nail = pow(pow(abs(n.x) / .56, 3.) + pow(abs(n.y) / .62, 3.), 1. / 3.);
    float seen = i == 4 ? smoothstep(-.02, .02, index_) : 1.; // the index passes over the thumb
    marks = max(marks, seen * (1. - smoothstep(.5, 1.5, abs(nail - 1.) * uR[i].z * .58 * uU)));
    vec2 m = vP - uJoint[i];
    m = vec2(dot(m, vec2(-ax.y, ax.x)), dot(m, ax)) / uR[i].y;
    marks = max(marks, seen * .7 * (1. - smoothstep(.5, 1.5, abs(m.y - .10 + .22 * m.x * m.x) * uR[i].y * uU)) * (1. - smoothstep(.30, .55, abs(m.x))));
  }
  vec3 ink = vec3(.78, .86, .94);
  float la = line * .24 + marks * inside * .10 + rim * .035;
  vec3 col = ink * la * fade + wash * .30;
  float alpha = (la + inside * .05) * fade + washA * .20;
  gl_FragColor = vec4(col, clamp(alpha, 0., 1.)) * uShow;
}`;

export function createHands() {
  const pose = createPose();
  const group = new THREE.Group();
  const c = new THREE.Color();
  const five = (make) => Array.from({ length: 5 }, make);
  const sides = ['L', 'R'].map((hand) => {
    const fingers = pose.all.filter((f) => f.hand === hand);
    const uniforms = {
      uOrigin: { value: new THREE.Vector2() }, uU: { value: 50 }, uBox: { value: new THREE.Vector4() }, uFloor: { value: 6 },
      uWrist: { value: new THREE.Vector2() }, uShow: { value: 0 },
      uBase: { value: five(() => new THREE.Vector2()) }, uJoint: { value: five(() => new THREE.Vector2()) }, uTip: { value: five(() => new THREE.Vector2()) },
      uR: { value: FINGERS.map((f) => new THREE.Vector3(...SHAPE[f].r)) }, uGlow: { value: [0, 0, 0, 0, 0] },
      uHue: { value: fingers.map((f) => { c.setHex(KEY[f.finger === 'thumb' ? 'Space' : HOME[hand][f.finger]].color, THREE.LinearSRGBColorSpace); return new THREE.Vector3(c.r, c.g, c.b); }) },
    };
    const mat = new THREE.ShaderMaterial({ vertexShader: vert, fragmentShader: frag, uniforms, transparent: true, depthTest: false, side: THREE.DoubleSide,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = 5;
    group.add(mesh);
    return { hand, fingers, u: uniforms, mesh, sway: [0, 0] };
  });

  let floor = 6;
  return {
    group,
    tips: () => pose.all.map(({ hand, finger, tip, glow }) => ({ hand, finger, tip: [...tip], glow })),
    resize(layout) {
      floor = (layout.height - layout.board.top) / layout.u;
      for (const s of sides) {
        s.u.uOrigin.value.set(layout.board.left, layout.board.top);
        s.u.uU.value = layout.u;
        s.u.uFloor.value = floor;
      }
    },
    /** job and nearness as in createPose. glowAll lights every finger, to teach the colours. */
    update(dt, { job = null, nearness = 0, show = 1, glowAll = 0 }) {
      pose.update(dt, job, nearness);
      for (const s of sides) {
        s.mesh.visible = show > 0.004;
        s.u.uShow.value = show;
        // the whole hand drifts a little towards the reach
        let dx = 0, dy = 0;
        s.fingers.forEach((f) => { const h = restTip(f.hand, f.finger); dx += (f.tip[0] - h[0]) * 0.2; dy += (f.tip[1] - h[1]) * 0.2; });
        // The thumb tucks away when the index comes down across it (B, N, V, M).
        const side = s.hand === 'L' ? 1 : -1, index = s.fingers[3].tip, rest = restTip(s.hand, 'index');
        const tuck = Math.max(0, index[1] - rest[1]) * (0.35 + 0.65 * Math.min(1, Math.max(0, (index[0] - rest[0]) * side) / 1.5));
        const box = [99, 99, -99];
        s.fingers.forEach((f, i) => {
          const shape = SHAPE[f.finger];
          let [bx, by] = shape.base;
          if (side < 0) bx = 2 * MID - bx;
          const h = restTip(f.hand, f.finger); // a reaching finger brings its own knuckle along, or it would fold up on itself
          bx += dx + (f.tip[0] - h[0]) * 0.25; by += dy + (f.tip[1] - h[1]) * 0.3;
          let [tx, ty] = f.tip;
          if (f.finger === 'thumb') { tx += side * 0.40 * tuck; ty += 0.50 * tuck; }
          const len = Math.hypot(tx - bx, ty - by) || 1;
          const dip = 0.10 * Math.sin(Math.PI * f.tap); // the small pull of a key press
          tx += ((bx - tx) / len) * dip; ty += ((by - ty) / len) * dip;
          box[0] = Math.min(box[0], tx, bx); box[1] = Math.min(box[1], ty); box[2] = Math.max(box[2], tx, bx);
          const bow = shape.bow * side;
          s.u.uBase.value[i].set(bx, by);
          s.u.uTip.value[i].set(tx, ty);
          s.u.uJoint.value[i].set(bx + (tx - bx) * 0.52 + ((ty - by) / len) * bow, by + (ty - by) * 0.52 - ((tx - bx) / len) * bow);
          s.u.uGlow.value[i] = Math.max(f.glow, glowAll);
        });
        s.u.uWrist.value.set((s.hand === 'L' ? 3.75 : 2 * MID - 3.75) + dx, 7.6 + dy);
        s.u.uBox.value.set(box[0] - 0.6, box[1] - 0.45, box[2] + 0.6, floor); // draw no more than the hand covers
      }
    },
  };
}
