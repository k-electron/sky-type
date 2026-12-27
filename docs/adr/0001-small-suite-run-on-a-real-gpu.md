# A small test suite, run locally on a real GPU

The game is a timing-sensitive WebGL scene, and GitHub's standard runners have no GPU: with software rendering it ran at about 7 frames a second on an M6 Mac, against about 30 in headless Chrome on that Mac's GPU. So the full browser suite runs on the developer's machine, enforced by a pre-push hook, and GitHub runs only lint, types, unit tests, the build and one smoke test of the exact build we ship. The suite stays small on purpose, because a large one turns into change detectors and flaky tests.

## What earns a test

- It covers something the player would notice, or a rule of the game. If a deliberate visual or tuning change would break it, don't write it.
- No screenshot comparisons and no coverage target.
- No fixed sleeps: wait for a game state.
- No automatic retries. Fix a flaky test or delete it.
- A bug fix gets a test only if the bug could plausibly come back, at the cheapest level that catches it.

## Consequences

- A green GitHub check does not mean the browser suite passed. Dependabot pull requests never go through the hook, so run the suite on the branch before merging a `three` update.
- Colour, sound and hand poses are judged by eye and ear. The scripts that measure colour and sound are tools to run by hand, not checks.
