import { test as base, expect } from 'playwright/test';

// What Chrome says about its own speed when it renders in software. Nothing else is excused.
const DRIVER_PERFORMANCE = /GL Driver Message \([^,()]+, Performance,/;

/** Playwright's test, failed by any error or warning the page raises. */
export const test = base.extend({
  page: async ({ page }, use) => {
    const problems = [];
    page.on('pageerror', (e) => problems.push(e.message));
    page.on('console', (m) => {
      if (!['error', 'warning'].includes(m.type())) return;
      if (m.type() === 'warning' && DRIVER_PERFORMANCE.test(m.text())) return;
      problems.push(m.text());
    });
    await use(page);
    expect(problems).toEqual([]);
  },
});

export { expect };
