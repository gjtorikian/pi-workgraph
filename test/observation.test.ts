import { expect, it } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { publicChildCalls, publicChildEvents, publicChildUsage } from "../src/adapters/observation.ts";

it("fills compacted results only from an owned session below this coordinator with matching totals", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "wg-meter-")));
  try {
    const parent = join(root, "coordinator.jsonl");
    const dir = join(root, "coordinator", "worker", "run-0");
    mkdirSync(dir, { recursive: true });
    const sessionFile = join(dir, "session.jsonl");
    const rows = ["first", "second"].map(model => JSON.stringify({
      type: "message", message: { role: "assistant", model, content: "private",
        usage: { input: 3, output: 2, cost: { total: .01 } } },
    })).join("\n");
    writeFileSync(sessionFile, rows);
    const result = { sessionFile, usage: { input: 6, output: 4, cost: .02 } };
    const calls = publicChildCalls(result, parent);
    expect(calls.map(c => c.model)).toEqual(["first", "second"]);
    expect(JSON.stringify(calls)).not.toContain("private");
    expect(publicChildCalls(result)).toEqual([]);
    expect(publicChildCalls(result, join(root, "other.jsonl"))).toEqual([]);
    expect(publicChildCalls({ ...result, usage: { input: 1, cost: .02 } }, parent)).toEqual([]);
    expect(publicChildCalls({ ...result, usage: { input: 10, cost: .03 } }, parent)).toEqual([]);
    const link = join(dir, "linked.jsonl");
    symlinkSync(sessionFile, link);
    expect(publicChildCalls({ ...result, sessionFile: link }, parent)).toEqual([]);
    writeFileSync(sessionFile, rows + "\n{");
    expect(publicChildCalls(result, parent)).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("projects only aggregate child usage and preserves unknown prices", () => {
  expect(publicChildUsage({ model: "p/m", messages: ["private"], usage: {
    cost: .125, input: 30, output: 20, cacheRead: 15, cacheWrite: 5, headers: "private",
  }})).toEqual({ model: "p/m", tokens: 70, usd: .125 });
  expect(publicChildUsage({ usage: { input: 3, cost: 0 } })).toEqual({ tokens: 3, usd: undefined });
  expect(publicChildUsage({ usage: { cost: Infinity, input: -1 } })).toBeUndefined();
  expect(publicChildUsage({})).toBeUndefined();
});

it("only exposes public parts and binds a tool result by its original call id", () => {
  const events = publicChildEvents({ messages: [
    { role: "user", content: [{ type: "text", text: "discard" }] },
    { role: "assistant", content: [
      { type: "thinking", thinking: "discard" },
      { type: "reasoning_summary", text: "Checking the tests" },
      { type: "toolCall", id: "c1", name: "read", arguments: { path: "index.ts", env: "discard" } },
    ] },
    { role: "toolResult", toolCallId: "c1", toolName: "read", isError: true,
      content: [{ type: "image", data: "discard" }, { type: "text", text: "missing" }] },
  ] });
  expect(JSON.stringify(events)).not.toContain("discard");
  expect(events).toHaveLength(3);
  expect(events[2]).toMatchObject({ toolCallId: "c1", isError: true });
});

it("keeps every assistant call across model switches without forwarding private fields", () => {
  const messages = Array.from({ length: 70 }, (_, index) => ({
    role: "assistant", timestamp: 42 + index, provider: "p", model: index ? "b" : "a",
    content: "secret", errorMessage: "secret", stopReason: index ? "stop" : "error",
    usage: { input: 2, output: 4, cacheRead: 8, cacheWrite: 1,
      cost: { total: index ? .03 : 0 }, headers: "secret" },
  }));
  const calls = publicChildCalls({ messages: [...messages, { role: "toolResult", content: "secret" }] });
  expect(calls).toHaveLength(70);
  expect(calls[0]).toMatchObject({ provider: "p", model: "a", stopReason: "error", usd: undefined });
  expect(calls[69]).toMatchObject({ model: "b", input: 2, output: 4, cacheRead: 8, cacheWrite: 1, usd: .03 });
  expect(JSON.stringify(calls)).not.toContain("secret");
});
