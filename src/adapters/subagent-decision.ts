import { closeSync, fstatSync, openSync, readSync } from "node:fs";

/** The limit of `decisionQuestion` in the protocol. */
const MAX_QUESTION_CHARS = 20_000;

/**
 * The reasons of `contact_supervisor` that stop the worker until a person
 * answers. A `progress_update` expects no answer.
 */
const ASKS = new Set(["need_decision", "interview_request"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** The first of these values that is text, or "". */
function firstText(...values: unknown[]): string {
  for (const value of values) if (text(value)) return text(value);
  return "";
}

/** One interview question as one line, or "" when it cannot be read. */
function promptText(entry: unknown): string {
  if (!isRecord(entry)) return text(entry);
  const prompt = firstText(
    entry.prompt,
    entry.question,
    entry.text,
    entry.label,
  );
  const choices = entry.options ?? entry.choices;
  if (!prompt || choices === undefined) return prompt;
  if (!Array.isArray(choices)) return "";
  const labels = choices.map((choice) =>
    isRecord(choice) ? firstText(choice.label, choice.value) : text(choice),
  );
  if (labels.some((label) => !label)) return "";
  return labels.length ? `${prompt} (choices: ${labels.join("; ")})` : prompt;
}

/**
 * The interview of a request as text that a person can answer.
 *
 * pi-subagents gives `interview` no schema. Its instructions show
 * `{ title, questions }`, so that shape becomes a numbered list. Any other
 * shape is shown as it was sent: a question that is not shown gets no answer.
 */
function interviewText(interview: unknown): string {
  if (!isRecord(interview) && !Array.isArray(interview)) return text(interview);
  const entries = Array.isArray(interview) ? interview : interview.questions;
  if (Array.isArray(entries)) {
    const prompts = entries.map(promptText);
    if (prompts.every(Boolean))
      return [
        Array.isArray(interview) ? "" : text(interview.title),
        prompts.map((prompt, index) => `${index + 1}. ${prompt}`).join("\n"),
      ]
        .filter(Boolean)
        .join("\n\n");
  }
  const sent = JSON.stringify(interview, null, 2);
  return sent === "{}" || sent === "[]"
    ? ""
    : ["```json", sent, "```"].join("\n");
}

/** The text of a request that waits for an answer, or "" when it has none. */
function requestText(args: unknown): string {
  if (
    !isRecord(args) ||
    typeof args.reason !== "string" ||
    !ASKS.has(args.reason)
  )
    return "";
  return [text(args.message), interviewText(args.interview)]
    .filter(Boolean)
    .join("\n\n")
    .slice(0, MAX_QUESTION_CHARS);
}

/**
 * The question of the last request that waits for an answer.
 *
 * Read only visible supervisor tool arguments, never assistant reasoning.
 */
export function supervisorQuestion(artifactPaths: unknown): string {
  const fallback =
    "The worker paused for a supervisor decision. Review its Activity and describe how it should proceed.";
  if (!artifactPaths || typeof artifactPaths !== "object") return fallback;
  const path = Object.values(artifactPaths).find(
    (p) => typeof p === "string" && p.endsWith("_transcript.jsonl"),
  );
  if (typeof path !== "string") return fallback;
  let fd: number | undefined;
  try {
    fd = openSync(path, "r");
    const stat = fstatSync(fd);
    if (!stat.isFile()) return fallback;
    const start = Math.max(0, stat.size - 1_048_576);
    const buffer = Buffer.alloc(stat.size - start);
    readSync(fd, buffer, 0, buffer.length, start);
    const lines = buffer.toString("utf8").split("\n");
    if (start) lines.shift();
    let question = fallback;
    for (const line of lines) {
      try {
        const record = JSON.parse(line);
        const args =
          record.toolName === "contact_supervisor"
            ? record.argsPayload
            : undefined;
        const calls = Array.isArray(record.message?.content)
          ? record.message.content
              .filter(
                (c: { type?: string; name?: string }) =>
                  c.type === "toolCall" && c.name === "contact_supervisor",
              )
              .map((c: { arguments?: unknown }) => c.arguments)
          : [];
        for (const raw of [args, ...calls]) {
          const asked = requestText(
            typeof raw === "string" ? JSON.parse(raw) : raw,
          );
          if (asked) question = asked;
        }
      } catch {
        /* An incomplete or malformed transcript line is not a request. */
      }
    }
    return question;
  } catch {
    return fallback;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
