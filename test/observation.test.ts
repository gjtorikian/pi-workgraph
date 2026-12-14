import { expect, it } from "vitest";
import { publicChildEvents } from "../src/adapters/observation.ts";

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
