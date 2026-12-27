import { KEY, type Key } from './layout.ts';
import type { Target } from './level.ts';

// The rules, with no rendering and no clock of their own. `front` is a position in the
// sequence: when front === head, that ship is in shoot range. front never passes head,
// so two ships in range is impossible rather than merely avoided.

export type Phase = 'ready' | 'intro' | 'playing' | 'done';
export type Press = 'hit' | 'queued' | 'dud' | 'ignored';

/** How one key has gone: seconds are summed over the `timed` hits that had one before them. */
export interface KeyStat {
  hits: number;
  time: number;
  timed: number;
  duds: number;
}

export interface Kill extends Target {
  streak: number;
  last: boolean;
}

/** What the rules tell the game, as the arguments of one call. */
export type RunEvent =
  | [type: 'start']
  | [type: 'dud', event: { code: string; expected: Target }]
  | [type: 'range', event: Target]
  | [type: 'kill', event: Kill]
  | [type: 'done'];

const INTRO_FROM = 7; // ships of approach before the first one arrives
const INTRO_TIME = 2.4;
// Catching up with keys typed ahead of their ships. Speeds are in places a second: at least `least`,
// enough to reach the last key typed in about `lag` seconds, at most about a ship a frame.
const RUSH = { least: 22, most: 60, lag: 0.08, ramp: 0.03, step: 1 / 240 };
const CREEP = { most: 0.24, time: 1.1 }; // how far, in places, the queue edges up behind a waiting ship
const ADVANCE = { min: 0.085, max: 0.36, ofRhythm: 0.6 };

export class Run {
  // `declare`: the constructor assigns these, and a plain field would define each as undefined first.
  declare seq: Target[];
  declare emit: (...event: RunEvent) => void;
  declare phase: Phase;
  declare head: number;
  declare front: number;
  declare speed: number;
  declare creep: number;
  declare pending: number;
  declare time: number;
  declare streak: number;
  declare bestStreak: number;
  declare duds: number;
  declare rhythm: number;
  declare lastPress: number | null;
  declare perKey: Record<string, KeyStat>;
  declare dudAt: Set<number>;
  declare kills: number[];

  constructor(sequence: Target[], emit: (...event: RunEvent) => void = () => {}) {
    this.seq = sequence;
    this.emit = emit;
    this.phase = 'ready';
    this.head = 0;
    this.front = -INTRO_FROM;
    this.speed = 0; // places a second the convoy is moving
    this.creep = 0;
    this.pending = 0; // correct keys pressed before their ship arrived
    this.time = 0; // seconds since the first right key, or since the first ship came into range if that was sooner
    this.streak = 0;
    this.bestStreak = 0;
    this.duds = 0;
    this.rhythm = 0.42; // smoothed seconds between correct presses
    this.lastPress = null;
    this.perKey = {}; // code -> { hits, time, duds }
    this.dudAt = new Set(); // indices that needed more than one try
    this.kills = []; // time of each kill, used for pace
  }

  start() {
    if (this.phase !== 'ready') return;
    this.phase = 'intro';
    this.emit('start');
  }

  get inRange() {
    return this.phase === 'playing' && this.front === this.head;
  }
  /** How many places ship i is from shoot range. The rest keep closing in while the first one waits. */
  ahead(i: number) {
    return i - this.front - (i > this.head ? this.creep : 0);
  }
  get expected() {
    return this.seq[this.head + this.pending] ?? null;
  }
  get progress() {
    return this.head / this.seq.length;
  }
  get accuracy() {
    const hits = this.head;
    return hits + this.duds ? hits / (hits + this.duds) : 1;
  }
  get wpm() {
    return this.time > 0.5 ? this.head / 5 / (this.time / 60) : 0;
  }
  /** Seconds a kill over the last three, which a sudden burst changes at once. */
  get pace() {
    const k = this.kills,
      n = Math.min(3, k.length - 1);
    return n > 0 ? ((k.at(-1) as number) - (k.at(-1 - n) as number)) / n : this.rhythm;
  }
  /** 0..1, how deep into a clean fast streak the player is. Drives music and scenery. */
  get heat() {
    return Math.min(1, this.streak / 60);
  }

  /** code: any KeyboardEvent.code, on the board or not. */
  press(code: string): Press {
    const key: Key | undefined = KEY[code];
    if (!key?.fires) return 'ignored';
    if (this.phase === 'intro') {
      // The first right key starts play, however far off its ship is. Until then nothing counts against you.
      if (code !== this.expected?.code) return 'ignored';
      this.phase = 'playing';
    }
    if (this.phase !== 'playing' || !this.expected) return 'ignored';

    if (code !== this.expected.code) {
      this.duds++;
      this.streak = 0;
      this.stat(this.expected.code).duds++;
      this.dudAt.add(this.expected.i);
      this.emit('dud', { code, expected: this.expected });
      return 'dud';
    }

    const gap = this.time - (this.lastPress ?? 0);
    if (this.lastPress !== null) {
      this.rhythm += (Math.min(gap, 0.9) - this.rhythm) * 0.18;
      const s = this.stat(code);
      s.time += Math.min(gap, 3);
      s.timed++;
    }
    this.lastPress = this.time;
    this.stat(code).hits++;
    this.pending++;
    if (this.inRange) {
      this.fire();
      return 'hit';
    }
    return 'queued';
  }

  stat(code: string) {
    this.perKey[code] ??= { hits: 0, time: 0, timed: 0, duds: 0 };
    return this.perKey[code];
  }

  fire() {
    const target = this.seq[this.head];
    this.pending--;
    this.head++;
    this.streak++;
    this.bestStreak = Math.max(this.bestStreak, this.streak);
    this.kills.push(this.time);
    // Carry the creep into the next advance, so no ship ever jumps.
    this.front += this.creep;
    this.creep = 0;
    this.emit('kill', { ...target, streak: this.streak, last: this.head === this.seq.length });
    if (this.head === this.seq.length) {
      this.phase = 'done';
      this.emit('done');
    }
  }

  /**
   * Keys that really cost time, worst first. A key seen once or twice proves little, so each
   * average is pulled towards the typical one by two imaginary ordinary presses.
   */
  slowKeys(most = 4): string[] {
    const seen = Object.entries(this.perKey).filter(([, s]) => s.timed);
    if (!seen.length) return [];
    const means = seen.map(([, s]) => s.time / s.timed).sort((a, b) => a - b);
    const typical = means[means.length >> 1];
    return seen
      .map(([code, s]) => ({ code, cost: (s.time + 2 * typical) / (s.timed + 2) / typical }))
      .filter((k) => k.cost > 1.2 && (k.cost - 1) * typical > 0.03) // under 30 ms is timing noise, not a habit
      .sort((a, b) => b.cost - a.cost)
      .slice(0, most)
      .map((k) => k.code);
  }

  advanceTime() {
    return Math.min(ADVANCE.max, Math.max(ADVANCE.min, this.rhythm * ADVANCE.ofRhythm));
  }

  /** dt moves the ships and may be clamped after a stall; clock is the real time that passed. */
  update(dt: number, clock = dt) {
    if (this.phase === 'playing') {
      this.time += clock;
      if (this.inRange) this.creep += (CREEP.most - this.creep) * (1 - Math.exp(-dt / CREEP.time));
    }
    // Spend the whole step, so a slow frame can clear several queued shots, one ship at a time.
    let left = dt;
    while (
      left > 1e-9 &&
      this.front < this.head &&
      (this.phase === 'playing' || this.phase === 'intro')
    ) {
      const step = this.pending ? Math.min(left, RUSH.step) : left;
      left -= this.pending ? this.rush(step) : this.glide(step);
      if (this.front < this.head) continue;
      if (this.phase === 'intro') this.phase = 'playing';
      if (!this.pending) this.speed = 0;
      this.emit('range', this.seq[this.head]);
      if (this.pending) this.fire();
    }
  }

  /** Nothing typed ahead: the next ship eases in at the player's own pace. Returns the time used. */
  glide(dt: number) {
    const gap = this.head - this.front,
      intro = this.phase === 'intro';
    const [from, power, time] = intro ? [INTRO_FROM, 2.2, INTRO_TIME] : [1, 2, this.advanceTime()];
    const x = (gap / from) ** (1 / power),
      next = x - dt / time; // x is the share of the approach still to run
    this.front = next > 1e-9 ? this.head - from * next ** power : this.head;
    this.speed = ((from * power) / time) * Math.max(0, next) ** (power - 1);
    return next > 1e-9 ? dt : x * time;
  }

  /** Keys are waiting: the convoy gathers speed, more the further behind it is, so no shot is ever long in coming. */
  rush(dt: number) {
    const gap = this.head - this.front,
      behind = gap + this.pending - 1; // places to the last key typed
    const want = Math.min(RUSH.most, Math.max(RUSH.least, behind / RUSH.lag));
    this.speed += (want - this.speed) * (1 - Math.exp(-dt / RUSH.ramp));
    const used = Math.min(dt, gap / this.speed);
    this.front = used < dt ? this.head : Math.min(this.head, this.front + this.speed * dt);
    return used;
  }
}
