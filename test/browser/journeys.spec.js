// Five journeys through the game, by real key presses. They wait on the state the game reports
// through `render_game_to_text` and only ever read it. Keys can be typed as fast as they will go:
// the game keeps whatever is typed ahead of its ships.
import { expect, test } from './fixtures.js';

const state = (page) => page.evaluate(() => JSON.parse(window.render_game_to_text()));
const until = (page, want) =>
  expect.poll(() => state(page), { intervals: [20, 50, 100] }).toMatchObject(want);

/** Opens the game and returns the text of its level. */
async function open(page) {
  await page.goto('/');
  await page.waitForFunction(() => window.render_game_to_text); // the game is listening
  return (await state(page)).text;
}

/** Opens the game, launches, and waits for the first ship to reach its key. */
async function launch(page) {
  const text = await open(page);
  await page.keyboard.press('Space');
  await until(page, { index: 0, inRange: true });
  return text;
}

/** Lets the game draw a few more frames. */
const frames = (page) =>
  page.evaluate(
    () =>
      new Promise((done) => {
        let left = 5;
        const next = () => (left-- ? requestAnimationFrame(next) : done());
        next();
      }),
  );

/** Presses Tab until the button that does `action` has the focus. */
async function tabTo(page, action) {
  const button = page.locator(`[data-do=${action}]`);
  for (let presses = 0; presses < 8; presses++) {
    await page.keyboard.press('Tab');
    if (await button.evaluate((b) => b === document.activeElement)) return;
  }
  throw new Error(`Tab never reached the ${action} button`);
}

/** How far the ship in range is from filling its key, on its worst side, in CSS px. */
async function offKey(page) {
  const { docked } = await state(page);
  if (!docked) return Infinity;
  return Math.max(...docked.ship.map((side, i) => Math.abs(side - docked.key[i])));
}
const ON_KEY = 2; // px. A docked ship is exactly the size of its key.

/** What the canvas of the keyboard and hands shows, set against where the keys are. */
async function hud(page) {
  const { layout } = await state(page);
  // The box around everything drawn there, in CSS px as the player sees it. Null when blank.
  const box = await page.evaluate(
    () =>
      new Promise((done) => {
        // The canvas can be read only in the frame that drew it. The game asked for this frame
        // first, so it has drawn by the time this runs.
        requestAnimationFrame(() => {
          const canvas = document.querySelector('#hud');
          const { width, height } = canvas;
          const g = Object.assign(document.createElement('canvas'), { width, height }).getContext(
            '2d',
          );
          g.drawImage(canvas, 0, 0);
          const { data } = g.getImageData(0, 0, width, height);
          let [left, top, right, bottom] = [width, height, -1, -1];
          for (let p = 0; p < width * height; p++) {
            if (!data[p * 4 + 3]) continue;
            const x = p % width;
            const y = Math.floor(p / width);
            left = Math.min(left, x);
            right = Math.max(right, x);
            top = Math.min(top, y);
            bottom = Math.max(bottom, y);
          }
          const sx = canvas.clientWidth / width;
          const sy = canvas.clientHeight / height;
          done(right < 0 ? null : [left * sx, top * sy, (right + 1) * sx, (bottom + 1) * sy]);
        });
      }),
  );
  const { board, u } = layout;
  // Glows spill a little past the caps, so these allow a good part of a key.
  const near = (a, b) => Math.abs(a - b) < 0.4 * u;
  return {
    blank: !box,
    keysInPlace:
      !!box &&
      near(box[0], board.left) &&
      near(box[1], board.top) &&
      near(box[2], board.left + board.w),
    // Only hands resting on the keys reach down past them.
    handsDrawn: !!box && box[3] > board.top + board.h + 0.3 * u,
  };
}

/** The help the level gives: its own levels, the keyboard and hands as drawn, the cursor's
 *  colour, and the colour the game hands each ship. The ships' pixels are judged by eye. */
async function help(page) {
  const { assists, ships } = await state(page);
  const cursor = await page
    .locator('#line')
    .evaluate((line) => getComputedStyle(line).getPropertyValue('--now').trim());
  return {
    levels: [assists.keyboard, assists.hands, assists.colour],
    ...(await hud(page)),
    shipsGivenFingerColour: ships.filter((s) => s.shown === s.color).length / ships.length,
    cursorInFingerColour: parseInt(cursor.slice(1), 16) === ships[0]?.color,
  };
}
const ALL_THERE = {
  levels: [1, 1, 1],
  blank: false,
  keysInPlace: true,
  handsDrawn: true,
  shipsGivenFingerColour: 1,
  cursorInFingerColour: true,
};

test('type a whole level fast, reach the results and fly again', async ({ page }) => {
  const text = await launch(page);
  await page.keyboard.type(text);
  await until(page, { results: true, index: text.length, duds: 0, streak: text.length });
  await expect(page.locator('#results')).toBeVisible();
  await expect(page.locator('#r-acc')).toHaveText('100%');
  await expect(page.locator('#r-streak')).toHaveText(String(text.length));

  await until(page, { canFlyAgain: true });
  await page.keyboard.press('Enter');
  // back in the city, not still out in space
  await until(page, { results: false, index: 0, streak: 0, inRange: true, flight: 0 });
  await expect(page.locator('#results')).toBeHidden();
  await page.keyboard.type(text[0]);
  await until(page, { index: 1, duds: 0 });
});

test('make a mistake, pause, resume and restart', async ({ page }) => {
  const text = await open(page);
  await page.keyboard.down('Space'); // held on after the launch
  await until(page, { index: 0, inRange: true });
  await page.keyboard.down('Space'); // the system repeats it, which is not a mistake
  await until(page, { duds: 0 });
  await page.keyboard.up('Space');
  await page.keyboard.type(text.slice(0, 3));
  await until(page, { index: 3, inRange: true });
  await page.keyboard.type(text[3] === 'q' ? 'p' : 'q');
  await until(page, { index: 3, inRange: true, duds: 1, streak: 0 });

  await page.keyboard.press('Escape');
  await until(page, { paused: true });
  await expect(page.locator('#pause')).toBeVisible();
  const held = await state(page);
  await page.keyboard.type(text[3]);
  await frames(page);
  expect(await state(page)).toEqual(held); // the game stands still, and the key does nothing

  await page.keyboard.press('Enter');
  await until(page, { paused: false });
  await page.keyboard.type(text[3]);
  await until(page, { index: 4, duds: 1, streak: 1 });

  await page.keyboard.press('Escape');
  await tabTo(page, 'restart');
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
  await tabTo(page, 'start');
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
  await until(page, { layout: { width: 1100 } });
  await expect.poll(() => hud(page)).toMatchObject({ keysInPlace: true }); // the keys move too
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
      blank: true,
      keysInPlace: false,
      handsDrawn: false,
      shipsGivenFingerColour: 0,
      cursorInFingerColour: false,
    });

  // Restarting in the dark brings it all back.
  await page.keyboard.press('Escape');
  await tabTo(page, 'restart');
  await page.keyboard.press('Enter');
  await until(page, { index: 0, inRange: true });
  await expect.poll(() => help(page)).toEqual(ALL_THERE);

  // So do the results, and flying again.
  await page.keyboard.type(text);
  await until(page, { results: true });
  await expect.poll(() => help(page)).toMatchObject({ levels: [1, 1, 1], keysInPlace: true });

  await until(page, { canFlyAgain: true });
  await page.keyboard.press('Enter');
  await until(page, { index: 0, inRange: true });
  await expect.poll(() => help(page)).toEqual(ALL_THERE);
});
