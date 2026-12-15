import { expect, it } from "vitest";
import { publicChildEvents, publicChildUsage } from "../src/adapters/observation.ts";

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
