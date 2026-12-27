import { expect, test } from 'playwright/test';

// What Chrome says about its own speed when it renders in software. Nothing else is excused.
const DRIVER_PERFORMANCE = /GL Driver Message \([^,()]+, Performance,/;

test('the shipped build launches and fires a shot', async ({ page }) => {
  const problems = [];
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => {
    if (!['error', 'warning'].includes(m.type())) return;
    if (m.type() === 'warning' && DRIVER_PERFORMANCE.test(m.text())) return;
    problems.push(m.text());
  });

  await page.goto('/');
  await expect(page.getByRole('button', { name: /launch/i })).toBeVisible();
  await page.keyboard.press('Space');
  // The text and the figures hide by opacity, which toBeVisible does not notice.
  await expect(page.locator('.strip')).toHaveCSS('opacity', '1');
  await page.keyboard.press(await page.locator('#line .now').textContent());
  await expect(page.locator('#streak')).toHaveText('1');
  await expect(page.locator('.top')).toHaveCSS('opacity', '1');
  expect(problems).toEqual([]);
});
