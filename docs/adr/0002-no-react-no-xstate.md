# No React and no XState

The world, keyboard and hands are drawn on canvas inside one frame loop, and the only DOM interface is a small overlay, so React would add weight and a second update loop for little gain. The rules already live in a plain state machine with no rendering in it, and the flow around it (title, paused, flying, ending, results) is small enough for one typed module of our own, so XState would add a dependency without removing much.

## When to reconsider

- **React:** when the game gains real menus, such as level select, settings or profiles.
- **XState:** when flows become nested or run in parallel.
