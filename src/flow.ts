// The flow of the game: which stage it is in, and what a key, a button or time passing does there.
// No rendering, sound or browser here; it says what changed and the game shows it.

import { RESULTS_AT, SKIP_AFTER } from './ascent.ts';
import type { Target } from './level.ts';
import { Run, type RunEvent } from './run.ts';

/** The results stay at least this long, so an Enter meant for the ending cannot throw them away. */
export const LINGER = 0.7; // seconds

export type Stage = 'title' | 'flying' | 'paused' | 'ending' | 'results';

/** What the flow tells the game. */
export interface FlowHooks {
  /** What the current run reports. */
  onRun(...event: RunEvent): void;
  /** A new run has replaced the last one and not yet started: put the scene back as at first. */
  onNewRun(): void;
  /** This and the three below are called once the stage has changed. */
  onLaunch(): void;
  onPause(): void;
  onResume(): void;
  onResults(): void;
}

export interface Flow {
  readonly stage: Stage;
  /** The level as it is being typed, or as it was. */
  readonly run: Run;
  /** The results have stayed long enough for Enter to leave them. */
  readonly canFlyAgain: boolean;
  /** A key as it goes down, by its `KeyboardEvent.code`. */
  key(code: string): void;
  /** Flies the level from its start: from the title, again from the results, or restarting. */
  launch(): void;
  pause(): void;
  resume(): void;
  /** Moves the run's ships on, unless paused. As `Run.update`: dt may be clamped, clock is not. */
  fly(dt: number, clock?: number): void;
  /** Times the ending and the results. dt: the same as `fly` had, once the scene has moved. */
  update(dt: number): void;
}

export function createFlow(seq: Target[], hooks: Partial<FlowHooks> = {}): Flow {
  const createRun = () => new Run(seq, (...event) => hooks.onRun?.(...event));
  let run = createRun(),
    paused = false,
    resultsUp = false,
    since = 0; // seconds of the ending, then of the results

  const stage = (): Stage => {
    if (paused) return 'paused';
    if (run.phase === 'ready') return 'title';
    if (run.phase !== 'done') return 'flying';
    return resultsUp ? 'results' : 'ending';
  };

  const canFlyAgain = () => resultsUp && since > LINGER;

  function newRun() {
    run = createRun();
    resultsUp = false;
    since = 0;
    hooks.onNewRun?.();
  }

  function launch() {
    if (run.phase !== 'ready') newRun(); // the first launch takes the run the title was showing
    paused = false;
    run.start();
    hooks.onLaunch?.();
  }

  function pause() {
    if (paused || run.phase === 'ready' || resultsUp) return;
    paused = true;
    hooks.onPause?.();
  }

  function resume() {
    if (!paused) return;
    paused = false;
    hooks.onResume?.();
  }

  function showResults() {
    resultsUp = true;
    since = 0;
    hooks.onResults?.();
  }

  return {
    get stage() {
      return stage();
    },
    get run() {
      return run;
    },
    get canFlyAgain() {
      return canFlyAgain();
    },
    key(code) {
      const now = stage();
      if (code === 'Escape') now === 'paused' ? resume() : pause();
      else if (now === 'paused') {
        if (code === 'Enter') resume();
      } else if (now === 'title') {
        if (code === 'Space' || code === 'Enter') launch();
      } else if (now === 'ending') {
        if (code === 'Enter' && since > SKIP_AFTER) showResults();
      } else if (now === 'results') {
        if (code === 'Enter' && canFlyAgain()) launch();
      } else run.press(code);
    },
    launch,
    pause,
    resume,
    fly(dt, clock) {
      if (!paused) run.update(dt, clock);
    },
    update(dt) {
      const now = stage();
      if (now !== 'ending' && now !== 'results') return;
      since += dt;
      if (now === 'ending' && since > RESULTS_AT) showResults();
    },
  };
}
