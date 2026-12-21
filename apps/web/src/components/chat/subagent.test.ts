import { describe, expect, it } from "vitest";
import type { ItemOf } from "~/api/types";
import { isGuardianReview, subagentActivity, subagentItems } from "./subagent";

it("only hides internal Codex Guardian reviews", () => {
  const review = { agentId: "codex", internal: true, title: "Guardian review" };
  expect(isGuardianReview(review)).toBe(true);
  expect(isGuardianReview({ ...review, internal: false })).toBe(false);
  expect(isGuardianReview({ ...review, title: "Code review" })).toBe(false);
  expect(isGuardianReview({ ...review, agentId: "deepseek" })).toBe(false);
  expect(isGuardianReview(undefined)).toBe(false);
});

function call(output: unknown): ItemOf<"tool_call"> {
  return {
    type: "tool_call", id: "call", ordinal: 7, ts: 1, turnId: "turn", callId: "call", kind: "agent", name: "Agent",
    title: "Review", status: "in_progress", input: null, output, content: [], locations: [], childThreadIds: [],
  } as ItemOf<"tool_call">;
}

describe("subagentItems", () => {
  it("reads nested steps at the call's ordinal", () => {
    const steps = subagentItems(call({
      result: null,
      subagentItems: [
        { id: "a", ts: 2, turnId: null, kind: { type: "agent_message", text: "Looking\nmore", streaming: false } },
        { id: "b", ts: 3, turnId: null, kind: { type: "turn_end", stopReason: "end_turn", usage: null, durationMs: null } },
      ],
    }))!;
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({ id: "a", ordinal: 7, type: "agent_message", text: "Looking\nmore" });
    expect(subagentActivity(steps)).toBe("Looking");
  });

  it("settles open steps once the call has ended and drops malformed ones", () => {
    const open = { id: "a", ts: 2, turnId: null, kind: { type: "tool_call", status: "in_progress", title: "Run" } };
    const stopped = { ...call({ subagentItems: [null, {}, { id: "x", kind: null }, open] }), status: "cancelled" as const };
    expect(subagentItems(stopped)).toMatchObject([{ id: "a", ordinal: -1 }]);
    expect(subagentItems(call({ subagentItems: [{ id: "p", kind: { type: "user_message", content: [] } }] }))).toEqual([]);
  });

  it("ignores calls without nested steps", () => {
    for (const output of [null, "text", [], {}, { subagentItems: [] }, { subagentItems: "x" }]) {
      expect(subagentItems(call(output))).toBeNull();
    }
    expect(subagentActivity([])).toBe("");
  });
});
