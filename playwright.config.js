import { defineConfig } from 'playwright/test';

// A build and a port each: the one that ships, from dist/, and one with the test hook for the journeys.
const SMOKE = 4319;
const JOURNEYS = 4320;
const local = (port) => `http://127.0.0.1:${port}`;
// Vite allows one preview server a project unless told otherwise. The strict port is the guard here.
const preview = (port) => `pnpm preview --port ${port} --strictPort --bypass-lock`;
const server = (port, command) => ({ command, url: local(port), reuseExistingServer: false });

export default defineConfig({
  testDir: 'test/browser',
  testMatch: '**/*.spec.js',
  forbidOnly: !!process.env.CI,
  fullyParallel: true,
  retries: 0,
  reporter: 'list',
  // Without a GPU, as on GitHub's runners, the game draws only a few frames a second.
  timeout: 60_000,
  expect: { timeout: 30_000 },
  use: { channel: 'chrome', headless: true, launchOptions: { args: ['--mute-audio'] } },
  projects: [
    { name: 'smoke', testMatch: 'smoke.spec.js', use: { baseURL: local(SMOKE) } },
    { name: 'journeys', testMatch: 'journeys.spec.js', use: { baseURL: local(JOURNEYS) } },
  ],
  // Every server here starts whichever project runs, so none of them may depend on another's build.
  // A run of the smoke test alone says so with SMOKE_ONLY, and is spared the journeys' build.
  webServer: [
    server(SMOKE, preview(SMOKE)),
    !process.env.SMOKE_ONLY &&
      server(
        JOURNEYS,
        `pnpm exec vite build --mode journeys --outDir dist-journeys && ${preview(JOURNEYS)} --outDir dist-journeys`,
      ),
  ].filter(Boolean),
});
