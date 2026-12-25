// The skeleton under the hands. Given where the fingertips are, it works out where every joint sits
// and how that looks from above. Units are key pitches. It thinks in left-hand space, where the
// thumb is to the right, and the right hand is the same thing mirrored.

export const MID = 6.75; // halfway between F and J: the hands mirror about it
export const FINGERS = ['pinky', 'ring', 'middle', 'index', 'thumb'];

// knuckle: where it rests. bones: knuckle to middle joint, to end joint, to tip.
// lean: how far the bent finger tips over sideways, which is what shows its curl from above.
// r: half-widths at the knuckle, middle joint, end joint and tip.
const HAND = {
  pinky: { knuckle: [2.44, 5.34], bones: [1.50, 0.86, 0.62], lean: -0.36, r: [0.36, 0.300, 0.262, 0.225] },
  ring: { knuckle: [3.36, 5.04], bones: [1.62, 1.00, 0.66], lean: -0.22, r: [0.40, 0.345, 0.300, 0.260] },
  middle: { knuckle: [4.27, 4.96], bones: [1.68, 1.06, 0.68], lean: 0.05, r: [0.41, 0.355, 0.310, 0.268] },
  index: { knuckle: [5.12, 5.16], bones: [1.62, 0.96, 0.64], lean: 0.22, r: [0.40, 0.350, 0.305, 0.262] },
};
// The thumb lies flat, so its bend is seen in full: wrist joint, knuckle, one more joint, tip.
const THUMB = { root: [4.15, 6.75], knuckle: [4.92, 5.42], bones: [1.02, 0.78], r: [0.52, 0.43, 0.345, 0.295] };
const LIFT = 0.8; // the knuckles stand this far above the keys
const NAIL_END = 0.32; // seen from above, the last bone never gets shorter than this

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** How far a chain of three bones reaches when its middle joint bends by a and the end joint by 0.45 a. */
const chain = ([p, m, d], a) => [p + m * Math.cos(a) + d * Math.cos(1.45 * a), -m * Math.sin(a) - d * Math.sin(1.45 * a)];

/** The bend that makes the bones span `reach`. Longer reach, straighter finger. */
function bend(bones, reach) {
  let lo = 0, hi = 2;
  for (let i = 0; i < 22; i++) {
    const a = (lo + hi) / 2;
    if (Math.hypot(...chain(bones, a)) > reach) lo = a; else hi = a;
  }
  return (lo + hi) / 2;
}

function solveFinger({ bones, lean }, knuckle, tip) {
  let [bx, by] = knuckle;
  const dx = tip[0] - bx, dy = tip[1] - by, flat = Math.hypot(dx, dy) || 1e-6, ux = dx / flat, uy = dy / flat;
  // out of reach, or folded too tight: the hand moves, the fingertip stays on its key
  const longest = Math.sqrt(((bones[0] + bones[1] + bones[2]) * 0.985) ** 2 - LIFT * LIFT);
  const span = clamp(flat, 1.45, longest);
  bx = tip[0] - ux * span; by = tip[1] - uy * span;
  const a = bend(bones, Math.hypot(span, LIFT));
  const [cx, cz] = chain(bones, a), pitch = Math.atan2(-LIFT, span) - Math.atan2(cz, cx);
  const along1 = bones[0] * Math.cos(pitch), along2 = along1 + bones[1] * Math.cos(pitch - a);
  const up1 = LIFT + bones[0] * Math.sin(pitch), up2 = up1 + bones[1] * Math.sin(pitch - a);
  const end = Math.min(along2, span - NAIL_END), mid = Math.min(along1, end - 0.40);
  const at = (s, up) => { // height above the straight line from knuckle to tip becomes sideways bow
    // but never so much, so near the tip, that the finger looks broken sideways
    const most = 0.30 * (span - s), bow = most * Math.tanh(Math.max(0, up - LIFT * (1 - s / span)) * lean / most);
    return [bx + ux * s - uy * bow, by + uy * s + ux * bow];
  };
  return { joints: [[bx, by], at(mid, up1), at(end, up2), [...tip]], axis: [ux, uy], bend: a, slope: clamp((span - end) / bones[2], 0.35, 1) };
}

function solveThumb(shift, tip) {
  let k = [THUMB.knuckle[0] + shift[0], THUMB.knuckle[1] + shift[1]];
  const [a, b] = THUMB.bones, dx = tip[0] - k[0], dy = tip[1] - k[1], d = Math.hypot(dx, dy) || 1e-6;
  const span = clamp(d, 1.2, (a + b) * 0.985), ux = dx / d, uy = dy / d;
  k = [tip[0] - ux * span, tip[1] - uy * span];
  const s = (a * a - b * b + span * span) / (2 * span), out = Math.sqrt(Math.max(0, a * a - s * s));
  const j = [k[0] + ux * s - uy * out, k[1] + uy * s + ux * out]; // it bends away from the hand
  const l = Math.hypot(tip[0] - j[0], tip[1] - j[1]);
  return { joints: [[THUMB.root[0] + shift[0], THUMB.root[1] + shift[1]], k, j, [...tip]], axis: [(tip[0] - j[0]) / l, (tip[1] - j[1]) / l], bend: Math.PI - Math.acos(clamp((a * a + b * b - span * span) / (2 * a * b), -1, 1)), slope: 0.9 };
}

/**
 * hand: 'L' or 'R'. tips and rests: five board points in FINGERS order, where each fingertip is and
 * where it rests. Returns the five fingers' joints (knuckle first, tip last) and the wrist.
 */
export function solveHand(hand, tips, rests) {
  const flip = hand === 'L' ? (p) => p : ([x, y]) => [2 * MID - x, y];
  const t = tips.map(flip), rest = rests.map(flip);
  const off = t.map((p, i) => [p[0] - rest[i][0], p[1] - rest[i][1]]);
  // the whole hand drifts a little towards the reach
  const drift = [0, 1].map((n) => off.reduce((sum, o) => sum + o[n], 0) * 0.16);
  const fingers = FINGERS.map((name, i) => {
    if (name === 'thumb') return solveThumb([drift[0] + off[i][0] * 0.6, drift[1] + off[i][1] * 0.6], t[i]);
    const { knuckle } = HAND[name]; // a reaching finger brings its own knuckle along
    return solveFinger(HAND[name], [knuckle[0] + drift[0] + off[i][0] * 0.25, knuckle[1] + drift[1] + off[i][1] * (off[i][1] > 0 ? 0.55 : 0.3)], t[i]); // and the hand backs off for the bottom row
  });
  const mirror = ([x, y]) => (hand === 'L' ? [x, y] : [-x, y]);
  return {
    wrist: flip([3.75 + drift[0], 8.0 + drift[1]]),
    fingers: fingers.map((f) => ({ ...f, joints: f.joints.map(flip), axis: mirror(f.axis) })),
  };
}

/** Half-widths of a finger at its four joints. */
export const girth = (finger) => (finger === 'thumb' ? THUMB : HAND[finger]).r;
