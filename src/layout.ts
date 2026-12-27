// The one source of truth for where keys are. The HUD draws these rects and the
// ships fly to them, so they can only ever agree.

export type Hand = 'L' | 'R';
export type FingerName = 'pinky' | 'ring' | 'middle' | 'index' | 'thumb';
/** The hand a key belongs to. 'B' is either thumb: the space bar. */
export type KeyHand = Hand | 'B';

/** A key in board units. x,y is the top-left of its pitch cell, y grows downwards. */
export interface Key {
  code: string;
  label: string;
  shifted: string | null;
  row: number;
  x: number;
  y: number;
  w: number;
  h: number;
  finger: FingerName;
  hand: KeyHand;
  types: boolean;
  fires: boolean;
  color: number;
}

/** A key cap on screen, in CSS px. cx,cy is its centre. */
export interface Rect {
  left: number;
  top: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
}

export interface Layout {
  width: number;
  height: number;
  /** CSS px to one key pitch. */
  u: number;
  board: { left: number; top: number; w: number; h: number };
  vanish: { x: number; y: number };
  /** By key code. */
  rects: Record<string, Rect>;
}

/** One key pitch (19.05 mm on a real board) is 1u. A cap is a little smaller than its pitch. */
export const CAP_GAP = 0.07; // u, total gap between neighbouring caps
export const BOARD_W = 15;
export const BOARD_H = 5;

type KeySpec = [code: string, legend: string, width: number, shifted?: string];

const ROWS: KeySpec[][] = [
  [
    ['Backquote', '`', 1, '~'],
    ['Digit1', '1', 1, '!'],
    ['Digit2', '2', 1, '@'],
    ['Digit3', '3', 1, '#'],
    ['Digit4', '4', 1, '$'],
    ['Digit5', '5', 1, '%'],
    ['Digit6', '6', 1, '^'],
    ['Digit7', '7', 1, '&'],
    ['Digit8', '8', 1, '*'],
    ['Digit9', '9', 1, '('],
    ['Digit0', '0', 1, ')'],
    ['Minus', '-', 1, '_'],
    ['Equal', '=', 1, '+'],
    ['Backspace', 'backspace', 2],
  ],
  [
    ['Tab', 'tab', 1.5],
    ...'QWERTYUIOP'.split('').map((c): KeySpec => [`Key${c}`, c, 1]),
    ['BracketLeft', '[', 1, '{'],
    ['BracketRight', ']', 1, '}'],
    ['Backslash', '\\', 1.5, '|'],
  ],
  [
    ['CapsLock', 'caps', 1.75],
    ...'ASDFGHJKL'.split('').map((c): KeySpec => [`Key${c}`, c, 1]),
    ['Semicolon', ';', 1, ':'],
    ['Quote', "'", 1, '"'],
    ['Enter', 'enter', 2.25],
  ],
  [
    ['ShiftLeft', 'shift', 2.25],
    ...'ZXCVBNM'.split('').map((c): KeySpec => [`Key${c}`, c, 1]),
    ['Comma', ',', 1, '<'],
    ['Period', '.', 1, '>'],
    ['Slash', '/', 1, '?'],
    ['ShiftRight', 'shift', 2.75],
  ],
  [
    ['ControlLeft', 'ctrl', 1.25],
    ['MetaLeft', 'win', 1.25],
    ['AltLeft', 'alt', 1.25],
    ['Space', '', 6.25],
    ['AltRight', 'alt', 1.25],
    ['MetaRight', 'win', 1.25],
    ['ContextMenu', 'menu', 1.25],
    ['ControlRight', 'ctrl', 1.25],
  ],
];

// Standard touch-typing columns. Digits sit on the same finger as the column below-right.
const FINGERS: Record<FingerName, Partial<Record<KeyHand, string>>> = {
  pinky: {
    L: 'Backquote Digit1 Tab KeyQ CapsLock KeyA ShiftLeft KeyZ ControlLeft MetaLeft',
    R: 'Digit0 Minus Equal Backspace KeyP BracketLeft BracketRight Backslash Semicolon Quote Enter Slash ShiftRight MetaRight ContextMenu ControlRight',
  },
  ring: { L: 'Digit2 KeyW KeyS KeyX', R: 'Digit9 KeyO KeyL Period' },
  middle: { L: 'Digit3 KeyE KeyD KeyC', R: 'Digit8 KeyI KeyK Comma' },
  index: {
    L: 'Digit4 Digit5 KeyR KeyT KeyF KeyG KeyV KeyB',
    R: 'Digit6 Digit7 KeyY KeyU KeyH KeyJ KeyN KeyM',
  },
  thumb: { L: 'AltLeft', R: 'AltRight', B: 'Space' },
};

export const FINGER_COLORS: Record<FingerName, number> = {
  pinky: 0xff3b8d,
  ring: 0xff9a3c,
  middle: 0xb6ff3c,
  index: 0x22e6ff,
  thumb: 0xb78bff,
};

const fingerOf: Record<string, Pick<Key, 'finger' | 'hand'>> = {};
for (const [finger, hands] of Object.entries(FINGERS)) {
  for (const [hand, codes] of Object.entries(hands))
    for (const c of codes.split(' '))
      fingerOf[c] = { finger: finger as FingerName, hand: hand as KeyHand };
}

/** Every key in board units. x,y is the top-left of the pitch cell, y grows downwards. */
export const KEYS = ROWS.flatMap((row, r) => {
  let x = 0;
  return row.map(([code, label, w, shifted]) => {
    const key = {
      code,
      label,
      shifted: shifted ?? null,
      row: r,
      x,
      y: r,
      w,
      h: 1,
      ...fingerOf[code],
    } satisfies Omit<Key, 'types' | 'fires' | 'color'> as Key; // those three are set below
    // Keys that can be typed into the level. The rest are inert, not mistakes.
    key.types = w === 1 || code === 'Backslash' || code === 'Space';
    // Enter and Tab are easy to hit by mistake, so they fire (and miss) too. Backspace and
    // modifiers are reflexes, not attempts, and stay inert.
    key.fires = key.types || code === 'Enter' || code === 'Tab';
    key.color = FINGER_COLORS[key.finger];
    x += w;
    return key;
  });
});
export const KEY: Record<string, Key | undefined> = Object.fromEntries(
  KEYS.map((k) => [k.code, k]),
);

/** Where the vanishing point sits, as a fraction of the screen height from the top. */
export const VANISH_Y = 0.25;

/** Screen layout in CSS px. */
export function computeLayout(width: number, height: number): Layout {
  const u = Math.min((width * 0.7) / BOARD_W, (height * 0.405) / BOARD_H);
  const boardW = u * BOARD_W;
  const boardH = u * BOARD_H;
  const left = (width - boardW) / 2;
  const top = height - boardH - height * 0.045;
  const rects: Layout['rects'] = {};
  for (const k of KEYS) {
    const g = (CAP_GAP * u) / 2;
    const r = {
      left: left + k.x * u + g,
      top: top + k.y * u + g,
      w: k.w * u - 2 * g,
      h: k.h * u - 2 * g,
    } satisfies Omit<Rect, 'cx' | 'cy'> as Rect; // the centre follows
    r.cx = r.left + r.w / 2;
    r.cy = r.top + r.h / 2;
    rects[k.code] = r;
  }
  return {
    width,
    height,
    u,
    board: { left, top, w: boardW, h: boardH },
    vanish: { x: width / 2, y: height * VANISH_Y },
    rects,
  };
}

// ---- world mapping -------------------------------------------------------
export const FOV = 60; // vertical degrees
export const RANGE = 12; // shoot range: distance at which a ship is exactly as big as its key
export const SPACING = 1.62; // each ship further back is this much further away

/** World size of one CSS px at depth d. */
export const worldPerPx = (layout: Layout, d = RANGE) =>
  (2 * d * Math.tan((FOV * Math.PI) / 360)) / layout.height;

/** Where a key sits in camera space at shoot range. x and y stay fixed for the ship's whole flight. */
export function keyInWorld(layout: Layout, code: string) {
  const k = worldPerPx(layout);
  const r = layout.rects[code];
  return {
    x: (r.cx - layout.vanish.x) * k,
    y: (layout.vanish.y - r.cy) * k,
    w: r.w * k,
    h: r.h * k,
  };
}

/** Depth of a ship `ahead` places behind the one in shoot range. Fractional while the convoy advances. */
export const depthAt = (ahead: number) => RANGE * SPACING ** ahead;

/** Wing cannon muzzle in camera space, at the given depth. hand is 'L' or 'R'. */
export function muzzle(layout: Layout, hand: Hand) {
  const d = 5;
  const k = worldPerPx(layout, d);
  return {
    x: (hand === 'L' ? -1 : 1) * 0.465 * layout.width * k,
    y: (layout.vanish.y - 0.6 * layout.height) * k,
    z: -d,
  };
}
