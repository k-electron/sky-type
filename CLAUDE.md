## Agent skills

### Issue tracker

Issues and specs are tracked as GitHub Issues in `k-electron/sky-type`, via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default labels: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.

## Game development

- sky-type is a 3D browser game built with three.js.
- Run `game-loop` and `prototype-fast` only on a `prototype/<name>` branch, never on `main`. Build tracked tickets with `/implement`.
- Before closing a ticket that changes gameplay, run `web-game-playtest` on the running build.
- Keep the test suite small: read `docs/adr/0001-small-suite-run-on-a-real-gpu.md` before adding a test.
- Dependabot's `three` branches never pass through the git hooks: run `pnpm check` on one before merging it.
