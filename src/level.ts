import type { AssistPlan } from './assists.ts';
import { KEYS } from './layout.ts';

export interface Level {
  name: string;
  lines: string[];
  assists: AssistPlan;
}

/** One character of the level: its place in the text, and the key that types it. */
export interface Target {
  i: number;
  char: string;
  code: string;
}

// One ship per character. Lower case and unshifted punctuation only, so every
// ship is exactly one key press.
export const LEVEL = {
  name: 'LAST LIGHT',
  lines: [
    'wake up, pilot.',
    'the grid is dark and the rain is neon.',
    'trust your hands; they know the way.',
    'every key is a trigger, every word a kill.',
    'jam the beacon, fix the link, squeeze the gap.',
    "don't look down.",
    'bring the city home.',
  ],
  // When the level takes its help away. `at` is a share of the level typed, 0 to 1, moved to the
  // start of the nearest word; 0 means never there at all, 1 never taken. `flicker` is how long it takes to fail,
  // in seconds; under 1 it fades instead. null, or leaving one out, keeps it to the end.
  assists: {
    keyboard: { at: 2 / 3, flicker: 1.5 },
    hands: { at: 2 / 3, flicker: 1.5 },
    colour: { at: 3 / 4, flicker: 1.2, grey: 0xaeb8c2 }, // ships and the text cursor
  },
} satisfies Level;

const codeFor: Record<string, string> = { ' ': 'Space' };
for (const k of KEYS) if (k.types && k.label) codeFor[k.label.toLowerCase()] = k.code;

export function buildSequence(lines: string[]): Target[] {
  const text = lines.join(' ');
  return [...text].map((char, i) => {
    const code = codeFor[char];
    if (!code) throw new Error(`"${char}" at ${i} is not a single unshifted key`);
    return { i, char, code };
  });
}
