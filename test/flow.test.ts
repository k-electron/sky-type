import assert from 'node:assert/strict';
import { test } from 'vitest';
import { RESULTS_AT, SKIP_AFTER } from '../src/ascent.ts';
import { createFlow, type Flow, LINGER } from '../src/flow.ts';
import { buildSequence } from '../src/level.ts';

const seq = buildSequence(['as']);
const launched = () => {
  const flow = createFlow(seq);
  flow.key('Space');
  return flow;
};
/** Types the rest of the level and lets every shot land, which begins the ending. */
const finish = (flow: Flow) => {
  for (const { code } of seq.slice(flow.run.head + flow.run.pending)) flow.key(code);
  flow.fly(10);
};

test('pausing while flying or in the ending holds it, and resuming carries on', () => {
  const flow = launched();
  const { front } = flow.run; // where the ships are
  flow.key('Escape');
  assert.equal(flow.stage, 'paused');
  flow.fly(1);
  assert.equal(flow.run.front, front);
  flow.key('KeyA'); // the level's first letter, which does nothing while paused
  assert.equal(flow.run.pending, 0);
  flow.key('Enter');
  assert.equal(flow.stage, 'flying');
  flow.fly(1 / 60);
  assert.ok(flow.run.front > front);
  flow.key('KeyA');
  assert.equal(flow.run.pending, 1);

  // The ending is held just the same.
  finish(flow);
  assert.equal(flow.run.duds, 0);
  assert.equal(flow.stage, 'ending');
  flow.update(RESULTS_AT - 1);
  flow.pause(); // as when the window loses focus
  flow.update(RESULTS_AT);
  assert.equal(flow.stage, 'paused');
  flow.resume();
  assert.equal(flow.stage, 'ending');
  flow.update(0.9);
  assert.equal(flow.stage, 'ending');
  flow.update(0.2);
  assert.equal(flow.stage, 'results');
});

test('the ending cannot be skipped by a stray key at the start, and can be once under way', () => {
  const flow = launched();
  finish(flow);
  const strays = ['KeyA', 'KeyS', 'Space', 'Enter']; // the typing that was still going on
  for (const code of strays) flow.key(code);
  assert.equal(flow.stage, 'ending');
  flow.update(SKIP_AFTER - 0.1);
  for (const code of strays) flow.key(code);
  assert.equal(flow.stage, 'ending');

  flow.update(0.2);
  for (const code of ['KeyA', 'KeyS', 'Space']) flow.key(code);
  assert.equal(flow.stage, 'ending'); // only Enter skips
  flow.key('Enter');
  assert.equal(flow.stage, 'results');
});

test('an Enter just as the results appear does not dismiss them', () => {
  const flow = launched();
  finish(flow);
  flow.update(SKIP_AFTER + 0.1);
  flow.key('Enter'); // skips the ending
  flow.key('Enter'); // and the same finger again
  assert.equal(flow.stage, 'results');
  assert.equal(flow.canFlyAgain, false);
  flow.update(LINGER - 0.1);
  flow.key('Enter');
  assert.equal(flow.stage, 'results');

  flow.update(0.2);
  assert.equal(flow.canFlyAgain, true);
  flow.key('Enter');
  assert.equal(flow.stage, 'flying');
});

test('restarting and flying again both start a fresh run', () => {
  const flow = launched();
  const fresh = () => {
    assert.equal(flow.stage, 'flying');
    const { head, pending, duds, streak, time, phase } = flow.run;
    assert.deepEqual([head, pending, duds, streak, time, phase], [0, 0, 0, 0, 0, 'intro']);
  };
  flow.key('KeyA');
  flow.key('KeyA'); // a mistake
  flow.fly(10);
  flow.pause();
  flow.launch(); // the pause menu's restart
  fresh();

  finish(flow);
  flow.update(RESULTS_AT + 0.1);
  flow.update(SKIP_AFTER + 0.1); // long enough to skip the next ending, if the clock were kept
  flow.key('Enter');
  fresh();

  // The new run's ending starts over too, so it is as safe from a stray key as the first.
  finish(flow);
  flow.key('Enter');
  assert.equal(flow.stage, 'ending');
});
