import './overlay.css';
import { FINGER_COLORS, KEY, type Key, type Layout } from '../layout.ts';
import type { Level } from '../level.ts';
import type { Run } from '../run.ts';

/** What a button does, by its `data-do`. */
export type Action = 'start' | 'again' | 'resume' | 'restart' | 'mute' | 'calm';

/** What is showing over the game. 'ending' has no panel: the finale plays with the text cleared. */
export type Screen = 'title' | 'pause' | 'results' | 'ending' | null;

export interface Results {
  wpm: number;
  accuracy: number;
  bestStreak: number;
  /** The best flight before this one. */
  best: { wpm: number } | null;
  isBest: boolean;
  /** Key codes, the slowest first. */
  slow: string[];
}

const el = (html: string) => {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstChild as HTMLElement;
};
const hex = (n: number) => `#${n.toString(16).padStart(6, '0')}`;
const esc = (c: string) =>
  (({ '<': '&lt;', '&': '&amp;' }) as Record<string, string | undefined>)[c] ?? c;

export function createOverlay(
  root: HTMLElement,
  { level, on }: { level: Level; on: Record<Action, () => void> },
) {
  const top = el(`<div class="top off">
    <div class="stat"><b id="wpm">0</b><span>words per minute</span></div>
    <div class="bar"><em id="bar"></em><u id="pace" hidden><s>best</s></u></div>
    <div class="stat r"><b id="streak">0</b><span>streak</span></div></div>`);
  // Just above the vanishing point, so reading ahead and watching ships is one glance.
  const strip = el(
    '<div class="strip off"><div class="line" id="line"></div><div class="next" id="next"></div></div>',
  );
  const title = el(`<section class="screen" id="title"><h1>sky-type</h1>
    <p>Each ship flies at one key. When it fills that key, press it to fire.</p>
    <button class="go" data-do="start">Press space to launch</button>
    <p class="small fingers">Use the finger that matches the colour: ${Object.entries(FINGER_COLORS)
      .map(([f, c]) => `<b style="color:${hex(c)}">${f}</b>`)
      .join(' ')}</p></section>`);
  const pause = el(`<section class="screen" id="pause"><h1>Paused</h1>
    <button class="go" data-do="resume">Press enter to resume</button>
    <div class="row"><button class="ghost" data-do="restart">Restart level</button><button class="ghost" data-do="mute">Sound: on</button><button class="ghost" data-do="calm">Shake: on</button></div></section>`);
  const results = el(`<section class="screen" id="results"><h1 id="r-title"></h1>
    <div class="figs"><div><b id="r-wpm"></b><span>words per minute</span></div><div><b id="r-acc"></b><span>accuracy</span></div><div><b id="r-streak"></b><span>best streak</span></div></div>
    <p id="r-note"></p><button class="go" data-do="again">Press enter to fly again</button></section>`);
  root.append(top, strip, title, pause, results);
  const $ = (id: string) => root.querySelector(`#${id}`) as HTMLElement;
  const screens = { title, pause, results };

  root.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLElement>('[data-do]');
    if (!b) return;
    b.blur(); // space and enter belong to the game, not to the last button clicked
    on[b.dataset.do as Action]();
  });

  // Line spans. The space between two lines belongs to the end of the first.
  let lineOf: number[] = [],
    spans: Element[] = [],
    shown = -1,
    starts: number[] = [];
  function build() {
    lineOf = [];
    starts = [];
    level.lines.forEach((l, n) => {
      starts.push(lineOf.length);
      for (let i = 0; i < l.length + (n < level.lines.length - 1 ? 1 : 0); i++) lineOf.push(n);
    });
    shown = -1;
  }
  build();
  function showLine(n: number) {
    if (n === shown) return;
    shown = n;
    const chars = [...level.lines[n], ...(n < level.lines.length - 1 ? [' '] : [])];
    $('line').innerHTML = chars.map((c) => `<i>${esc(c)}</i>`).join('');
    spans = [...$('line').children];
    $('next').textContent = level.lines[n + 1] ?? ' ';
  }

  const last: Record<string, string | undefined> = {};
  const set = (id: string, v: string) => {
    if (last[id] !== v) {
      last[id] = v;
      $(id).textContent = v;
    }
  };

  return {
    screen(name: Screen) {
      for (const [k, s] of Object.entries(screens)) s.classList.toggle('on', k === name);
      top.classList.toggle('off', name === 'title' || name === 'results' || name === 'ending');
      strip.classList.toggle('off', name !== null);
    },
    resize(layout: Layout) {
      root.style.setProperty('--u', `${Math.min(layout.u, layout.width / 22)}px`);
      root.style.setProperty(
        '--strip',
        `${layout.height - layout.vanish.y + layout.height * 0.028}px`,
      );
    },
    setting(which: 'mute' | 'calm', isOn: boolean) {
      (root.querySelector(`[data-do=${which}]`) as HTMLElement).textContent =
        `${which === 'mute' ? 'Sound' : 'Shake'}: ${isOn ? 'on' : 'off'}`;
    },
    /** paint: finger colour as drawn right now, which a level may drain to grey. */
    update(run: Run, ghostAt: number | null, paint = (c: number) => c) {
      const cur = Math.min(run.head + run.pending, run.seq.length - 1);
      const n = lineOf[cur];
      showLine(n);
      const key = `${cur}|${run.duds}|${run.phase}`;
      if (last.key !== key) {
        last.key = key;
        spans.forEach((s, j) => {
          const i = starts[n] + j;
          const done = i < cur || run.phase === 'done';
          s.className =
            i === cur && !done ? 'now' : `${done ? 'done' : ''}${run.dudAt.has(i) ? ' slip' : ''}`;
        });
      }
      const now = hex(paint((KEY[run.seq[cur].code] as Key).color));
      if (last.now !== now) {
        last.now = now;
        $('line').style.setProperty('--now', now);
      }
      set('wpm', String(run.head > 4 ? Math.round(run.wpm) : 0));
      set('streak', String(run.streak));
      $('bar').style.transform = `scaleX(${run.progress})`;
      $('pace').hidden = ghostAt == null;
      if (ghostAt != null) $('pace').style.left = `${(ghostAt / run.seq.length) * 100}%`;
    },
    results({ wpm, accuracy, bestStreak, best, isBest, slow }: Results) {
      $('r-title').textContent = isBest && best ? 'New best' : 'City saved';
      $('r-wpm').textContent = String(Math.round(wpm));
      $('r-acc').textContent = `${Math.floor(accuracy * 100)}%`;
      $('r-streak').textContent = String(bestStreak);
      const keys = slow
        .map((c) => `<kbd>${esc((KEY[c] as Key).label.toLowerCase()) || 'space'}</kbd>`)
        .join(' ');
      const against = best
        ? isBest
          ? `Up from ${Math.round(best.wpm)}. `
          : `Your best is ${Math.round(best.wpm)}. `
        : '';
      $('r-note').innerHTML =
        `${against}${keys ? `Red keys slowed you down most: ${keys}` : 'Every key kept the same pace.'}`;
    },
  };
}
