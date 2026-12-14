import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { supervisorQuestion } from "../src/adapters/subagent-decision.ts";

it("recovers the latest explicit question without exposing reasoning or tool replies", () => {
  const dir = mkdtempSync(join(tmpdir(), "decision-"));
  const path = join(dir, "worker_0_transcript.jsonl");
  try {
    writeFileSync(
      path,
      [
        {
          recordType: "tool_start",
          toolName: "contact_supervisor",
          argsPayload: JSON.stringify({
            reason: "need_decision",
            message: "Keep compatibility?",
          }),
        },
        {
          message: {
            content: [
              { type: "thinking", thinking: "private reasoning" },
              {
                type: "toolCall",
                name: "contact_supervisor",
                arguments: {
                  reason: "need_decision",
                  message: "Allow a breaking change?",
                },
              },
            ],
          },
        },
        {
          role: "toolResult",
          toolName: "contact_supervisor",
          text: "unrelated reply",
        },
        {
          toolName: "contact_supervisor",
          argsPayload: JSON.stringify({
            reason: "progress_update",
            message: "No decision here",
          }),
        },
      ]
        .map((r) => JSON.stringify(r))
        .join("\n") + '\n{"partial":',
    );
    expect(supervisorQuestion({ transcriptPath: path })).toBe(
      "Allow a breaking change?",
    );
    expect(
      supervisorQuestion({
        transcriptPath: "/missing/worker_0_transcript.jsonl",
      }),
    ).toContain("paused");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** The question that a transcript of these records gives. */
function questionFrom(records: unknown[]): string {
  const dir = mkdtempSync(join(tmpdir(), "decision-"));
  const path = join(dir, "worker_0_transcript.jsonl");
  try {
    writeFileSync(path, records.map((r) => JSON.stringify(r)).join("\n"));
    return supervisorQuestion({ transcriptPath: path });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** One `contact_supervisor` call, as the assistant message records it. */
function call(args: unknown): unknown {
  return {
    message: {
      content: [
        { type: "toolCall", name: "contact_supervisor", arguments: args },
      ],
    },
  };
}

// A planner that could not open a Slack link asked with this reason, and the
// card showed only the fallback text.
it("reads an interview request, which also stops the worker for an answer", () => {
  const args = {
    reason: "interview_request",
    message: "I cannot open Slack. I need the content of the thread.",
    interview: {
      title: "Context for the issue",
      questions: [
        {
          id: "feature",
          prompt: "What does the thread ask to add?",
          type: "text",
        },
        {
          id: "placement",
          question: "Root SDK or a package?",
          type: "choice",
          options: ["src/", { label: "packages/" }],
        },
        "Is there a deadline?",
      ],
    },
  };
  const expected = [
    "I cannot open Slack. I need the content of the thread.",
    "",
    "Context for the issue",
    "",
    "1. What does the thread ask to add?",
    "2. Root SDK or a package? (choices: src/; packages/)",
    "3. Is there a deadline?",
  ].join("\n");
  expect(questionFrom([call(args)])).toBe(expected);
  // The tool record holds the same arguments as pretty JSON text.
  expect(
    questionFrom([
      {
        recordType: "tool_start",
        toolName: "contact_supervisor",
        argsPayload: JSON.stringify(args, null, 2),
      },
    ]),
  ).toBe(expected);
});

it("reads an interview request that has no message", () => {
  expect(
    questionFrom([
      call({
        reason: "interview_request",
        interview: { questions: [{ prompt: "Which region?" }] },
      }),
    ]),
  ).toBe("1. Which region?");
});

it("shows an interview of an unknown shape as it was sent", () => {
  const question = questionFrom([
    call({
      reason: "interview_request",
      message: "I need two values.",
      interview: { fields: [{ ask: "Which region?" }] },
    }),
  ]);
  expect(question).toContain("I need two values.");
  expect(question).toContain('"ask": "Which region?"');
  // One question that cannot be read must not hide the others.
  expect(
    questionFrom([
      call({
        reason: "interview_request",
        interview: {
          questions: [{ prompt: "Which region?" }, { ask: "Which tier?" }],
        },
      }),
    ]),
  ).toContain('"ask": "Which tier?"');
});

it("keeps the last request that has a question", () => {
  expect(
    questionFrom([
      call({ reason: "need_decision", message: "Keep compatibility?" }),
      call({
        reason: "interview_request",
        interview: { questions: ["Which region?"] },
      }),
      // No text to show: the question before stays.
      call({ reason: "interview_request" }),
      call({ reason: "interview_request", interview: { questions: [] } }),
      call({ reason: "progress_update", message: "No decision here" }),
    ]),
  ).toBe("1. Which region?");
});

it("keeps the question in the limit of the protocol", () => {
  const question = questionFrom([
    call({
      reason: "interview_request",
      message: "m".repeat(19_990),
      interview: { questions: ["Which region?"] },
    }),
  ]);
  expect(question).toHaveLength(20_000);
});
