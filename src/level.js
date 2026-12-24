import { KEYS } from './layout.js';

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
};

const codeFor = { ' ': 'Space' };
for (const k of KEYS) if (k.types && k.label) codeFor[k.label.toLowerCase()] = k.code;

export function buildSequence(lines) {
  const text = lines.join(' ');
  return [...text].map((char, i) => {
    const code = codeFor[char];
    if (!code) throw new Error(`"${char}" at ${i} is not a single unshifted key`);
    return { i, char, code };
  });
}
