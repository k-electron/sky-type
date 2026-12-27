// The skeleton under the hands. Given where the fingertips are, it works out where every joint sits
// and how that looks from above. Units are key pitches. It thinks in left-hand space, where the
// thumb is to the right, and the right hand is the same thing mirrored.

import type { FingerName, Hand } from '../layout.ts';

/** A spot on the board, or a direction across it, in key pitches. */
export type Point = [x: number, y: number];
type Bones = [proximal: number, middle: number, distal: number];
/** Half-widths at the knuckle, the two joints and the tip. */
type Girth = [knuckle: number, middle: number, end: number, tip: number];
/** A finger's four joints, knuckle first and tip last. */
export type Joints = [Point, Point, Point, Point];

export interface FingerPose {
  joints: Joints;
  /** The way the finger points, and the way its last bone does. */
  axis: Point;
  last: Point;
  bend: number;
}

interface FingerShape {
  knuckle: Point;
  bones: Bones;
  r: Girth;
}

export const MID = 6.75; // halfway between F and J: the hands mirror about it
export const FINGERS: FingerName[] = ['pinky', 'ring', 'middle', 'index', 'thumb'];

// knuckle: where it rests. bones: knuckle to middle joint, to end joint, to tip, in the proportions
// of a real hand. The forearms come in from the sides of the keyboard, so each hand is turned inwards:
// the index knuckle sits furthest back and that finger reaches almost straight, the short pinky does
// too, and the long middle and ring fingers curl. r: half-widths at the knuckle, two joints and tip.
const HAND: Record<Exclude<FingerName, 'thumb'>, FingerShape> = {
  pinky: { knuckle: [2.02, 5.18], bones: [1.4, 0.8, 0.6], r: [0.33, 0.295, 0.26, 0.225] },
  ring: { knuckle: [3.02, 5.0], bones: [1.62, 1.0, 0.67], r: [0.36, 0.335, 0.298, 0.26] },
  middle: { knuckle: [4.0, 5.06], bones: [1.72, 1.08, 0.7], r: [0.37, 0.345, 0.306, 0.268] },
  index: { knuckle: [4.87, 5.4], bones: [1.54, 0.9, 0.62], r: [0.36, 0.34, 0.302, 0.262] },
};
// The more a finger bends, the more it tips over towards the pinky side, so from above all four curl the
// same way: clockwise from palm to tip on the left hand, counter-clockwise on the right.
const LEAN = -0.115;
const ARC = -0.055; // and even a stretched finger keeps a little of that curve
// The thumb lies flat, so its bend is seen in full: wrist joint, knuckle, one more joint, tip.
// It stands clear of the hand all the way down; they only meet at the wrist, below the screen. Being
// opposable, it bends the other way from the fingers: out from the hand, then back in towards the index.
const THUMB: {
  root: Point;
  knuckle: Point;
  bones: [proximal: number, distal: number];
  r: Girth;
} = {
  root: [4.7, 7.7],
  knuckle: [5.74, 6.1],
  bones: [1.02, 0.82],
  r: [0.46, 0.39, 0.335, 0.29],
};
const LIFT = 0.8; // the knuckles stand this far above the keys
const LAST_BONE = 0.32; // seen from above, the last bone never gets shorter than this

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** How far a chain of three bones reaches when its middle joint bends by a and the end joint by 0.6 a. */
const chain = ([p, m, d]: Bones, a: number): Point => [
  p + m * Math.cos(a) + d * Math.cos(1.6 * a),
  -m * Math.sin(a) - d * Math.sin(1.6 * a),
];

/** The bend that makes the bones span `reach`. Longer reach, straighter finger. */
function bend(bones: Bones, reach: number) {
  let lo = 0,
    hi = 2;
  for (let i = 0; i < 22; i++) {
    const a = (lo + hi) / 2;
    if (Math.hypot(...chain(bones, a)) > reach) lo = a;
    else hi = a;
  }
  return (lo + hi) / 2;
}

function solveFinger({ bones }: FingerShape, knuckle: Point, tip: Point): FingerPose {
  let [bx, by] = knuckle;
  // out of reach, or folded too tight: the hand moves, the fingertip stays on its key
  const longest = Math.sqrt(((bones[0] + bones[1] + bones[2]) * 0.985) ** 2 - LIFT * LIFT);
  const side = tip[0] - bx,
    short = Math.hypot(side, tip[1] - by) - longest;
  if (short > 0 && Math.abs(side) < longest * 0.8)
    by = tip[1] + Math.sqrt(longest * longest - side * side); // forwards, not sideways
  const dx = tip[0] - bx,
    dy = tip[1] - by,
    flat = Math.hypot(dx, dy) || 1e-6,
    ux = dx / flat,
    uy = dy / flat;
  const span = clamp(flat, 1.45, longest);
  bx = tip[0] - ux * span;
  by = tip[1] - uy * span;
  const a = bend(bones, Math.hypot(span, LIFT));
  const [cx, cz] = chain(bones, a),
    pitch = Math.atan2(-LIFT, span) - Math.atan2(cz, cx);
  const along1 = bones[0] * Math.cos(pitch),
    along2 = along1 + bones[1] * Math.cos(pitch - a);
  const up1 = LIFT + bones[0] * Math.sin(pitch),
    up2 = up1 + bones[1] * Math.sin(pitch - a);
  const end = Math.min(along2, span - LAST_BONE),
    mid = Math.min(along1, end - 0.4);
  const at = (s: number, up: number): Point => {
    // height above the straight line from knuckle to tip becomes sideways bow
    // but never so much, so near the tip, that the finger looks broken sideways
    const most = 0.46 * (span - s),
      bow =
        most * Math.tanh((Math.max(0, up - LIFT * (1 - s / span)) * LEAN * a) / most) +
        ARC * 4 * (s / span) * (1 - s / span);
    return [bx + ux * s - uy * bow, by + uy * s + ux * bow];
  };
  const joints: Joints = [[bx, by], at(mid, up1), at(end, up2), [...tip]];
  const nx = tip[0] - joints[2][0],
    ny = tip[1] - joints[2][1],
    n = Math.hypot(nx, ny);
  return { joints, axis: [ux, uy], last: [nx / n, ny / n], bend: a };
}

function solveThumb(shift: Point, tip: Point): FingerPose {
  let k: Point = [THUMB.knuckle[0] + shift[0], THUMB.knuckle[1] + shift[1]];
  const [a, b] = THUMB.bones,
    dx = tip[0] - k[0],
    dy = tip[1] - k[1],
    d = Math.hypot(dx, dy) || 1e-6;
  const span = clamp(d, 1.2, (a + b) * 0.985),
    ux = dx / d,
    uy = dy / d;
  k = [tip[0] - ux * span, tip[1] - uy * span];
  const s = (a * a - b * b + span * span) / (2 * span),
    out = Math.sqrt(Math.max(0, a * a - s * s));
  const j: Point = [k[0] + ux * s - uy * out, k[1] + uy * s + ux * out];
  const l = Math.hypot(tip[0] - j[0], tip[1] - j[1]);
  const axis: Point = [(tip[0] - j[0]) / l, (tip[1] - j[1]) / l];
  return {
    joints: [[THUMB.root[0] + shift[0], THUMB.root[1] + shift[1]], k, j, [...tip]],
    axis,
    last: axis,
    bend: Math.PI - Math.acos(clamp((a * a + b * b - span * span) / (2 * a * b), -1, 1)),
  };
}

/**
 * hand: 'L' or 'R'. tips and rests: five board points in FINGERS order, where each fingertip is and
 * where it rests. aside: how far each knuckle is nudged to the right. Returns the five fingers' joints (knuckle first, tip last) and the wrist.
 */
export function solveHand(hand: Hand, tips: Point[], rests: Point[], aside = [0, 0, 0, 0]) {
  const flip = hand === 'L' ? (p: Point) => p : ([x, y]: Point): Point => [2 * MID - x, y];
  const t = tips.map(flip),
    rest = rests.map(flip);
  const off = t.map((p, i): Point => [p[0] - rest[i][0], p[1] - rest[i][1]]);
  // the whole hand drifts a little towards the reach
  const drift = [0.06, 0.12].map((k, n) => off.slice(0, 4).reduce((sum, o) => sum + o[n], 0) * k);
  const fingers = FINGERS.map((name, i) => {
    if (name === 'thumb')
      return solveThumb([drift[0] + off[i][0] * 0.8, drift[1] * 0.3 + off[i][1] * 0.8], t[i]);
    const { knuckle } = HAND[name]; // a reaching finger swings from its knuckle, and brings it along a little
    return solveFinger(
      HAND[name],
      [
        knuckle[0] + drift[0] + off[i][0] * 0.04 + (hand === 'L' ? aside[i] : -aside[i]),
        knuckle[1] +
          drift[1] +
          off[i][1] * (off[i][1] > 0 ? 0.55 : name === 'index' || name === 'pinky' ? 0.6 : 0.3),
      ],
      t[i],
    ); // and the hand backs off for the bottom row
  });
  const mirror = ([x, y]: Point): Point => (hand === 'L' ? [x, y] : [-x, y]);
  return {
    wrist: flip([3.2 + drift[0], 8.0 + drift[1]]),
    fingers: fingers.map((f) => ({
      ...f,
      joints: f.joints.map(flip) as Joints,
      axis: mirror(f.axis),
      last: mirror(f.last),
    })),
  };
}

/** Half-widths of a finger at its four joints. */
export const girth = (finger: FingerName) => (finger === 'thumb' ? THUMB : HAND[finger]).r;
