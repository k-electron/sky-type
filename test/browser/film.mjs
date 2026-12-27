// Frame-exact strip of one key press: node test/browser/film.mjs OUTDIR '{"to":12,"key":"KeyI","at":[1,4,8,14,22]}'
// Plays live up to ship `to`, stops the clock, presses `key`, then steps the game by hand at 60 fps.

import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';

const [, , out, json] = process.argv;
const { to, key, at, size = [1440, 900], name = key } = JSON.parse(json);
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', args: ['--mute-audio'] });
const p = await (
  await browser.newContext({ viewport: { width: size[0], height: size[1] } })
).newPage();
p.on('pageerror', (e) => console.log('PAGE ERROR', e.message));
await p.goto(process.env.URL ?? 'http://127.0.0.1:5173');
await p.waitForFunction(() => window.__sky);
await p.keyboard.press('Space');
await p.waitForFunction(() => window.__sky.run.inRange);
const codes = await p.evaluate(() => window.__sky.seq.map((s) => s.code));
for (let i = 0; i < to; i++) {
  await p.keyboard.press(codes[i]);
  await p.waitForTimeout(45);
}
await p.waitForFunction((n) => window.__sky.run.head === n && window.__sky.run.inRange, to);
await p.waitForTimeout(500);
await p.evaluate(() => window.__sky.renderer.setAnimationLoop(null));
await p.keyboard.press(key);
let f = 0;
for (const n of at) {
  await p.evaluate((k) => {
    for (; k > 0; k--) window.__sky.stepFrame(1 / 60);
  }, n - f);
  f = n;
  await p.screenshot({ path: `${out}/${name}-${String(n).padStart(3, '0')}.png` });
}
await browser.close();
