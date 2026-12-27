// Cost of one frame, measured directly: headless Chrome paces rAF slowly, so counting frames says nothing.
// Renders the live mid-level scene repeatedly and forces the GPU to finish each time. Run it on its own.
import { chromium } from 'playwright';

const browser = await chromium.launch({ channel: 'chrome', args: ['--mute-audio'] });
for (const [w, h, dpr] of [
  [1440, 900, 2],
  [1920, 1080, 1],
]) {
  const p = await (
    await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dpr })
  ).newPage();
  await p.goto(process.env.URL ?? 'http://127.0.0.1:5173');
  await p.waitForFunction(() => window.__sky);
  await p.keyboard.press('Space');
  await p.waitForFunction(() => window.__sky.run.inRange);
  const codes = await p.evaluate(() => window.__sky.seq.map((s) => s.code));
  for (let i = 0; i < 60; i++) {
    await p.keyboard.press(codes[i]);
    await p.waitForTimeout(40);
  }
  const r = await p.evaluate(() => {
    const { renderer, stepFrame, scale } = window.__sky;
    const gl = renderer.getContext(),
      px = new Uint8Array(4),
      cpu = [],
      all = [];
    renderer.info.autoReset = false;
    for (let i = 0; i < 90; i++) {
      renderer.info.reset();
      const a = performance.now();
      stepFrame(1 / 60);
      const b = performance.now();
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      cpu.push(b - a);
      all.push(performance.now() - a);
    }
    const calls = renderer.info.render.calls,
      tris = renderer.info.render.triangles;
    renderer.info.autoReset = true;
    const q = (v, k) =>
      +v
        .slice(15)
        .sort((x, y) => x - y)
        [Math.floor((v.length - 16) * k)].toFixed(1);
    return {
      scale,
      calls,
      tris,
      cpuMedian: q(cpu, 0.5),
      frameMedian: q(all, 0.5),
      frameP95: q(all, 0.95),
    };
  });
  console.log(`${w}x${h}@${dpr}`, JSON.stringify(r));
  await p.close();
}
await browser.close();
