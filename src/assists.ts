// The help a level gives, and when it takes it away: the keyboard, the hands and the finger colours.
// No rendering here. Each one is a level from 1 (on) to 0 (gone) that only ever changes the picture;
// the rules and the ships' flight never read it.

import type { Target } from './level.ts';

export type AssistName = 'keyboard' | 'hands' | 'colour';

export const ASSISTS: AssistName[] = ['keyboard', 'hands', 'colour'];

/** When a level takes one away: see level.ts. */
export interface CuePlan {
  at: number;
  flicker?: number;
}

/** null, or leaving one out, keeps it to the end. */
export interface AssistPlan {
  keyboard?: CuePlan | null;
  hands?: CuePlan | null;
  colour?: (CuePlan & { grey?: number }) | null;
}

/** An assist the level takes away. */
export interface PlannedCue {
  name: AssistName;
  /** The ship it waits for. */
  from: number;
  /** Seconds it takes to fail. */
  flicker: number;
  /** Seconds since it began to fail, or null before that. */
  t: number | null;
}

/** An assist the level keeps: `from` is never reached, so it never begins. */
export interface KeptCue {
  name: AssistName;
  from: number;
  flicker?: undefined;
  t: null;
}

export type Cue = PlannedCue | KeptCue;

/** Each assist's own level, from 1 (on) to 0 (gone), and what changes it. */
export interface Assists extends Record<AssistName, number> {
  cues: Cue[];
  reset(): void;
  restore(): void;
  update(dt: number, head: number, calm?: boolean): void;
  paint(hex: number): number;
}

// How failing power comes and goes: [share of the flicker, level]. Three dips, each a little worse.
export const FLICKER: [share: number, level: number][] = [
  [0, 1],
  [0.05, 0.3],
  [0.15, 1],
  [0.36, 0.88],
  [0.41, 0.14],
  [0.54, 0.72],
  [0.68, 0.55],
  [0.73, 0.05],
  [0.84, 0.34],
  [1, 0],
];
const FLASH_LIMIT = 1; // seconds: three dips in less than this could flash too fast to be safe, so it fades

export function flickerAt(k: number) {
  if (k <= 0) return 1;
  if (k >= 1) return 0;
  const n = FLICKER.findIndex(([t]) => t > k),
    [t0, a] = FLICKER[n - 1],
    [t1, b] = FLICKER[n];
  return a + (b - a) * ((k - t0) / (t1 - t0));
}

/**
 * The ship a cue waits for. 0 is before the first and 1 is after the last, so never. Anything between
 * moves to the nearest word start, or stays put if the text's own start or end is nearer than any word.
 */
export function cueIndex(seq: Target[], at: number) {
  const n = seq.length,
    want = at * n;
  if (at === 0 || at === 1) return want;
  const off = (i: number) => Math.abs(i - want);
  let best = off(0) < off(n) ? 0 : n;
  for (let i = 1; i < n; i++) if (seq[i - 1].code === 'Space' && off(i) <= off(best)) best = i;
  return best === 0 || best === n ? Math.min(n - 1, Math.max(1, Math.round(want))) : best;
}

const lerpHex = (a: number, b: number, k: number) =>
  [16, 8, 0].reduce(
    (out, s) => out | (Math.round(((a >> s) & 255) * (1 - k) + ((b >> s) & 255) * k) << s),
    0,
  );

/** plan: { keyboard, hands, colour }, each { at, flicker } or null to keep it all level. See level.ts. */
export function createAssists(
  plan: AssistPlan = {},
  seq: Target[],
  onCue: (begun: PlannedCue[]) => void = () => {},
): Assists {
  const cues = ASSISTS.map((name): Cue => {
    const cue = plan[name];
    if (!cue) return { name, from: Infinity } satisfies Omit<KeptCue, 't'> as KeptCue; // reset() sets t
    const { at, flicker = 1.2 } = cue;
    if (!(at >= 0 && at <= 1)) throw new Error(`assists.${name}.at must be from 0 to 1, not ${at}`);
    if (!(flicker >= 0))
      throw new Error(`assists.${name}.flicker must be a number of seconds, not ${flicker}`);
    return { name, from: cueIndex(seq, at), flicker } satisfies Omit<PlannedCue, 't'> as PlannedCue;
  });
  const grey = plan.colour?.grey ?? 0xaeb8c2;
  const self: Assists = {
    cues,
    /** Everything back as the level starts. A cue at 0 is off from the first frame. */
    reset() {
      for (const c of cues) {
        c.t = c.from === 0 ? Infinity : null;
        self[c.name] = c.from === 0 ? 0 : 1;
      }
    },
    /** Everything on, whatever the level says: the results are a report, not a test. */
    restore() {
      for (const c of cues) {
        c.t = null;
        self[c.name] = 1;
      }
    },
    /** head: ships shot so far. calm: fade instead of flickering. */
    update(dt, head, calm = false) {
      const begun: PlannedCue[] = [];
      for (const c of cues) {
        if (c.t === null && head >= c.from && head < seq.length) {
          c.t = 0;
          begun.push(c as PlannedCue); // only a planned cue's ship can be reached
        } else if (c.t !== null) c.t += dt;
        if (c.t === null) continue;
        const k = c.flicker > 0 ? Math.min(1, c.t / c.flicker) : 1;
        self[c.name] = calm || c.flicker < FLASH_LIMIT ? 1 - k : flickerAt(k);
      }
      if (begun.length) onCue(begun);
    },
    /** A finger colour as it is drawn right now, on its way to grey. */
    paint: (hex) => (self.colour === 1 ? hex : lerpHex(grey, hex, self.colour)),
  } satisfies Omit<Assists, AssistName> as Assists; // reset() sets the three levels
  self.reset();
  return self;
}
