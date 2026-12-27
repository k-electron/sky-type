// All sound is synthesized here. The score is D minor at 104 bpm. Shots take their pitch
// from whatever chord is sounding, so typing plays a line over the music.

import { FLICKER } from './assists.ts';
import type { Phase } from './run.ts';
import type { Burst } from './world/fireworks.ts';

type Layer = 'pad' | 'bass' | 'kick' | 'arp' | 'snare' | 'hats';

/** One bar: the bass root and the pad's voicing, as MIDI notes. */
interface Chord {
  root: number;
  pad: number[];
}

/** One step of a parameter's automation. 'set' is the default. */
type Point = [value: number, time: number, how?: 'set' | 'lin' | 'exp'];

/** Where every sound ends up, built once on unlock. */
interface Graph {
  mute: GainNode;
  fade: GainNode;
  music: GainNode;
  sfx: GainNode;
  noise: AudioBuffer;
  hall: GainNode;
  sfxVerb: GainNode;
}

/** One playthrough of the score. A layer's own entry is the level it was last sent to. */
interface Session extends Partial<Record<Layer, number>> {
  mode: 'song' | 'bed';
  bus: GainNode;
  verb: GainNode;
  duck: GainNode;
  L: Record<Layer, GainNode>;
  padTone: BiquadFilterNode;
  bassTone: BiquadFilterNode;
  arpIn: GainNode;
  echo: DelayNode;
  back: GainNode;
  /** When it began, and the next sixteenth to schedule. */
  t0: number;
  step: number;
  closed?: number;
  /** How far the filters have opened, following the heat. */
  open?: number;
  /** When each quiet layer was last wanted. */
  tail?: Partial<Record<Layer, number>>;
}

/** A shot as the game reports it. The score reads neither the streak nor what was typed. */
export interface Shot {
  heat?: number;
  pan?: number;
  endsWord?: boolean;
  last?: boolean;
  streak?: number;
  char?: string;
  index?: number;
}

export interface GameAudio {
  muted: boolean;
  /** Voices still on the graph. For tests. */
  readonly voices: number;
  /** The MIDI note of the last shot. */
  lastNote?: number;
  unlock(): void;
  setMuted(m: boolean): void;
  start(): void;
  range(): void;
  hit(shot?: Shot): void;
  dud(shot?: { pan?: number }): void;
  fail(power?: { seconds?: number; deep?: boolean }): void;
  land(): void;
  pop(burst?: Partial<Burst>): void;
  finale(): void;
  pause(): void;
  resume(): void;
  update(game?: { heat?: number; rhythm?: number; phase?: Phase }): void;
}

const MUTE_KEY = 'sky-type:muted';
const BPM = 104;
const STEP = 60 / BPM / 4; // a sixteenth
const BAR = STEP * 16;
const LOOKAHEAD = 0.16;
const MAX_SHOTS = 10;

const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);
const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const smooth = (v: number, a: number, b: number) => {
  const t = clamp((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};

// bass root, pad voicing. One bar each.
const SONG: Chord[] = [
  { root: 38, pad: [50, 57, 60, 64, 65] }, // Dm9
  { root: 38, pad: [50, 57, 60, 65, 69] }, // Dm7
  { root: 34, pad: [50, 53, 58, 60, 65] }, // Bbadd9
  { root: 36, pad: [48, 55, 60, 62, 64] }, // Cadd9
  { root: 31, pad: [50, 55, 58, 62, 65] }, // Gm7
  { root: 31, pad: [50, 55, 57, 58, 62] }, // Gm9
  { root: 41, pad: [48, 53, 57, 60, 67] }, // Fadd9
  { root: 33, pad: [48, 52, 57, 60, 67] }, // Am7
];
// After the level: slower, no drums, ends every phrase at home.
const BED: Chord[] = [
  { root: 34, pad: [50, 53, 58, 62, 65] }, // Bb
  { root: 36, pad: [48, 55, 60, 62, 64] }, // Cadd9
  { root: 38, pad: [50, 57, 62, 64, 65] }, // Dm add9
  { root: 38, pad: [50, 57, 60, 65, 69] }, // Dm7
];
const BASS = [1, 0, 0.55, 0.8, 0, 0.6, 0.9, 0, 1, 0, 0.55, 0.8, 0, 0.7, 0.6, 0.8];
const ARP = [0, 2, 4, 1, 3, 2, 4, 3, 0, 3, 2, 4, 1, 4, 3, 2];
const WALK = [1, 1, -1, 2, -1, 1, 1, -2, 1, -1, 2, -1, -1];

// A layer's level for a given heat. Bass and pad never leave.
const LAYERS: Record<Layer, (heat: number) => number> = {
  pad: () => 1,
  bass: (h) => 0.7 + 0.3 * h,
  kick: (h) => smooth(h, 0.03, 0.18),
  arp: (h) => smooth(h, 0.12, 0.45),
  snare: (h) => smooth(h, 0.22, 0.5),
  hats: (h) => smooth(h, 0.35, 0.75),
};

function readMuted() {
  try {
    return localStorage.getItem(MUTE_KEY) === '1';
  } catch {
    return false;
  }
}

/** `context`, `music` and `sfx` exist so a test can render one bus offline. */
export function createAudio({
  context = null,
  music: musicLevel = 1,
  sfx: sfxLevel = 1,
}: {
  context?: BaseAudioContext | null;
  music?: number;
  sfx?: number;
} = {}): GameAudio {
  // `ctx` and `g` are null until unlock. The casts below are in code that only runs after it.
  let ctx: BaseAudioContext | null = null,
    g: Graph | null = null,
    session: Session | null = null;
  let muted = context ? false : readMuted();
  let paused = false,
    suspendTimer = 0;
  let heat = 0,
    rhythm = 0.42,
    lastHit = -9,
    walk = 4,
    dir = 1;
  let live = 0; // voices that have started and not yet been disconnected
  const shots: { amp: GainNode; end: number }[] = [];

  // ---- building blocks ----
  const param = (p: AudioParam, points: Point[]) => {
    // [value, time, 'set' | 'lin' | 'exp']
    for (const [v, t, how = 'set'] of points) {
      if (how === 'set') p.setValueAtTime(v, t);
      else if (how === 'lin') p.linearRampToValueAtTime(v, t);
      else p.exponentialRampToValueAtTime(Math.max(v, 1e-4), t);
    }
  };
  const gain = (v = 1, to?: AudioNode) => {
    const n = (ctx as BaseAudioContext).createGain();
    n.gain.value = v;
    if (to) n.connect(to);
    return n;
  };
  const filter = (type: BiquadFilterType, freq: number, q: number, to?: AudioNode) => {
    const n = (ctx as BaseAudioContext).createBiquadFilter();
    n.type = type;
    n.frequency.value = freq;
    n.Q.value = q;
    if (to) n.connect(to);
    return n;
  };
  const osc = (type: OscillatorType, freq: number, to: AudioNode | AudioParam, detune = 0) => {
    const n = (ctx as BaseAudioContext).createOscillator();
    n.type = type;
    n.frequency.value = freq;
    n.detune.value = detune;
    n.connect(to as AudioNode); // or a parameter it modulates: connect takes either
    return n;
  };
  const noise = (to: AudioNode) => {
    const n = (ctx as BaseAudioContext).createBufferSource();
    n.buffer = (g as Graph).noise;
    n.loop = true;
    n.connect(to);
    return n;
  };

  /** Start sources together, and take every node of the voice off the graph once the last one ends. */
  function play(
    sources: (OscillatorNode | AudioBufferSourceNode)[],
    nodes: AudioNode[],
    t0: number,
    t1: number,
  ) {
    let left = sources.length;
    live++;
    for (const s of sources) {
      s.onended = () => {
        if (--left) return;
        for (const n of [...sources, ...nodes]) n.disconnect();
        live--;
      };
      // only a noise source has a buffer, and starts somewhere inside it
      if ((s as AudioBufferSourceNode).buffer)
        (s as AudioBufferSourceNode).start(t0, Math.random() * 0.8);
      else s.start(t0);
      s.stop(t1);
    }
  }

  let ending: GainNode[] = [],
    engines: GainNode | null = null; // buses of the last finale

  function build() {
    const out = gain(0.86, (ctx as BaseAudioContext).destination);
    const mute = gain(muted ? 0 : 1, out);
    const limiter = (ctx as BaseAudioContext).createDynamicsCompressor();
    param(limiter.threshold, [[-7, 0]]);
    param(limiter.knee, [[4, 0]]);
    param(limiter.ratio, [[20, 0]]);
    param(limiter.attack, [[0.002, 0]]);
    param(limiter.release, [[0.14, 0]]);
    limiter.connect(mute);
    const fade = gain(1, limiter); // pause
    const music = gain(0.62 * musicLevel, fade);
    const sfx = gain(0.95 * sfxLevel, fade);

    const sr = (ctx as BaseAudioContext).sampleRate;
    const noiseBuf = (ctx as BaseAudioContext).createBuffer(1, sr, sr);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;

    // A dark hall: noise that decays and loses its top as it goes.
    const len = Math.floor(sr * 2.4);
    const ir = (ctx as BaseAudioContext).createBuffer(2, len, sr);
    for (let c = 0; c < 2; c++) {
      const b = ir.getChannelData(c);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const x = i / len;
        lp += (Math.random() * 2 - 1 - lp) * (0.5 - 0.42 * x);
        b[i] = lp * (1 - x) ** 3.2 * Math.min(1, i / (sr * 0.012));
      }
    }
    const hall = (ctx as BaseAudioContext).createConvolver();
    hall.buffer = ir;
    const verb = (level: number, to: AudioNode) => {
      const send = gain(1);
      send.connect(hall);
      hall.connect(gain(level, to));
      return send;
    };
    g = {
      mute,
      fade,
      music,
      sfx,
      noise: noiseBuf,
      hall: verb(0.5, fade),
    } satisfies Omit<Graph, 'sfxVerb'> as Graph; // the send needs the hall
    g.sfxVerb = gain(0.16, g.hall); // sent after the bus fader, so soloing a bus also solos its tail
    sfx.connect(g.sfxVerb);
  }

  // ---- music ----
  /** Everything one playthrough schedules hangs off one gain, so a restart can drop it whole. */
  function openSession(mode: Session['mode'], at: number): Session {
    const bus = gain(1, (g as Graph).music);
    const duck = gain(1, bus);
    const verb = gain(0.3 * musicLevel, (g as Graph).hall);
    bus.connect(verb);
    const L = {} as Record<Layer, GainNode>;
    for (const k of Object.keys(LAYERS) as Layer[])
      L[k] = gain(k === 'pad' || k === 'bass' ? 1 : 0, k === 'kick' || k === 'snare' ? bus : duck);
    const padTone = filter('lowpass', 700, 0.6, L.pad);
    const bassTone = filter('lowpass', 420, 2.5, L.bass);
    const echo = (ctx as BaseAudioContext).createDelay(1);
    echo.delayTime.value = STEP * 3;
    const back = gain(0.36, echo);
    echo.connect(back);
    echo.connect(L.arp);
    const arpIn = gain(1, L.arp);
    arpIn.connect(gain(0.4, echo));
    return { mode, bus, verb, duck, L, padTone, bassTone, arpIn, echo, back, t0: at, step: 0 };
  }

  function closeSession(s: Session, over: number) {
    const now = (ctx as BaseAudioContext).currentTime;
    s.bus.gain.cancelScheduledValues(now);
    s.bus.gain.setTargetAtTime(0, now, over / 4);
    s.closed = now + over + 0.1;
    const drop = () => {
      s.bus.disconnect();
      s.verb.disconnect();
      s.back.disconnect();
      s.echo.disconnect();
    };
    if (context) return; // offline renders are short and collected whole
    setTimeout(drop, (over + 0.4) * 1000);
  }

  const chordAt = (t: number) => {
    if (!session) return SONG[0];
    const list = session.mode === 'bed' ? BED : SONG;
    const bar = Math.floor(Math.max(0, t - session.t0) / BAR);
    return list[(session.mode === 'bed' ? bar >> 1 : bar) % list.length];
  };

  function pad(s: Session, chord: Chord, t: number, length: number, level: number) {
    const amp = gain(0, s.padTone);
    param(amp.gain, [
      [0, t],
      [level, t + 0.5, 'lin'],
      [level * 0.85, t + length - 0.1, 'lin'],
      [0, t + length + 0.7, 'lin'],
    ]);
    const src = chord.pad.flatMap((m, i) => [
      osc('sawtooth', hz(m), amp, -7 + i),
      osc('sawtooth', hz(m), amp, 7 - i),
    ]);
    play(src, [amp], t, t + length + 0.75);
  }

  function bass(s: Session, midi: number, t: number, v: number, len = STEP * 0.92) {
    const amp = gain(0, s.bassTone);
    param(amp.gain, [
      [0, t],
      [0.15 * v, t + 0.006, 'lin'],
      [0.09 * v, t + len * 0.5, 'lin'],
      [0, t + len, 'lin'],
    ]);
    const sub = gain(0, s.L.bass);
    param(sub.gain, [
      [0, t],
      [0.13 * v, t + 0.008, 'lin'],
      [0, t + len, 'lin'],
    ]);
    play(
      [osc('sawtooth', hz(midi), amp), osc('square', hz(midi), amp, 6), osc('sine', hz(midi), sub)],
      [amp, sub],
      t,
      t + len + 0.01,
    );
  }

  function pluck(s: Session, midi: number, t: number, v: number) {
    const amp = gain(0, s.arpIn);
    const tone = filter('lowpass', 900, 5, amp);
    param(tone.frequency, [
      [900 + 2600 * heat, t],
      [600, t + 0.16, 'exp'],
    ]);
    param(amp.gain, [
      [0, t],
      [v, t + 0.004, 'lin'],
      [0.0005, t + 0.2, 'exp'],
    ]);
    play(
      [osc('sawtooth', hz(midi), tone), osc('square', hz(midi), tone, 9)],
      [amp, tone],
      t,
      t + 0.21,
    );
  }

  function kick(s: Session, t: number, level: number) {
    const amp = gain(0, s.L.kick);
    param(amp.gain, [
      [0, t],
      [0.55, t + 0.002, 'lin'],
      [0.3, t + 0.07, 'exp'],
      [0.0005, t + 0.26, 'exp'],
    ]);
    const o = osc('sine', 150, amp);
    param(o.frequency, [
      [165, t],
      [52, t + 0.06, 'exp'],
      [43, t + 0.24, 'exp'],
    ]);
    play([o], [amp], t, t + 0.27);
    const p = s.duck.gain;
    const low = 1 - 0.42 * level;
    param(p, [
      [low, t + 0.012, 'lin'],
      [1, t + STEP * 2.6, 'lin'],
    ]);
  }

  function snare(s: Session, t: number) {
    const amp = gain(0, s.L.snare);
    param(amp.gain, [
      [0, t],
      [0.3, t + 0.002, 'lin'],
      [0.13, t + 0.09, 'exp'],
      [0.0005, t + 0.2, 'exp'],
    ]);
    const band = filter('bandpass', 1700, 0.7, amp);
    const body = gain(0, s.L.snare);
    param(body.gain, [
      [0.22, t],
      [0.0005, t + 0.1, 'exp'],
    ]);
    play([noise(band), osc('triangle', 185, body)], [amp, band, body], t, t + 0.21);
  }

  function hat(s: Session, t: number, v: number, len: number) {
    const amp = gain(0, s.L.hats);
    param(amp.gain, [
      [v, t],
      [0.0005, t + len, 'exp'],
    ]);
    const hp = filter('highpass', 7800, 0.7, amp);
    play([noise(hp)], [amp, hp], t, t + len + 0.01);
  }

  function scheduleStep(s: Session, n: number, t: number) {
    const i = n % 16,
      bar = Math.floor(n / 16);
    if (s.mode === 'bed') {
      if (n % 32 === 0) {
        const c = BED[(bar >> 1) % 4];
        pad(s, c, t, BAR * 2, 0.036);
        bass(s, c.root, t, 0.35, BAR * 1.4);
      }
      if (n % 4 === 2 && (n * 7) % 5 < 3) {
        const c = BED[(bar >> 1) % 4];
        pluck(s, c.pad[(n * 3) % 5] + 12, t, 0.09);
      }
      return;
    }
    const c = SONG[bar % SONG.length];
    // Layers glide in quickly and leave over about two bars, so a dud thins the mix without a hole in it.
    for (const k in LAYERS) {
      const want = LAYERS[k as Layer](heat);
      const was = s[k as Layer] ?? 0;
      if (Math.abs(want - was) > 0.004) {
        s.L[k as Layer].gain.setTargetAtTime(want, t, want > was ? 0.5 : 1.1);
        s[k as Layer] = want;
      }
    }
    s.open = (s.open ?? 0) + (heat - (s.open ?? 0)) * 0.06;
    s.padTone.frequency.setTargetAtTime(620 + 1500 * s.open, t, 0.2);
    s.bassTone.frequency.setTargetAtTime(330 + 900 * s.open, t, 0.15);

    if (i === 0) pad(s, c, t, BAR, 0.04);
    if (BASS[i]) bass(s, c.root + (i === 6 || i === 13 ? 12 : 0), t, BASS[i]);
    // Quiet layers are not worth their oscillators, but a layer still fading out keeps playing.
    const heard = (k: Layer) => {
      s.tail ??= {};
      if (LAYERS[k](heat) > 0.01) s.tail[k] = t;
      return t - (s.tail[k] ?? -99) < 4;
    };
    if (i % 4 === 0 && heard('kick')) kick(s, t, LAYERS.kick(heat));
    if ((i === 4 || i === 12) && heard('snare')) snare(s, t);
    if (heard('hats'))
      hat(s, t, i % 4 === 2 ? 0.17 : 0.07 + 0.03 * (i % 2), i % 4 === 2 ? 0.09 : 0.035);
    if (heard('arp')) pluck(s, c.pad[ARP[i]] + 12, t, i % 4 === 0 ? 0.17 : 0.12);
  }

  function pump() {
    if (!ctx || !session || paused) return;
    const now = ctx.currentTime;
    // After a throttled tab, pick up at the present instead of replaying what was missed.
    const due = Math.ceil((now - session.t0) / STEP);
    if (session.step < due - 1) session.step = Math.max(0, due);
    let t = session.t0 + session.step * STEP;
    while (t < now + LOOKAHEAD) {
      scheduleStep(session, session.step, Math.max(t, now));
      session.step++;
      t = session.t0 + session.step * STEP;
    }
  }

  // ---- shots ----
  function ladder(chord: Chord) {
    const pcs = new Set(chord.pad.map((m) => m % 12));
    const out: number[] = [];
    for (let m = 69; m <= 89; m++) if (pcs.has(m % 12)) out.push(m);
    return out;
  }

  function steal(now: number) {
    while (shots.length && shots[0].end <= now) shots.shift();
    while (shots.length >= MAX_SHOTS) {
      const v = shots.shift() as (typeof shots)[number];
      v.amp.gain.cancelScheduledValues(now);
      v.amp.gain.setTargetAtTime(0, now, 0.006);
    }
  }

  const api: GameAudio = {
    get muted() {
      return muted;
    },
    set muted(m) {
      api.setMuted(m);
    },
    /** Voices still on the graph. For tests. */
    get voices() {
      return live;
    },

    unlock() {
      if (!ctx) {
        try {
          ctx = context ?? new AudioContext({ latencyHint: 'interactive' });
        } catch {
          return;
        }
        build();
        if (!context) {
          setInterval(pump, 40);
          document.addEventListener('visibilitychange', () => {
            if (document.hidden) (ctx as AudioContext).suspend();
            else if (!paused) (ctx as AudioContext).resume();
          });
        }
      }
      if (!context && ctx.state !== 'running') (ctx as AudioContext).resume();
    },

    setMuted(m) {
      muted = !!m;
      if (!context) {
        try {
          localStorage.setItem(MUTE_KEY, muted ? '1' : '0');
        } catch {
          /* private mode */
        }
      }
      g?.mute.gain.setTargetAtTime(muted ? 0 : 1, (ctx as BaseAudioContext).currentTime, 0.015);
    },

    start() {
      if (!ctx) return;
      if (session) closeSession(session, 0.25);
      for (const n of ending) n.gain.setTargetAtTime(0, ctx.currentTime, 0.08);
      ending = [];
      heat = 0;
      lastHit = -9;
      walk = 4;
      dir = 1;
      api.resume();
      session = openSession('song', ctx.currentTime + 0.06);
      pump();
    },

    range() {
      if (!ctx || !session) return;
      const t = ctx.currentTime;
      if (t - lastHit < 0.24 || rhythm < 0.24) return;
      const amp = gain(0, (g as Graph).sfx);
      param(amp.gain, [
        [0, t],
        [0.035, t + 0.002, 'lin'],
        [0.0005, t + 0.035, 'exp'],
      ]);
      play([osc('sine', hz(98), amp)], [amp], t, t + 0.04);
    },

    hit({ heat: h = 0, pan = 0, endsWord = false, last = false } = {}) {
      if (!ctx) return;
      const t = ctx.currentTime;
      steal(t);
      const notes = ladder(chordAt(t));
      // A wandering line that turns round at the ends. Spaces drop it to the bottom of the chord.
      walk += WALK[Math.floor(Math.random() * WALK.length)] * dir;
      if (walk >= notes.length - 1) {
        walk = notes.length - 1;
        dir = -1;
      }
      if (walk <= 0) {
        walk = 0;
        dir = 1;
      }
      if (endsWord) {
        walk = 1;
        dir = 1;
      }
      const midi = endsWord || last ? notes[0] - 12 : notes[Math.min(walk, notes.length - 1)];
      const f = hz(midi);
      const heavy = last ? 1.5 : endsWord ? 1.2 : 1;
      const fast = clamp((t - lastHit) / 0.2, 0.72, 1); // a flurry of shots gets shorter and lighter
      lastHit = t;
      const len = (last ? 0.6 : endsWord ? 0.3 : 0.17) * fast;
      const level = 0.21 * heavy * fast * (0.94 + Math.random() * 0.12);

      const place = ctx.createStereoPanner();
      place.pan.value = clamp(pan, -1, 1) * 0.65;
      place.connect((g as Graph).sfx);
      const amp = gain(1, place);

      // the beam: a very fast fall onto the note, then the note
      const beam = gain(0, amp);
      const tone = filter('lowpass', 5000, 1.5, beam);
      param(tone.frequency, [
        [5200 + 1800 * h, t],
        [f * 2.2, t + len * 0.75, 'exp'],
      ]);
      param(beam.gain, [
        [0, t],
        [level, t + 0.002, 'lin'],
        [level * 0.55, t + 0.045, 'exp'],
        [0.0005, t + len, 'exp'],
      ]);
      const a = osc('triangle', f, tone),
        b = osc('sawtooth', f, tone, 5 + Math.random() * 6);
      for (const o of [a, b])
        param(o.frequency, [
          [f * (4.2 + Math.random() * 0.6), t],
          [f, t + 0.028, 'exp'],
        ]);
      const quiet = gain(0.3);
      b.disconnect();
      b.connect(quiet);
      quiet.connect(tone);

      // the hull giving way
      const thump = gain(0, amp);
      const low = 0.3 * heavy * fast;
      const tl = last ? 0.55 : endsWord ? 0.24 : 0.11;
      param(thump.gain, [
        [0, t],
        [low, t + 0.004, 'lin'],
        [0.0005, t + tl, 'exp'],
      ]);
      const c = osc('sine', 130, thump);
      param(c.frequency, [
        [endsWord || last ? 120 : 150, t],
        [endsWord || last ? 38 : 52, t + tl * 0.7, 'exp'],
      ]);
      const crackle = gain(0, amp);
      const cl = last ? 0.5 : endsWord ? 0.2 : 0.07;
      param(crackle.gain, [
        [0, t],
        [0.085 * heavy * fast, t + 0.004, 'lin'],
        [0.0005, t + cl, 'exp'],
      ]);
      const band = filter('bandpass', 1500 + Math.random() * 900, 0.8, crackle);
      play(
        [a, b, c, noise(band)],
        [place, amp, beam, tone, quiet, thump, crackle, band],
        t,
        t + Math.max(len, tl, cl) + 0.01,
      );
      shots.push({ amp, end: t + Math.max(len, tl, cl) });
      api.lastNote = midi;
    },

    dud({ pan = 0 } = {}) {
      if (!ctx) return;
      const t = ctx.currentTime;
      // Sags away from the key instead of landing on a note, with the top cut off.
      const place = ctx.createStereoPanner(); // from the gun that fired
      place.pan.value = pan;
      place.connect((g as Graph).sfx);
      const amp = gain(0, place);
      param(amp.gain, [
        [0, t],
        [0.15, t + 0.006, 'lin'],
        [0.1, t + 0.09, 'lin'],
        [0.0005, t + 0.3, 'exp'],
      ]);
      const tone = filter('lowpass', 620, 2, amp);
      param(tone.frequency, [
        [680, t],
        [150, t + 0.26, 'exp'],
      ]);
      const a = osc('square', 146, tone),
        b = osc('sawtooth', 155, tone);
      for (const [o, f] of [
        [a, 146],
        [b, 155],
      ] as const)
        param(o.frequency, [
          [f, t],
          [f * 0.42, t + 0.27, 'exp'],
        ]);
      const chop = gain(0.6, amp); // stutter: the cannon choking
      const lfo = osc('square', 31, chop.gain);
      const fizz = filter('bandpass', 480, 1.2, chop);
      play([a, b, lfo, noise(fizz)], [place, amp, tone, chop, fizz], t, t + 0.31);
      session?.bus.gain.setTargetAtTime(0.72, t, 0.03);
      session?.bus.gain.setTargetAtTime(1, t + 0.18, 0.25);
    },

    /** Power failing over `seconds`: a hum that sags with every dip of the flicker, then a dull clunk. */
    fail({ seconds = 1.2, deep = true } = {}) {
      if (!ctx) return;
      const t = ctx.currentTime,
        len = Math.max(0.3, seconds),
        f = deep ? 98 : 196;
      const amp = gain(0, (g as Graph).sfx),
        tone = filter('lowpass', 900, 3, amp);
      const a = osc('sawtooth', f, tone),
        b = osc('square', f * 1.005, tone);
      for (const [k, v] of FLICKER) {
        const at = t + 0.01 + k * len;
        param(amp.gain, [[0.012 + 0.055 * v * (1 - k * 0.5), at, 'lin']]);
        param(tone.frequency, [[180 + 700 * v, at, 'lin']]);
        for (const o of [a, b]) param(o.frequency, [[f * (0.5 + 0.5 * v), at, 'lin']]);
      }
      param(amp.gain, [[0, t + len + 0.08, 'lin']]);
      play([a, b], [amp, tone], t, t + len + 0.1);
      const thud = gain(0, (g as Graph).sfx),
        end = t + len;
      param(thud.gain, [
        [0, end],
        [deep ? 0.26 : 0.12, end + 0.004, 'lin'],
        [0.0005, end + 0.22, 'exp'],
      ]);
      const c = osc('sine', 90, thud);
      param(c.frequency, [
        [deep ? 96 : 180, end],
        [deep ? 38 : 70, end + 0.16, 'exp'],
      ]);
      play([c], [thud], end, end + 0.23);
    },

    /** The flight was skipped: no engines behind the results. */
    land() {
      engines?.gain.setTargetAtTime(0, (ctx as BaseAudioContext).currentTime, 0.06);
    },

    /** A firework, some way off: a soft thump with a breath of crackle behind it. */
    pop({ pan = 0, size = 1 } = {}) {
      if (!ctx) return;
      const t = ctx.currentTime + 0.05;
      const place = ctx.createStereoPanner();
      place.pan.value = clamp(pan, -1, 1) * 0.7;
      place.connect((g as Graph).sfx);
      const thump = gain(0, place),
        f = 74 + Math.random() * 26;
      param(thump.gain, [
        [0, t],
        [0.17 * size, t + 0.005, 'lin'],
        [0.0005, t + 0.34, 'exp'],
      ]);
      const o = osc('sine', f, thump);
      param(o.frequency, [
        [f * 1.5, t],
        [f * 0.5, t + 0.26, 'exp'],
      ]);
      const air = gain(0, place),
        band = filter('bandpass', 1300 + Math.random() * 900, 0.6, air);
      param(air.gain, [
        [0, t],
        [0.05 * size, t + 0.006, 'lin'],
        [0.012, t + 0.12, 'exp'],
        [0.022 * size, t + 0.42, 'lin'],
        [0.0005, t + 0.95, 'exp'],
      ]);
      play([o, noise(band)], [place, thump, air, band], t, t + 0.97);
    },

    finale() {
      if (!ctx) return;
      const t = ctx.currentTime;
      if (session) closeSession(session, 0.7);
      const boom = t + 0.62;
      session = openSession('bed', boom + 3.4);

      // the engines open up as the nose lifts, and fall away with the air
      engines = gain(1, (g as Graph).sfx); // its own gain, with nothing scheduled on it, so it can be cut at any moment
      const push = gain(0, engines),
        roar = filter('lowpass', 90, 0.8, push),
        deep = gain(0.5, push);
      param(push.gain, [
        [0, t + 0.25],
        [0.2, t + 1.5, 'lin'],
        [0.17, t + 3, 'lin'],
        [0, t + 5.6, 'lin'],
      ]);
      param(roar.frequency, [
        [90, t + 0.25],
        [760, t + 1.9, 'exp'],
        [420, t + 3.2, 'exp'],
        [70, t + 5.6, 'exp'],
      ]);
      const rumble = osc('sine', 38, deep);
      param(rumble.frequency, [
        [34, t + 0.25],
        [58, t + 1.9, 'exp'],
        [30, t + 5.6, 'exp'],
      ]);
      play([noise(roar), rumble], [push, roar, deep, engines], t, t + 5.7);

      const rise = gain(0, (g as Graph).music);
      param(rise.gain, [
        [0, t],
        [0.2, boom - 0.03, 'lin'],
        [0, boom + 0.02, 'lin'],
      ]);
      const sweep = filter('bandpass', 400, 1.4, rise);
      param(sweep.frequency, [
        [350, t],
        [5200, boom, 'exp'],
      ]);
      const up = gain(0.14, rise);
      const o = osc('sawtooth', hz(50), up);
      param(o.frequency, [
        [hz(50), t],
        [hz(74), boom, 'exp'],
      ]);
      play([noise(sweep), o], [rise, sweep, up], t, boom + 0.03);

      const home = gain(1, (g as Graph).music),
        homeWet = gain(1, (g as Graph).hall); // start() fades these if you replay early
      ending = [home, homeWet, engines];
      // Home, in D major: the only F sharp in the score.
      const amp = gain(0, home);
      const wet = gain(0.5 * musicLevel, homeWet);
      const tone = filter('lowpass', 3800, 0.5, amp);
      amp.connect(wet);
      param(tone.frequency, [
        [4200, boom],
        [800, boom + 4.2, 'exp'],
      ]);
      param(amp.gain, [
        [0, boom],
        [0.07, boom + 0.015, 'lin'],
        [0.045, boom + 1.4, 'lin'],
        [0, boom + 4.6, 'lin'],
      ]);
      const src = [38, 45, 50, 57, 62, 66, 69, 76].flatMap((m) => [
        osc('sawtooth', hz(m), tone, -8),
        osc('sawtooth', hz(m), tone, 8),
      ]);
      play(src, [amp, wet, tone, home, homeWet], boom, boom + 4.65);
      const hit = gain(0, home);
      param(hit.gain, [
        [0, boom],
        [0.6, boom + 0.004, 'lin'],
        [0.0005, boom + 1.3, 'exp'],
      ]);
      const sub = osc('sine', 110, hit);
      param(sub.frequency, [
        [120, boom],
        [36.7, boom + 0.18, 'exp'],
      ]);
      play([sub], [hit], boom, boom + 1.32);
    },

    pause() {
      if (!ctx || paused) return;
      paused = true;
      const t = ctx.currentTime;
      (g as Graph).fade.gain.cancelScheduledValues(t);
      (g as Graph).fade.gain.setTargetAtTime(0, t, 0.025);
      if (!context) suspendTimer = setTimeout(() => paused && (ctx as AudioContext).suspend(), 160);
    },

    resume() {
      if (!ctx) return;
      clearTimeout(suspendTimer);
      if (!context && ctx.state !== 'running') (ctx as AudioContext).resume();
      if (!paused) return;
      paused = false;
      const t = ctx.currentTime;
      (g as Graph).fade.gain.cancelScheduledValues(t);
      (g as Graph).fade.gain.setTargetAtTime(1, t, 0.04);
      pump();
    },

    update({ heat: h = 0, rhythm: r = 0.42 } = {}) {
      heat = h;
      rhythm = r;
      pump();
    },
  };
  return api;
}
