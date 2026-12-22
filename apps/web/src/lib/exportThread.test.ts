import { expect, it, vi } from "vitest";
import type { Item, ThreadSummary } from "~/api/types";
import { copyThreadAsMarkdown, exportThreadAsMarkdown, formatThreadMarkdown, loadAllThreadItems } from "./exportThread";

const io = vi.hoisted(() => ({ request: vi.fn(), copy: vi.fn(), save: vi.fn() }));
vi.mock("~/api/client", () => ({ client: () => ({ request: io.request }) }));
vi.mock("~/state/store", () => ({ useStore: { getState: () => ({ open: {} }) } }));
vi.mock("./download", () => ({ saveBlob: io.save }));
vi.mock("./utils", () => ({ copyText: io.copy }));

const thread = { id: "codex:test", agentId: "codex", title: "Test" } as ThreadSummary;
function message(ordinal: number, text: string): Item {
  return { id: String(ordinal), ordinal, ts: null, turnId: null, type: "user_message", content: [{ type: "text", text }] };
}

const reply = "<send_user_message_question_reply>" + JSON.stringify([{
  question: "Which?", answer: "First", questionItemId: JSON.stringify(["request_user_input_async", "call", 0]),
}]) + "</send_user_message_question_reply>";

it("copies and exports the same readable conversation from overlapping pages", async () => {
  io.request.mockImplementation(async (method, { before }) => {
    if (method !== "threads.items") throw new Error(method);
    if (before === Number.MAX_SAFE_INTEGER) return { items: [message(2, reply)], hasMore: true };
    if (before === 2) return { items: [message(1, "Start"), message(2, reply)], hasMore: false };
    throw new Error("Unexpected cursor");
  });
  await copyThreadAsMarkdown(thread, "Codex");
  await exportThreadAsMarkdown(thread, "Codex");
  const expected = "# Test\n\n> Codex\n\n## User\n\nStart\n\nWhich?\nFirst\n";
  expect(io.copy.mock.calls[0]![0]).toBe(expected);
  expect(await io.save.mock.calls[0]![1].text()).toBe(expected);
});

it("keeps other agents and mixed text verbatim", () => {
  expect(formatThreadMarkdown({ ...thread, agentId: "deepseek" }, [message(1, reply)], "DSH")).toContain(reply);
  expect(formatThreadMarkdown(thread, [message(1, "Example " + reply)], "Codex")).toContain("Example " + reply);
});

it("reports an empty conversation and rejects a stuck cursor", async () => {
  io.request.mockResolvedValueOnce({ items: [], hasMore: false });
  expect(await copyThreadAsMarkdown(thread, "Codex")).toBe("empty");
  io.request.mockResolvedValue({ items: [message(4, "partial")], hasMore: true });
  await expect(loadAllThreadItems(thread.id)).rejects.toThrow("history changed");
});
