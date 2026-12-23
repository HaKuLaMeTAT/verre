import type { ThreadTurn } from "~/api/bindings/ThreadTurn";

const PREVIEW = 160;

export function turnPreview(text: string) {
  let result = "";
  let length = 0;
  let space = false;
  for (const char of text) {
    if (/\s/.test(char)) {
      space = length > 0;
      continue;
    }
    if (space) {
      if (length === PREVIEW) return result + "…";
      result += " ";
      length++;
      space = false;
    }
    if (length === PREVIEW) return result + "…";
    result += char;
    length++;
  }
  return result;
}

/** Which turns the viewport shows. `current` prefers the first prompt in view, otherwise the turn
 * being read; it is what previous and next step from. */
export type TurnView = { current: number; first: number; last: number };

export function turnView(turns: ThreadTurn[], top: number, bottom: number): TurnView | null {
  if (turns.length === 0) return null;
  const lowerBound = (ordinal: number) => {
    let lo = 0;
    let hi = turns.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (turns[mid]!.ordinal < ordinal) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const start = lowerBound(top);
  const last = lowerBound(bottom + 1) - 1;
  const current = Math.min(start, last);
  const first = last < 0 ? -1 : turns[start]?.ordinal === top ? start : Math.max(0, start - 1);
  return { current, first, last };
}

/** The turn previous or next leads to; `current` is -1 while the reader is above the first prompt. */
export function stepTarget(turns: ThreadTurn[], view: TurnView | null, delta: -1 | 1, atEnd: boolean): ThreadTurn | undefined {
  if (!view || (delta > 0 && atEnd)) return undefined;
  return turns[view.current + delta];
}
