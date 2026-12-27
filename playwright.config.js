import { defineConfig } from 'playwright/test';

// The build that ships, served from dist/ on a port of its own.
const PORT = 4319;
const SMOKE = `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: 'test/browser',
  testMatch: '**/*.spec.js',
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: 'list',
  // Without a GPU, as on GitHub's runners, the game draws only a few frames a second.
  timeout: 60_000,
  expect: { timeout: 30_000 },
  use: { channel: 'chrome', headless: true, launchOptions: { args: ['--mute-audio'] } },
  projects: [{ name: 'smoke', testMatch: 'smoke.spec.js', use: { baseURL: SMOKE } }],
  // Every server here starts whichever project runs, so none of them may depend on another's build.
  webServer: [
    {
      command: `pnpm preview --port ${PORT} --strictPort`,
      url: SMOKE,
      reuseExistingServer: false,
    },
  ],
});
