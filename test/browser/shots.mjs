// Play to a point and photograph it: node test/browser/shots.mjs OUTDIR '{"size":[1280,720],"dpr":1,"steps":[...]}'
// steps: {"to":12} type up to ship 12 and wait for it, {"key":"KeyP"}, {"wait":80}, {"shot":"name"},
//        {"burst":[100,140]} rollover typing at `ms` per key. Skips the title unless "title":true.

import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';

const [, , out, json] = process.argv;
const { size = [1280, 720], dpr = 1, ms = 90, title = false, steps } = JSON.parse(json);
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', args: ['--mute-audio'] });
const p = await (
  await browser.newContext({
    viewport: { width: size[0], height: size[1] },
    deviceScaleFactor: dpr,
  })
).newPage();
p.on('pageerror', (e) => console.log('PAGE ERROR', e.message));
p.on('console', (m) => {
  if (['error', 'warning'].includes(m.type())) console.log(m.type(), m.text());
});
await p.goto(process.env.URL ?? 'http://127.0.0.1:5173');
await p.waitForFunction(() => window.__sky);
if (!title) await p.keyboard.press('Space');
const codes = await p.evaluate(() => window.__sky.seq.map((s) => s.code));
const at = (i) =>
  p.waitForFunction(
    (n) => {
      const s = JSON.parse(window.render_game_to_text());
      return s.index >= n && (s.inRange || s.phase === 'done');
    },
    i,
    { timeout: 20000 },
  );
let i = 0;
const type = async (n, every) => {
  if (i === 0) await at(0);
  for (; i < n; i++) {
    await p.keyboard.press(codes[i]);
    await p.waitForTimeout(every);
  }
};
for (const s of steps) {
  if ('to' in s) {
    await type(s.to, 45);
    await at(s.to);
    await p.waitForTimeout(120);
  }
  if (s.burst) {
    await type(s.burst[0], 45);
    await type(s.burst[1], ms);
  }
  if (s.key) await p.keyboard.press(s.key);
  if (s.wait) await p.waitForTimeout(s.wait);
  if (s.shot) await p.screenshot({ path: `${out}/${s.shot}.png` });
}
await browser.close();
