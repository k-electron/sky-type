import { KEY } from './layout.js';

// The rules, with no rendering and no clock of their own. `front` is a position in the
// sequence: when front === head, that ship is in shoot range. front never passes head,
// so two ships in range is impossible rather than merely avoided.

const INTRO_FROM = 7; // ships of approach before the first one arrives
const INTRO_TIME = 2.4;
const BUFFERED_ADVANCE = 0.045; // seconds to pull the next ship in when its key is already pressed
const CREEP = { most: 0.24, time: 1.1 }; // how far, in places, the queue edges up behind a waiting ship
const ADVANCE = { min: 0.085, max: 0.36, ofRhythm: 0.6 };

export class Run {
  constructor(sequence, emit = () => {}) {
    this.seq = sequence;
    this.emit = emit;
    this.phase = 'ready'; // ready | intro | playing | done
    this.head = 0;
    this.front = -INTRO_FROM;
    this.u = 0; // progress of the current advance, 0..1
    this.creep = 0;
    this.pending = 0; // correct keys pressed before their ship arrived
    this.time = 0; // seconds since the first ship came into range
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
    this.introT = 0;
    this.emit('start');
  }

  get inRange() { return this.phase === 'playing' && this.front === this.head; }
  /** How many places ship i is from shoot range. The rest keep closing in while the first one waits. */
  ahead(i) { return i - this.front - (i > this.head ? this.creep : 0); }
  get expected() { return this.seq[this.head + this.pending] ?? null; }
  get progress() { return this.head / this.seq.length; }
  get accuracy() { const hits = this.head; return hits + this.duds ? hits / (hits + this.duds) : 1; }
  get wpm() { return this.time > 0.5 ? (this.head / 5) / (this.time / 60) : 0; }
  /** 0..1, how deep into a clean fast streak the player is. Drives music and scenery. */
  get heat() { return Math.min(1, this.streak / 60); }

  /** Returns 'hit' | 'queued' | 'dud' | 'ignored'. */
  press(code) {
    const key = KEY[code];
    if (!key?.fires) return 'ignored';
    if (this.phase === 'intro') {
      // An eager start is kept as the first ship closes in. Nothing here counts against you.
      if (this.front <= -1 || code !== this.expected?.code) return 'ignored';
      this.pending++;
      this.stat(code).hits++;
      this.lastPress = 0;
      return 'queued';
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
    if (this.inRange) { this.fire(); return 'hit'; }
    return 'queued';
  }

  stat(code) { return (this.perKey[code] ??= { hits: 0, time: 0, timed: 0, duds: 0 }); }

  fire() {
    const target = this.seq[this.head];
    this.pending--;
    this.head++;
    this.streak++;
    this.bestStreak = Math.max(this.bestStreak, this.streak);
    this.kills.push(this.time);
    // Carry the creep into the next advance, so no ship ever jumps.
    this.front += this.creep;
    this.u = 1 - Math.sqrt(1 - this.creep);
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
  slowKeys(most = 4) {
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
    if (this.pending) return BUFFERED_ADVANCE;
    return Math.min(ADVANCE.max, Math.max(ADVANCE.min, this.rhythm * ADVANCE.ofRhythm));
  }

  /** dt moves the ships and may be clamped after a stall; clock is the real time that passed. */
  update(dt, clock = dt) {
    if (this.phase === 'intro') {
      this.introT += dt;
      const t = Math.min(1, this.introT / INTRO_TIME);
      this.front = t === 1 ? 0 : -INTRO_FROM * (1 - t) ** 2.2;
      if (t === 1) {
        this.phase = 'playing';
        this.emit('range', this.seq[0]);
        if (this.pending) this.fire();
      }
      return;
    }
    if (this.phase !== 'playing') return;
    this.time += clock;
    if (this.inRange) this.creep += (CREEP.most - this.creep) * (1 - Math.exp(-dt / CREEP.time));
    // Spend the whole step, so a slow frame can clear several queued shots, one ship at a time.
    let left = dt;
    while (left > 0 && this.phase === 'playing' && this.front < this.head) {
      const need = (1 - this.u) * this.advanceTime();
      if (left < need) {
        this.u += left / this.advanceTime();
        this.front = this.head - 1 + ease(this.u);
        return;
      }
      left -= need;
      this.u = 1;
      this.front = this.head;
      this.emit('range', this.seq[this.head]);
      if (this.pending) this.fire();
    }
  }
}

const ease = (u) => 1 - (1 - u) ** 2;
