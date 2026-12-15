// A deliberately narrow projection of pi-subagents result.messages.
// A tool result may also contain images, provider metadata and raw model
// reasoning. Never forward the upstream object itself to an observer.
function text(value: unknown, limit = 512): string {
  return typeof value === "string" ? value.slice(0, limit) : "";
}

type Item = Record<string, unknown>;
function object(value: unknown): Item {
  return value && typeof value === "object" ? value as Item : {};
}

// SingleResult.usage covers the whole child, including messages older than
// the bounded public preview. Forward the aggregate once per execution.
export function publicChildUsage(value: unknown) {
  const child = object(value);
  const usage = object(child.usage);
  const count = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : 0;
  const tokens = count(usage.input) + count(usage.output) + count(usage.cacheRead) + count(usage.cacheWrite);
  // Upstream also uses zero when the provider supplies no price.
  const usd = typeof usage.cost === "number" && Number.isFinite(usage.cost) && usage.cost > 0 ? usage.cost : undefined;
  if (!usd && !tokens) return;
  return { model: text(child.model, 200) || undefined, tokens, usd };
}

export function publicChildEvents(value: unknown) {
  const messages = object(value).messages;
  if (!Array.isArray(messages)) return [];
  const events: Item[] = [];
  for (const msg of messages.slice(-64)) {
    const { role, content, timestamp, toolCallId, toolName, isError } = object(msg);
    if (!Array.isArray(content)) continue;
    const time = typeof timestamp === "number" ? timestamp : undefined;
    if (role === "toolResult" && text(toolCallId)) {
      const output = content.filter((part) => object(part).type === "text")
        .map((part) => text(object(part).text, 1024)).join("\n").slice(0, 2048);
      events.push({ role, timestamp: time, toolCallId: text(toolCallId), toolName: text(toolName),
        isError: isError === true, content: [{ type: "text", text: output }] });
    }
    if (role === "assistant") {
      for (const item of content.slice(0, 64)) {
        const part = object(item);
        if (part.type === "toolCall" && text(part.id)) {
          const args = object(part.arguments);
          const preview = { command: text(args.command), path: text(args.path), query: text(args.query) };
          events.push({ role, timestamp: time, content: [{ type: part.type, id: text(part.id),
            name: text(part.name), arguments: preview }] });
        } else if (part.type === "text" || part.type === "reasoning_summary") {
          events.push({ role, timestamp: time, content: [{ type: part.type, text: text(part.text, 2048) }] });
        }
      }
    }
  }
  return events.slice(-96);
}
