import * as THREE from 'three';
import { type FingerName, type Hand, KEY, type Key, type Layout } from '../layout.ts';
import type { Target } from '../level.ts';
import { FINGERS, girth, MID, type Point, solveHand } from './hand-rig.ts';

export interface FingerId {
  hand: Hand;
  finger: FingerName;
}

/** The key one finger has to press next: `id` changes when the ship does. */
export interface Job extends FingerId {
  id: number;
  code: string;
}

/** A finger as it is posed now. */
export interface Finger extends FingerId {
  tip: Point;
  /** Where its tip was when it set off. */
  from: Point;
  glow: number;
  /** What is left of the pull of a key press, from 1 to 0. */
  tap: number;
}

/** What the hands are asked to show: see `update`. */
export interface HandsFrame {
  job?: Job | null;
  nearness?: number;
  show?: number;
}

// A pair of hands resting on the keyboard, seen from above: a hairline outline, and a breath of
// the finger's colour on the one finger that has work to do. Everything is in board units (1 = one
// key pitch) so it fits any screen. Only the fingertips are aimed; hand-rig.ts finds the joints.

const HOME: Record<Hand, Record<Exclude<FingerName, 'thumb'>, string>> = {
  L: { pinky: 'KeyA', ring: 'KeyS', middle: 'KeyD', index: 'KeyF' },
  R: { pinky: 'Semicolon', ring: 'KeyL', middle: 'KeyK', index: 'KeyJ' },
};
const THUMB_REST: Point = [6.04, 4.42];
const PAD: Point = [0.07, 0.16]; // fingertips land a little off the middle of the cap, clear of the letter
const LOW_PAD = -0.17; // the bottom row is set to the right, so there they land further left, clear of the next finger

const cap = (code: string): Point => {
  const k = KEY[code] as Key;
  return [k.x + k.w / 2 + (k.y === (KEY.KeyZ as Key).y ? LOW_PAD : PAD[0]), k.y + 0.5 + PAD[1]];
};
const flip = ([x, y]: Point): Point => [2 * MID - x, y];

/** Where a finger rests. */
export function restTip(hand: Hand, finger: FingerName) {
  if (finger === 'thumb') return hand === 'L' ? THUMB_REST : flip(THUMB_REST);
  return cap(HOME[hand][finger]);
}

/** Which finger types seq[i]. A space goes to the thumb of the hand that did not type the letter before it. */
export function fingerFor(seq: Target[], i: number): FingerId {
  const key = KEY[seq[i].code] as Key;
  if (key.hand !== 'B') return { hand: key.hand, finger: key.finger };
  const before = i > 0 ? (KEY[seq[i - 1].code] as Key).hand : 'L';
  return { hand: before === 'L' ? 'R' : 'L', finger: 'thumb' };
}

/** The hand that presses `code` while ship i is waited for, right key or wrong: the gun on that side fires. */
export function handFor(seq: Target[], i: number, code: string): Hand {
  if ((KEY[code] as Key).hand !== 'B') return (KEY[code] as Key).hand as Hand;
  let last = i - 1; // the letter typed before; a second space comes from the same thumb
  while (last >= 0 && seq[last].code === 'Space') last--;
  return last >= 0 && (KEY[seq[last].code] as Key).hand === 'R' ? 'L' : 'R';
}

/** Where that finger's tip must be. A thumb stays on its own side of the space bar. */
export const keyTip = (hand: Hand, finger: FingerName, code: string) =>
  finger === 'thumb' ? restTip(hand, finger) : cap(code);

/** Both hands' poses, moved by the convoy so that a tip lands exactly when its ship does. */
export function createPose() {
  const all = (['L', 'R'] as const).flatMap((hand) =>
    FINGERS.map((finger): Finger => {
      const tip = restTip(hand, finger);
      return { hand, finger, tip: [...tip], from: [...tip], glow: 0, tap: 0 };
    }),
  );
  const find = ({ hand, finger }: FingerId) =>
    all.find((f) => f.hand === hand && f.finger === finger) as Finger;
  let active: Finger | null = null,
    job: Job | null = null,
    begun = 0;
  return {
    all,
    /** job: { id, code, hand, finger } for the ship to be shot next, or null. nearness: 0 far, 1 in range. */
    update(dt: number, next: Job | null, nearness: number) {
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
          const to = keyTip(f.hand, f.finger, (job as Job).code);
          const t = Math.min(1, Math.max(0, (nearness - begun) / (1 - begun))),
            k = t * t * (3 - 2 * t);
          f.tip = f.from.map((v, i) => v + (to[i] - v) * k) as Point;
          f.glow = Math.max(f.glow, k); // consecutive work for one finger keeps it lit
        } else {
          const home = restTip(f.hand, f.finger),
            k = 1 - Math.exp(-dt / 0.09);
          f.tip = f.tip.map((v, i) => v + (home[i] - v) * k) as Point;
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
uniform vec2 uJoint[20]; uniform vec4 uR[5]; uniform vec2 uLast[5]; uniform vec3 uHue[5]; uniform float uGlow[5];
uniform vec2 uWrist; uniform float uU, uShow, uFloor;
varying vec2 vP;
const vec3 uWeb = vec3(.04, .28, .26);

// Distance to one bone with flesh on it: wider at the joints than between them.
// t is how far along it the nearest point is, axis the distance to the bone itself.
float limb(vec2 p, vec2 a, vec2 b, float ra, float rb, float waist, out float t, out float axis) {
  vec2 ab = b - a; t = clamp(dot(p - a, ab) / max(dot(ab, ab), 1e-4), 0., 1.);
  axis = length(p - a - ab * t);
  return axis - mix(ra, rb, t * t * (3. - 2. * t)) + waist * 16. * t * t * (1. - t) * (1. - t);
}
float smin(float a, float b, float k) { float h = max(k - abs(a - b), 0.) / k; return min(a, b) - h * h * k * .25; }
// skin stretched over four corners, as a rounded patch; the corners may run either way round
float patchOf(vec2 p, vec2 a, vec2 b, vec2 c, vec2 d, float r) {
  vec2 ac = c - a, bd = d - b; float turn = ac.x * bd.y - ac.y * bd.x < 0. ? -1. : 1.;
  vec2 v[4]; v[0] = a; v[1] = b; v[2] = c; v[3] = d;
  float far = -9., near = 99.; // near: true distance to the outline, so no corner sticks out
  for (int i = 0; i < 4; i++) {
    vec2 e = v[(i + 1) % 4] - v[i], q = p - v[i]; float ee = max(dot(e, e), 1e-6);
    far = max(far, turn * dot(q, vec2(e.y, -e.x)) * inversesqrt(ee));
    q -= e * clamp(dot(q, e) / ee, 0., 1.); near = min(near, dot(q, q));
  }
  return (far > 0. ? sqrt(near) : far) - r;
}
// a line of one weight in true pixels, just inside the edge
float hair(float d) { float s = max(length(vec2(dFdx(d), dFdy(d))), .55 / uU); return 1. - smoothstep(.45, 1.35, abs(d / s + 1.)); }
float stroke(float d) { return 1. - smoothstep(.35, 1.25, abs(d) * uU); }

void main() {
  float t, axis, palm = 9.;
  for (int i = 0; i < 4; i++) {
    vec2 k = uJoint[i * 4], up = mix(k, uJoint[i * 4 + 1], uWeb.x);
    palm = smin(palm, limb(vP, up, uWrist + (k - uJoint[4]) * .6, uR[i].x, .62, 0., t, axis), uWeb.y);
  }
  float f[5]; float bone[5];
  vec3 wash[5]; float washA[5];
  for (int i = 0; i < 5; i++) {
    f[i] = 9.; bone[i] = 0.;
    float along = 0., weight = 0., line = 9., rings = 0., hole = 1.;
    for (int j = 0; j < 3; j++) {
      vec2 a = uJoint[i * 4 + j], b = uJoint[i * 4 + j + 1];
      float seg = limb(vP, a, b, uR[i][j], uR[i][j + 1], j == 0 ? .032 : j == 1 ? .018 : .006, t, axis);
      // the colour runs the length of the finger, and a thumb's starts at its knuckle
      float from = i == 4 ? (j == 0 ? 0. : j == 1 ? 0. : .52) : (j == 0 ? 0. : j == 1 ? .44 : .78);
      float to = i == 4 ? (j == 0 ? 0. : j == 1 ? .52 : 1.) : (j == 0 ? .44 : j == 1 ? .78 : 1.);
      f[i] = smin(f[i], seg, .08);
      float w = exp(-seg * 16.); along += mix(from, to, t) * w; weight += w; // blended, so no step shows at a bent joint
      line = min(line, j < 2 ? axis : length(vP - mix(a, b, min(t, .6)))); // the bone stops short of the fingertip
      float c = length(vP - a);
      if (j > 0 || i < 4) { rings = max(rings, stroke(c - .075)); hole = min(hole, smoothstep(.06, .09, c)); }
    }
    bone[i] = max(stroke(line) * hole, rings);
    washA[i] = (1. - smoothstep(-.05, .02, f[i])) * pow(along / weight, 1.6) * uGlow[i];
  }
  // Where two fingers overlap they meet halfway, unless one is at work: that one lies on top.
  float seam[3]; float own[5];
  for (int i = 0; i < 5; i++) own[i] = 1.;
  for (int i = 0; i < 3; i++) {
    float g = uGlow[i] - uGlow[i + 1];
    seam[i] = mix((f[i] - f[i + 1]) * .5, g > 0. ? f[i] : -f[i + 1], abs(g)); // below 0 is finger i's side
    float both = 1. - smoothstep(0., .04, max(f[i], f[i + 1]));
    own[i] *= 1. - both * smoothstep(-.01, .01, seam[i]);
    own[i + 1] *= 1. - both * smoothstep(-.01, .01, -seam[i]);
  }
  for (int i = 0; i < 5; i++) { washA[i] *= own[i]; wash[i] = uHue[i] * washA[i]; }

  // fingers grow out of the hand with a small rounded web; the thumb stands apart and passes underneath
  float top = palm, touch = 0.;
  for (int i = 0; i < 4; i++) {
    float hold = palm;
    for (int j = max(i - 1, 0); j < min(i + 1, 3); j++) {
      vec2 k = uJoint[j * 4], n = uJoint[j * 4 + 4];
      vec2 kUp = uJoint[j * 4 + 1] - k, nUp = uJoint[j * 4 + 5] - n;
      // a finger that reaches forward does not drag the web up with it: its corner slides down the bone
      float deep = max(k.y + kUp.y * uWeb.z, n.y + nUp.y * uWeb.z) - .10;
      kUp = k + kUp * clamp((deep - k.y) / min(kUp.y, -.1), .02, uWeb.z); nUp = n + nUp * clamp((deep - n.y) / min(nUp.y, -.1), .02, uWeb.z);
      hold = min(hold, patchOf(vP, k, kUp, nUp, n, .05));
      hold = min(hold, patchOf(vP, k, n, uWrist + (n - uJoint[4]) * .6, uWrist + (k - uJoint[4]) * .6, .10));
      // two fingers pressed together share one line, down to the web
      if (j == i) touch = max(touch, stroke(seam[j]) * (1. - smoothstep(0., 1.5 / uU, max(f[j], f[j + 1]))) * smoothstep(.12, .50, dot(vP - k, uJoint[j * 4 + 1] - k) / dot(uJoint[j * 4 + 1] - k, uJoint[j * 4 + 1] - k)));
    }
    top = min(top, smin(f[i], hold, uWeb.y));
  }
  float d = min(top, f[4]);
  float over = smoothstep(-.01, .02, top); // 0 where the hand covers the thumb

  float px = 1. / uU, fade = 1. - .85 * smoothstep(uFloor - .9, uFloor, vP.y);
  float line = max(hair(d), touch);
  // where the index reaches across the thumb, its edge carries on over it
  line = max(line, hair(top) * (1. - smoothstep(-.02, .02, f[4])));
  float inside = 1. - smoothstep(-px, px, d);
  float rim = inside * exp(d * 7.);

  float marks = 0., bones = 0.;
  vec3 col = vec3(0.); float glow = 0.;
  for (int i = 0; i < 5; i++) {
    float seen = i == 4 ? over : own[i];
    vec2 ax = uLast[i];
    // the skin creases over the bent joints, arched the way a tube tipping away from you is
    for (int j = 1; j < 3; j++) {
      if (i == 4 && j == 1) continue;
      vec2 m = vP - uJoint[i * 4 + j];
      m = vec2(dot(m, vec2(-ax.y, ax.x)), dot(m, ax)) / uR[i][j];
      float arc = m.y - .34 + .50 * m.x * m.x;
      marks = max(marks, .8 * seen * stroke(arc * uR[i][j]) * (1. - smoothstep(.35, .65, abs(m.x))));
    }
    bones = max(bones, seen * bone[i]);
    col = max(col, wash[i] * seen); glow = max(glow, washA[i] * seen);
  }
  vec3 ink = vec3(.78, .86, .94);
  float la = line * .22 + marks * inside * .10 + bones * inside * .14 + rim * .028;
  gl_FragColor = vec4(ink * la * fade + col * .30, clamp((la + inside * .05) * fade + glow * .20, 0., 1.)) * uShow;
}`;

export function createHands() {
  const pose = createPose();
  const group = new THREE.Group();
  const c = new THREE.Color();
  const sides = (['L', 'R'] as const).map((hand) => {
    const fingers = pose.all.filter((f) => f.hand === hand);
    const uniforms = {
      uOrigin: { value: new THREE.Vector2() },
      uU: { value: 50 },
      uBox: { value: new THREE.Vector4() },
      uFloor: { value: 6 },
      uWrist: { value: new THREE.Vector2() },
      uShow: { value: 0 },
      uJoint: { value: Array.from({ length: 20 }, () => new THREE.Vector2()) },
      uLast: { value: FINGERS.map(() => new THREE.Vector2()) },
      uR: { value: FINGERS.map((f) => new THREE.Vector4(...girth(f))) },
      uGlow: { value: [0, 0, 0, 0, 0] },
      uHue: {
        value: fingers.map((f) => {
          c.setHex(
            (KEY[f.finger === 'thumb' ? 'Space' : HOME[hand][f.finger]] as Key).color,
            THREE.LinearSRGBColorSpace,
          );
          return new THREE.Vector3(c.r, c.g, c.b);
        }),
      },
    };
    const mat = new THREE.ShaderMaterial({
      vertexShader: vert,
      fragmentShader: frag,
      uniforms,
      transparent: true,
      depthTest: false,
      side: THREE.DoubleSide,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = 5;
    group.add(mesh);
    return {
      hand,
      fingers,
      rests: FINGERS.map((f) => restTip(hand, f)),
      u: uniforms,
      mesh,
      tuck: 0,
    };
  });

  let floor = 6;
  return {
    group,
    tips: () =>
      pose.all.map(({ hand, finger, tip, glow }) => ({ hand, finger, tip: [...tip], glow })),
    resize(layout: Layout) {
      floor = (layout.height - layout.board.top) / layout.u;
      for (const s of sides) {
        s.u.uOrigin.value.set(layout.board.left, layout.board.top);
        s.u.uU.value = layout.u;
        s.u.uFloor.value = floor;
      }
    },
    /** job and nearness as in createPose. show: how visible the hands are, 0 to 1. */
    update(dt: number, { job = null, nearness = 0, show = 1 }: HandsFrame) {
      pose.update(dt, job, nearness);
      sides.forEach((s, n) => {
        s.mesh.visible = show > 0.004;
        s.u.uShow.value = show;
        // The thumb drops back when the index comes down beside it (V, N, M), right out of sight for B,
        // and shifts over with the hand when it reaches inwards.
        const side = s.hand === 'L' ? 1 : -1,
          index = s.fingers[3].tip,
          rest = s.rests[3];
        const across = Math.max(0, (index[0] - rest[0]) * side);
        const aim = Math.max(0, index[1] - rest[1]) * (0.25 + 1.2 * Math.min(1, across / 1.5) ** 2);
        s.tuck += (aim - s.tuck) * (1 - Math.exp(-dt / 0.08)); // unhurried, so it never shoots back up
        const tuck = s.tuck;
        // It also gives way to the other hand's index, which comes right over to it for B.
        const [ox, oy] = sides[1 - n].fingers[3].tip,
          over = Math.min(1, Math.max(0, oy - rest[1]));
        const yields = 0.55 * over * Math.max(0, (side > 0 ? 2 * MID - ox : ox) - 6.15);
        const tips = s.fingers.map((f): Point => {
          const dip = 0.1 * Math.sin(Math.PI * f.tap); // the small pull of a key press
          return f.finger === 'thumb'
            ? [
                f.tip[0] + side * (0.06 * Math.min(1, across) - 0.4 * yields - dip * 0.6),
                f.tip[1] + tuck + yields + dip * 0.6,
              ]
            : [f.tip[0], f.tip[1] + dip];
        });
        // a finger coming down to the bottom row comes down to the right too, so the one beside it moves over
        const aside = [0, 0, 0, 0],
          next = side; // which way the finger to the right lies in FINGERS order
        for (let i = 0; i < 4; i++) {
          const [x, y] = s.fingers[i].tip,
            home = s.rests[i];
          const push =
            Math.min(1, Math.max(0, y - home[1])) * Math.min(1, Math.max(0, (x - home[0]) / 0.25));
          aside[i] -= 0.05 * push;
          if (i + next >= 0 && i + next < 4) {
            tips[i + next][0] += 0.16 * push;
            aside[i + next] += 0.16 * push;
          }
          if (i + 2 * next >= 0 && i + 2 * next < 4) {
            tips[i + 2 * next][0] += 0.06 * push;
            aside[i + 2 * next] += 0.1 * push;
          }
        }
        const { fingers, wrist } = solveHand(s.hand, tips, s.rests, aside);
        const box = [99, 99, -99];
        fingers.forEach(({ joints, last }, i) => {
          joints.forEach(([x, y], j) => {
            s.u.uJoint.value[i * 4 + j].set(x, y);
            box[0] = Math.min(box[0], x);
            box[1] = Math.min(box[1], y);
            box[2] = Math.max(box[2], x);
          });
          s.u.uLast.value[i].set(...last);
          s.u.uGlow.value[i] = s.fingers[i].glow;
        });
        s.u.uWrist.value.set(...wrist);
        s.u.uBox.value.set(box[0] - 0.6, box[1] - 0.45, box[2] + 0.6, floor); // draw no more than the hand covers
      });
    },
  };
}
