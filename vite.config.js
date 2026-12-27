import { defineConfig } from 'vite';

// NO_HMR=1 serves a stable page for browser checks while files are being edited.
export default defineConfig({
  base: './',
  server: { hmr: !process.env.NO_HMR },
  build: { target: 'es2022', chunkSizeWarningLimit: 900 },
  // Only our tests: the skills and worktrees under .claude carry test files of their own.
  test: { include: ['test/**/*.test.js'] },
});
