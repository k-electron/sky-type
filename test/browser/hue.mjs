// Does each ship look like its key's colour? Hides everything but one ship, reads the drawn
// pixels, and compares their median hue with the finger colour: node test/browser/hue.mjs
import { chromium } from 'playwright';
const browser = await chromium.launch({ channel: 'chrome', args: ['--mute-audio'] });
const p = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
await p.goto(process.env.URL ?? 'http://127.0.0.1:5173');
await p.waitForFunction(() => window.__sky);
await p.keyboard.press('Space');
await p.waitForFunction(() => JSON.parse(window.render_game_to_text()).inRange, null, {
  timeout: 15000,
});
const rows = await p.evaluate(async () => {
  const { renderer, scene, run, seq, convoy, stepFrame, layout } = window.__sky;
  renderer.setAnimationLoop(null);
  const canvas = document.querySelector('#world');
  const copy = Object.assign(document.createElement('canvas'), {
    width: canvas.width,
    height: canvas.height,
  });
  const g = copy.getContext('2d', { willReadFrequently: true });
  const hsv = (r, gr, b) => {
    const M = Math.max(r, gr, b),
      d = M - Math.min(r, gr, b);
    const h = !d ? 0 : M === r ? ((gr - b) / d) % 6 : M === gr ? (b - r) / d + 2 : (r - gr) / d + 4;
    return [(h * 60 + 360) % 360, M ? d / M : 0, M / 255];
  };
  const mid = (a) => a.sort((x, y) => x - y)[a.length >> 1];
  for (const o of scene.children) if (o.name !== 'fleet') o.visible = false;
  const fleet = scene.children.find((o) => o.name === 'fleet');
  const out = {};
  const k = canvas.width / layout.width;
  while (run.head < 60) {
    stepFrame(1 / 60);
    if (!run.inRange) continue;
    for (let i = 0; i < 12; i++) stepFrame(1 / 60);
    for (const s of convoy().slice(0, 5)) {
      const hex = '#' + s.color.toString(16).padStart(6, '0'),
        at = Math.round(s.ahead);
      const id = `${hex} ${at}${s.code === 'Space' ? ' carrier' : ''}`;
      if (out[id]) continue;
      const f = 12 / s.depth,
        w = (s.w / ((2 * 12 * Math.tan(Math.PI / 6)) / layout.height)) * f,
        h = (w * s.h) / s.w;
      const r = layout.rects[s.code],
        cx = layout.vanish.x + (r.cx - layout.vanish.x) * f,
        cy = layout.vanish.y + (r.cy - layout.vanish.y) * f;
      const keep = fleet.children.map((c) => c.visible);
      fleet.children.forEach((c) => {
        c.visible =
          c.visible && c.renderOrder === 12 && Math.abs(c.matrix.elements[14] + s.depth) < 1e-3;
      });
      // draw this instant again with only that ship
      window.__sky.redraw(); // no update
      g.drawImage(canvas, 0, 0);
      fleet.children.forEach((c, i) => {
        c.visible = keep[i];
      });
      const px = g.getImageData(
        Math.floor((cx - w / 2) * k),
        Math.floor((cy - h / 2) * k),
        Math.max(1, Math.ceil(w * k)),
        Math.max(1, Math.ceil(h * k)),
      ).data;
      const hs = [],
        ss = [],
        vs = [];
      for (let i = 0; i < px.length; i += 4) {
        const [a, b, c] = hsv(px[i], px[i + 1], px[i + 2]);
        if (c > 0.15) {
          hs.push(a);
          ss.push(b);
          vs.push(c);
        }
      }
      const want = hsv(s.color >> 16, (s.color >> 8) & 255, s.color & 255)[0];
      if (!hs.length) {
        out[id] = 'nothing drawn';
        continue;
      }
      const d = hs.map((x) => ((x - want + 540) % 360) - 180);
      out[id] = {
        off: +mid(d).toFixed(1),
        sat: +mid(ss).toFixed(2),
        val: +mid(vs).toFixed(2),
        n: hs.length,
      };
    }
    run.press(run.expected.code);
  }
  // once the level has drained the colours, no ship may give its finger away
  let guard = 0;
  while (run.head < 190 && guard++ < 9000) {
    stepFrame(1 / 60);
    if (run.inRange) run.press(run.expected.code);
  }
  for (let i = 0; i < 90; i++) stepFrame(1 / 60);
  window.__sky.redraw();
  g.drawImage(canvas, 0, 0);
  const px = g.getImageData(0, 0, copy.width, copy.height).data,
    ss = [];
  for (let i = 0; i < px.length; i += 4) {
    const [, s, v] = hsv(px[i], px[i + 1], px[i + 2]);
    if (v > 0.2) ss.push(s);
  }
  out['drained'] = { grey: ss.sort((a, b) => a - b)[Math.floor(ss.length * 0.99)], n: ss.length };
  return out;
});
let bad = 0;
for (const [id, r] of Object.entries(rows).sort()) {
  const ok = id === 'drained' ? r.n > 200 && r.grey < 0.3 : Math.abs(r.off) <= 12 && r.sat >= 0.45;
  if (!ok) bad++;
  console.log(ok ? 'ok  ' : 'FAIL', id, JSON.stringify(r));
}
await browser.close();
process.exitCode = bad ? 1 : 0;
