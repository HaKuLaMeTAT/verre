import { expect, it } from "vitest";
import { stepTarget, turnPreview, turnView } from "./turnNavigation";

it("keeps prompt and reply positions exact across a dense rail", () => {
  const turns = Array.from({ length: 3000 }, (_, i) => ({
    itemId: String(i), ordinal: 3 * i + 2, prompt: "", reply: null,
  }));
  expect(turnView([], 1, 2)).toBeNull();
  expect(turnView(turns, 1, 1)).toEqual({ first: -1, last: -1, current: -1 });
  expect(turnView(turns, 1, 2)).toEqual({ first: 0, last: 0, current: 0 });
  expect(turnView(turns, 3, 4)).toEqual({ first: 0, last: 0, current: 0 });
  const view = turnView(turns, 3001, 3005);
  expect(view).toEqual({ first: 999, last: 1001, current: 1000 });
  expect(stepTarget(turns, view, 1, false)).toBe(turns[1001]);
  expect(stepTarget(turns, view, -1, false)).toBe(turns[999]);
  expect(turnView(turns, 8999, 9001)).toEqual({ first: 2999, last: 2999, current: 2999 });
  expect(stepTarget(turns, view, 1, true)).toBeUndefined();
});

it("limits previews by code point after normalizing whitespace", () => {
  const exact = "x".repeat(159) + String.fromCodePoint(0x1f680);
  expect(turnPreview("  a  \n b\t ")).toBe("a b");
  expect(turnPreview(exact + "   ")).toBe(exact);
  expect(turnPreview(exact + " text")).toBe(exact + String.fromCodePoint(0x2026));
  expect(turnPreview(" ".repeat(1000))).toBe("");
});
