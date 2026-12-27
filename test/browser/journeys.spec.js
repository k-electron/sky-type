// Five journeys through the game, by real key presses. They wait on the state the test hook
// reports and read it, never write it. Keys can be typed as fast as they will go: the game keeps
// whatever is typed ahead of its ships.
import { expect, test } from './fixtures.js';

const state = (page) => page.evaluate(() => JSON.parse(window.render_game_to_text()));
const until = (page, want) =>
  expect.poll(() => state(page), { intervals: [20, 50, 100] }).toMatchObject(want);

async function open(page) {
  await page.goto('/');
  await page.waitForFunction(() => window.__sky); // the game is listening
  return page.evaluate(() => window.__sky.seq.map((s) => s.char).join(''));
}

/** Opens the game, launches, and waits for the first ship to reach its key. */
async function launch(page) {
  const text = await open(page);
  await page.keyboard.press('Space');
  await until(page, { index: 0, inRange: true });
  return text;
}

/** How far the ship in range is from filling its key: its worst side, in key widths. */
const offKey = (page) =>
  page.evaluate(() => {
    const { run, seq, layout, camera, fleet } = window.__sky;
    const points = fleet.vertices(run.head).map((v) => v.project(camera));
    const xs = points.map((p) => ((p.x + 1) / 2) * layout.width);
    const ys = points.map((p) => ((1 - p.y) / 2) * layout.height);
    const key = layout.rects[seq[run.head].code];
    return (
      Math.max(
        Math.abs(Math.min(...xs) - key.left),
        Math.abs(Math.max(...xs) - key.left - key.w),
        Math.abs(Math.min(...ys) - key.top),
        Math.abs(Math.max(...ys) - key.top - key.h),
      ) / layout.u
    );
  });
// A tenth of a key leaves room to restyle a hull, and none to park it beside its key.
const ON_KEY = 0.1;

/** The help on screen: what the level says of it, and what is really drawn. */
const help = (page) =>
  page.evaluate(() => {
    const { assists, convoy, stepFrame } = window.__sky;
    stepFrame(0); // the canvas keeps its picture only until the browser has shown it
    const hud = document.querySelector('#hud'); // the keyboard and the hands
    const copy = Object.assign(document.createElement('canvas'), {
      width: hud.width,
      height: hud.height,
    });
    const g = copy.getContext('2d');
    g.drawImage(hud, 0, 0);
    const ships = convoy();
    const cursor = getComputedStyle(document.querySelector('#line')).getPropertyValue('--now');
    return {
      levels: [assists.keyboard, assists.hands, assists.colour],
      keyboardDrawn: g.getImageData(0, 0, copy.width, copy.height).data.some((v) => v > 0),
      shipsInFingerColour: ships.filter((s) => s.shown === s.color).length / ships.length,
      cursorInFingerColour: parseInt(cursor.trim().slice(1), 16) === ships[0]?.color,
    };
  });
const ALL_THERE = {
  levels: [1, 1, 1],
  keyboardDrawn: true,
  shipsInFingerColour: 1,
  cursorInFingerColour: true,
};

test('type a whole level fast, reach the results and fly again', async ({ page }) => {
  const text = await launch(page);
  await page.keyboard.type(text);
  await until(page, { results: true, index: text.length, duds: 0, streak: text.length });
  await expect(page.locator('#results')).toHaveCSS('opacity', '1');
  await expect(page.locator('#r-acc')).toHaveText('100%');
  await expect(page.locator('#r-streak')).toHaveText(String(text.length));

  await until(page, { canFlyAgain: true });
  await page.keyboard.press('Enter');
  await until(page, { results: false, index: 0, streak: 0, inRange: true });
  await expect(page.locator('#results')).toHaveCSS('opacity', '0');
  await page.keyboard.type(text[0]);
  await until(page, { index: 1, duds: 0 });
});

test('make a mistake, pause, resume and restart', async ({ page }) => {
  const text = await launch(page);
  await page.keyboard.type(text.slice(0, 3));
  await until(page, { index: 3, inRange: true });
  await page.keyboard.type(text[3] === 'q' ? 'p' : 'q');
  await until(page, { index: 3, inRange: true, duds: 1, streak: 0 });

  await page.keyboard.press('Escape');
  await until(page, { paused: true });
  await expect(page.locator('#pause')).toHaveCSS('opacity', '1');
  const held = await state(page);
  await page.keyboard.type(text[3]);
  expect(await state(page)).toEqual(held); // a key typed while paused does nothing

  await page.keyboard.press('Enter');
  await until(page, { paused: false });
  await page.keyboard.type(text[3]);
  await until(page, { index: 4, duds: 1, streak: 1 });

  await page.keyboard.press('Escape');
  await page.locator('[data-do=restart]').focus();
  await page.keyboard.press('Enter');
  await until(page, { paused: false, index: 0, duds: 0, streak: 0, inRange: true });
  await page.keyboard.type(text[0]);
  await until(page, { index: 1, duds: 0 });
});

test('type from the instant of launch without losing a key', async ({ page }) => {
  const text = await open(page);
  await page.keyboard.press('Space');
  await page.keyboard.type(text.slice(0, 40)); // long before the first ship has arrived
  await until(page, { index: 40, duds: 0 });

  // Launched from the button, with space still down when the first letter lands.
  await open(page);
  await page.locator('[data-do=start]').focus();
  await page.keyboard.down('Space');
  await page.keyboard.type(text[0]);
  await page.keyboard.up('Space');
  await page.keyboard.type(text.slice(1, 10));
  await until(page, { index: 10, duds: 0 });
});

test('ships line up with their keys, including after a window resize', async ({ page }) => {
  const text = await launch(page);
  // The first ship for each character: every key the level asks for.
  const ships = [...new Set(text)].map((char) => text.indexOf(char));
  let typed = 0;
  async function expectOnKey(i) {
    await page.keyboard.type(text.slice(typed, i));
    typed = i;
    await until(page, { index: i, inRange: true });
    expect(await offKey(page), `ship ${i}, "${text[i]}"`).toBeLessThan(ON_KEY);
  }
  const half = ships.length >> 1;
  for (const i of ships.slice(0, half)) await expectOnKey(i);

  await page.setViewportSize({ width: 1100, height: 760 });
  await page.waitForFunction(() => window.__sky.layout.width === 1100);
  // The ship already waiting moves with its key, from the next frame drawn.
  await expect.poll(() => offKey(page)).toBeLessThan(ON_KEY);
  for (const i of ships.slice(half)) await expectOnKey(i);
});

test('the keyboard, hands and colours go during the level, then come back', async ({ page }) => {
  const text = await launch(page);
  await expect.poll(() => help(page)).toEqual(ALL_THERE);

  await page.keyboard.type(text.slice(0, -1)); // the last ship holds the level open
  await until(page, { index: text.length - 1, inRange: true });
  await expect
    .poll(() => help(page))
    .toEqual({
      levels: [0, 0, 0],
      keyboardDrawn: false,
      shipsInFingerColour: 0,
      cursorInFingerColour: false,
    });

  await page.keyboard.type(text.slice(-1));
  await until(page, { results: true });
  await expect.poll(() => help(page)).toMatchObject({ levels: [1, 1, 1], keyboardDrawn: true });

  await until(page, { canFlyAgain: true });
  await page.keyboard.press('Enter');
  await until(page, { index: 0, inRange: true });
  await expect.poll(() => help(page)).toEqual(ALL_THERE);
});
