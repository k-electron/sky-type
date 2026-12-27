// Renders the real audio module offline in Chrome and measures it. node test/browser/audio-render.mjs
import { chromium } from 'playwright';

const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage();
await page.goto(`${process.env.URL ?? 'http://127.0.0.1:5173'}/src/run.js`); // any same-origin page: the game itself need not run
let failed = 0;
const ok = (name, pass, detail) => {
  if (!pass) failed++;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}  ${detail}`);
};

const render = (opts) =>
  page.evaluate(async (o) => {
    const { createAudio } = await import('/src/audio.js');
    const sr = 44100,
      q = 128 / sr,
      dt = 18 * q; // about 52 ms, like a slow frame
    const ctx = new OfflineAudioContext(2, Math.ceil(o.secs * sr), sr);
    const a = createAudio({ context: ctx, music: o.music ?? 1, sfx: o.sfx ?? 1 });
    a.hit({});
    a.dud();
    a.fail();
    a.pop();
    a.finale();
    a.range();
    a.update({});
    a.pause();
    a.resume(); // before unlock: no-ops
    let i = 0,
      maxVoices = 0,
      next = o.first ?? 0.1;
    const notes = [],
      voices = [],
      pops = [
        0.75, 1, 1.3, 1.65, 1.95, 2.25, 2.6, 2.95, 3.25, 3.5, 3.75, 4.05, 4.3, 4.55, 4.85, 5.15,
        5.4,
      ];
    const heat = (t) => (o.dropAt && t > o.dropAt ? 0 : (o.heat ?? 0));
    const onFrame = (t) => {
      if (i === 0) {
        a.unlock();
        a.start();
      }
      a.update({ heat: heat(t), rhythm: o.every ?? 0.4 });
      if (o.every && t >= next && t < o.secs - (o.tail ?? 0)) {
        if (o.dud) a.dud();
        else {
          a.hit({
            heat: heat(t),
            streak: 9,
            pan: Math.sin(t * 3),
            endsWord: !!o.spaces && notes.length % 6 === 5,
          });
          notes.push([t, a.lastNote]);
        }
        next += o.every;
      }
      if (o.finaleAt && t >= o.finaleAt && !a.done) {
        a.done = 1;
        a.hit({ last: true, endsWord: false });
        a.finale();
      }
      if (o.skipAt && t >= o.skipAt && !a.cut) {
        a.cut = 1;
        a.land?.();
      }
      if (o.finaleAt && !o.quiet)
        while (pops.length && t >= o.finaleAt + pops[0]) {
          pops.shift();
          a.pop({ pan: Math.sin(t * 7), size: 1 });
        }
      if (o.failAt && t >= o.failAt && !a.failed) {
        a.failed = 1;
        a.fail({ seconds: 1.5 });
      }
      if (o.restartAt && t >= o.restartAt && !a.re) {
        a.re = 1;
        a.start();
      }
      maxVoices = Math.max(maxVoices, a.voices);
      voices.push(a.voices);
      i++;
    };
    for (let t = 0; t < o.secs - dt; t += dt)
      ctx.suspend(t).then(() => {
        onFrame(ctx.currentTime);
        ctx.resume();
      });
    const buf = await ctx.startRendering();
    await new Promise((r) => setTimeout(r, 50));
    const L = buf.getChannelData(0),
      R = buf.getChannelData(1);
    let peak = 0,
      over = 0,
      jump = 0;
    const sec = [];
    for (let s = 0; s < o.secs; s += 0.5) {
      let e = 0,
        n = 0;
      for (let k = Math.floor(s * sr); k < Math.min(L.length, (s + 0.5) * sr); k++) {
        const m = Math.max(Math.abs(L[k]), Math.abs(R[k]));
        if (m > peak) peak = m;
        if (m >= 0.999) over++;
        if (k) jump = Math.max(jump, Math.abs(L[k] - L[k - 1]));
        e += (L[k] ** 2 + R[k] ** 2) / 2;
        n++;
      }
      sec.push(10 * Math.log10(e / n + 1e-12));
    }
    // strongest semitone while each shot rings, after the fall has landed
    const heard = !o.pitch
      ? []
      : notes.map(([t, want]) => {
          let best = -1,
            bm = 0;
          const from = Math.floor((t + 0.045) * sr),
            n = 2600;
          for (let m = 55; m <= 96; m++) {
            const w = (2 * Math.PI * 440 * 2 ** ((m - 69) / 12)) / sr;
            let re = 0,
              im = 0;
            for (let k = 0; k < n; k++) {
              const h = 0.5 - 0.5 * Math.cos((2 * Math.PI * k) / n),
                x = (L[from + k] + R[from + k]) * h;
              re += x * Math.cos(w * k);
              im += x * Math.sin(w * k);
            }
            const p = re * re + im * im;
            if (p > best) {
              best = p;
              bm = m;
            }
          }
          return [want, bm];
        });
    let e = 0;
    for (let k = 0; k < L.length; k++) e += (L[k] ** 2 + R[k] ** 2) / 2;
    const band = [0, 0, 0];
    let a1 = 0,
      a2 = 0; // below 150 Hz, middle, above 1.5 kHz
    for (let k = 0; k < L.length; k++) {
      a1 += (L[k] - a1) * 0.0211;
      a2 += (L[k] - a2) * 0.192;
      band[0] += a1 * a1;
      band[1] += (a2 - a1) ** 2;
      band[2] += (L[k] - a2) ** 2;
    }
    return {
      band: band.map((x) => +(10 * Math.log10(x / L.length + 1e-12)).toFixed(1)),
      peak: 20 * Math.log10(peak + 1e-9),
      over,
      jump,
      rms: 10 * Math.log10(e / L.length + 1e-12),
      sec: sec.map((x) => +x.toFixed(1)),
      maxVoices,
      voices,
      heard,
      notes: notes.length,
      bad: L.some(Number.isNaN),
    };
  }, opts);

const f = (x) => x.toFixed(1);
const [cold, hot, shots, slow, dud, flood, floodSfx, drop, end, again, fail, rush, replay, skip] =
  await Promise.all([
    render({ secs: 10, heat: 0, sfx: 0 }),
    render({ secs: 14, heat: 1, sfx: 0 }),
    render({ secs: 6, every: 0.3, music: 0, heat: 0.5 }),
    render({ secs: 20, every: 0.35, music: 0, pitch: true }),
    render({ secs: 4, every: 0.5, dud: true, music: 0 }),
    render({ secs: 22, every: 0.1, heat: 1, spaces: true, tail: 2 }),
    render({ secs: 22, every: 0.1, heat: 1, spaces: true, tail: 2, music: 0, sfx: 1 }),
    render({ secs: 16, heat: 1, dropAt: 8, sfx: 0 }),
    render({ secs: 16, heat: 1, finaleAt: 5 }),
    render({ secs: 8, heat: 1, finaleAt: 3, restartAt: 5 }),
    render({ secs: 4, failAt: 0.5, music: 0 }),
    render({ secs: 6, every: 0.052, heat: 1, spaces: true, tail: 1 }),
    render({ secs: 7, finaleAt: 1, restartAt: 2.5, quiet: true, music: 0 }),
    render({ secs: 7, finaleAt: 1, skipAt: 3, quiet: true, music: 0 }),
  ]);
ok(
  'music, cold',
  cold.rms > -30 && cold.rms < -20,
  `rms ${f(cold.rms)} peak ${f(cold.peak)} low/mid/high ${cold.band}`,
);
ok(
  'music, hot',
  hot.rms > cold.rms + 1 && hot.rms < -16,
  `rms ${f(hot.rms)} peak ${f(hot.peak)} low/mid/high ${hot.band}`,
);
ok(
  'shots',
  shots.peak < -4,
  `rms ${f(shots.rms)} peak ${f(shots.peak)} low/mid/high ${shots.band}`,
);
ok(
  'dud is no louder than a shot',
  dud.peak <= shots.peak && dud.rms < shots.rms + 4,
  `rms ${f(dud.rms)} peak ${f(dud.peak)}`,
);
const scale = new Set([2, 4, 5, 7, 9, 10, 0]);
const right = slow.heard.filter(([w, h]) => w === h).length;
ok(
  'shots land on their note, in D minor',
  slow.heard.every(([w, h]) => scale.has(w % 12) && scale.has(h % 12)),
  `${right}/${slow.heard.length} exact, ${new Set(slow.heard.map((x) => x[0])).size} pitches`,
);
ok(
  '10 shots a second over full music',
  flood.over === 0 && flood.peak < -0.5,
  `${flood.notes} shots, peak ${f(flood.peak)} rms ${f(flood.rms)}, clipped ${flood.over}`,
);
ok(
  'voices are capped and released',
  flood.maxVoices < 90,
  `max ${flood.maxVoices}; sfx-only end ${floodSfx.voices.at(-1)}`,
);
const mid = flood.voices.slice(150, 200),
  late = flood.voices.slice(300, 350),
  avg = (a) => a.reduce((x, y) => x + y) / a.length;
ok(
  'voice count is flat over time',
  avg(late) < avg(mid) * 1.25,
  `${f(avg(mid))} then ${f(avg(late))}`,
);
const steps = drop.sec.slice(16, 28).map((x, k) => Math.abs(x - drop.sec[15 + k]));
ok(
  'heat drop fades, never cuts',
  Math.max(...steps) < 5,
  `per half second ${drop.sec.slice(14, 28).join(' ')}`,
);
ok(
  'finale',
  end.over === 0 && end.peak < -0.5,
  `peak ${f(end.peak)}, level ${end.sec.slice(8).join(' ')}`,
);
ok(
  'restart after finale',
  again.over === 0 && !again.bad,
  `peak ${f(again.peak)}, level ${again.sec.slice(8).join(' ')}`,
);
ok(
  'a burst of 19 shots a second',
  rush.over === 0 && rush.peak < -0.5 && rush.maxVoices < 90,
  `${rush.notes} shots, peak ${f(rush.peak)}, ${rush.maxVoices} voices`,
);
for (const [name, r, from] of [
  ['a quick replay', replay, 7],
  ['skipping the flight', skip, 8],
])
  ok(
    `${name} cuts the engines`,
    r.sec.slice(from).every((x) => x < -60) && Math.max(...r.sec) > -40,
    r.sec.join(' '),
  );
ok(
  'power failing: under a shot, then silent',
  fail.peak < shots.peak && fail.peak > -30 && fail.sec.at(-1) < -60 && !fail.bad,
  `peak ${f(fail.peak)}, level ${fail.sec.join(' ')}`,
);
await browser.close();
process.exitCode = failed ? 1 : 0;
