import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, sep } from "node:path";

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

// Metering is independent of the bounded public transcript. A model can
// switch between turns and one tool-using execution can have many calls.
// Never send message content, IDs, headers, provider errors or reasoning.
function messageCalls(value: unknown) {
  const child = object(value);
  if (!Array.isArray(child.messages)) return [];
  const count = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
  const calls = [];
  for (const entry of child.messages) {
    const msg = object(entry);
    if (msg.role !== "assistant") continue;
    const u = object(msg.usage);
    const cost = object(u.cost).total;
    calls.push({
      model: text(msg.model, 200) || text(child.model, 200) || undefined,
      provider: text(msg.provider, 100) || undefined,
      timestamp: count(msg.timestamp),
      stopReason: ["stop", "error", "aborted", "toolUse", "length"].includes(String(msg.stopReason))
        ? text(msg.stopReason, 16) : undefined,
      input: count(u.input),
      output: count(u.output),
      cacheRead: count(u.cacheRead),
      cacheWrite: count(u.cacheWrite),
      usd: typeof cost === "number" && Number.isFinite(cost) && cost > 0 ? cost : undefined,
    });
  }
  return calls;
}

// pi-subagents compacts finished foreground results by removing messages.
// Its child sessions live below <parent without .jsonl>/<run>/... . Never
// inspect paths outside this Pi session or accept a partial/resumed ledger.
export function publicChildCalls(value: unknown, parent?: string) {
  const calls = messageCalls(value);
  if (calls.length || !parent || !isAbsolute(parent) || !parent.endsWith(".jsonl")) return calls;
  const child = object(value);
  const file = child.sessionFile ?? child.sessionPath;
  const total = publicChildUsage(child);
  if (!total || typeof file !== "string" || !isAbsolute(file) || !file.endsWith(".jsonl")) return calls;
  let fd: number | undefined;
  try {
    const name = basename(parent, ".jsonl");
    if (!name || name === "." || name === "..") return calls;
    const root = join(realpathSync(dirname(parent)), name);
    const source = realpathSync(file);
    if (!source.startsWith(root + sep) || source !== file) return calls;
    fd = openSync(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const st = fstatSync(fd);
    if (!st.isFile() || st.uid !== process.getuid?.() || st.size > 16 * 1024 * 1024) return calls;
    const bytes = Buffer.alloc(st.size);
    if (readSync(fd, bytes, 0, st.size, 0) !== st.size) return calls;
    const recovered: typeof calls = [];
    for (const line of bytes.toString("utf8").split("\n")) {
      if (!line) continue;
      const row = object(JSON.parse(line));
      if (row.type === "message") {
        recovered.push(...messageCalls({ model: child.model, messages: [row.message] }));
      }
    }
    const tokens = recovered.reduce((n, c) => n + (c.input ?? 0) + (c.output ?? 0) +
      (c.cacheRead ?? 0) + (c.cacheWrite ?? 0), 0);
    const usd = recovered.reduce((n, c) => n + (c.usd ?? 0), 0);
    return tokens === total.tokens && Math.abs(usd - (total.usd ?? 0)) < 1e-8 ? recovered : calls;
  } catch {
    return calls;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
