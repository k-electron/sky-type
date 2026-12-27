import { expect, test } from './fixtures.js';

test('the shipped build launches and fires a shot', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: /launch/i })).toBeVisible();
  await page.keyboard.press('Space');
  // The text and the figures hide by opacity, which toBeVisible does not notice.
  await expect(page.locator('.strip')).toHaveCSS('opacity', '1');
  await page.keyboard.press(await page.locator('#line .now').textContent());
  await expect(page.locator('#streak')).toHaveText('1');
  await expect(page.locator('.top')).toHaveCSS('opacity', '1');
});
