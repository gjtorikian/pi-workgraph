/**
 * Protocol v1: the versioned execution envelopes pi-workgraph delegates
 * through (README "Protocol channels" — the twelve `workgraph:v1:*`
 * channels; the {@link CH} constants must stay name-for-name identical to
 * that table).
 *
 * One TypeBox schema per channel payload, an envelope base every message
 * extends, and {@link parseMessage}, which validates INCOMING payloads
 * before any handler acts on them (outgoing messages are constructed typed
 * and never re-validated). Every run-scoped message carries the fencing
 * triple — `issueId` + `workflowRunId` + `leaseEpoch` — so a stale result
 * can never land as a durable transition.
 *
 * Schemas are deliberately NON-strict (TypeBox `Type.Object` tolerates
 * extra fields): a newer adapter may attach fields this version ignores.
 * `protocolVersion: Type.Literal(1)` is the hard gate — a v2 message is
 * rejected, never half-understood.
 */
import { StringEnum } from "./schema.ts";
import { type Static, type TSchema, Type } from "typebox";
import { Value } from "typebox/value";
import { WorkflowClass } from "./types.ts";

export const PROTOCOL_VERSION = 1;

/**
 * The twelve protocol-v1 channels. `runProgress` carries advisory executor
 * telemetry; `activity` carries committed coordinator lifecycle changes.
 * Neither channel is used to drive execution decisions.
 */
export const CH = {
  discover: "workgraph:v1:executor:discover",
  offer: "workgraph:v1:executor:offer",
  runRequest: "workgraph:v1:run:request",
  runAccepted: "workgraph:v1:run:accepted",
  runRejected: "workgraph:v1:run:rejected",
  runProgress: "workgraph:v1:run:progress",
  runCompleted: "workgraph:v1:run:completed",
  runCancel: "workgraph:v1:run:cancel",
  runCancelled: "workgraph:v1:run:cancelled",
  runStatusRequest: "workgraph:v1:run:status-request",
  runStatus: "workgraph:v1:run:status",
  activity: "workgraph:v1:activity",
} as const;

export type Channel = (typeof CH)[keyof typeof CH];

// ---------------------------------------------------------------------------
// Envelope
// ---------------------------------------------------------------------------

/** Fields every protocol message carries. */
const envelopeProps = {
  protocolVersion: Type.Literal(PROTOCOL_VERSION),
  /** Unique per message; correlation and idempotency both key off it. */
  messageId: Type.String(),
  /** RFC3339 UTC. */
  occurredAt: Type.String(),
};

export const Envelope = Type.Object(envelopeProps);
export type EnvelopeT = Static<typeof Envelope>;

/** Mint the envelope fields for an OUTGOING message. */
export function newEnvelope(now: () => number = Date.now): EnvelopeT {
  return {
    protocolVersion: PROTOCOL_VERSION,
    messageId: crypto.randomUUID(),
    occurredAt: new Date(now()).toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Shared enums
// ---------------------------------------------------------------------------

/**
 * `planner` is a v1-safe ADDITION to the role enum, not a redefinition: an
 * adapter that never offers it is unaffected, and the coordinator only enters
 * the planning phase when some offer advertises the role (README "The planner
 * tier"). Order is narrative — the lifecycle runs planner → implementer →
 * reviewer, with `revision`/`verifier` as the gate's own sub-roles.
 *
 * `plan_critic` is the same kind of v1-safe addition: an adapter that never
 * offers it is unaffected, because a role is only requested from an executor
 * that advertises it. The one hazard is version skew: a build that validates
 * against the shorter enum rejects a whole offer naming `plan_critic`. Both
 * sides of the protocol ship in this repository, so they upgrade together.
 * It is listed last because it is an advisory sub-step of planning, not a
 * lifecycle stage.
 */
export const ExecutorRole = StringEnum([
  "planner",
  "implementer",
  "reviewer",
  "revision",
  "verifier",
  "finalizer",
  "plan_critic",
]);
export type ExecutorRoleT = Static<typeof ExecutorRole>;

export const IsolationLevel = StringEnum(["none", "worktree", "sandbox"]);
export type IsolationLevelT = Static<typeof IsolationLevel>;

export const RunOutcome = StringEnum(["success", "failure", "blocked"]);
export type RunOutcomeT = Static<typeof RunOutcome>;

// ---------------------------------------------------------------------------
// Discovery
// ---------------------------------------------------------------------------

/** core → adapters: request capability offers. */
export const Discover = Type.Object({ ...envelopeProps });
export type DiscoverT = Static<typeof Discover>;

/**
 * adapter → core: advertise identity and capabilities. The optional
 * profile/capacity/priority fields are protocol-v1 fields whose SELECTION
 * logic lands with the pi-subagents adapter (phase 5) — only `priority`
 * participates in ordering today.
 */
export const ExecutorOffer = Type.Object({
  ...envelopeProps,
  /** messageId of the `discover` broadcast this offer answers. */
  inReplyTo: Type.String(),
  executorId: Type.String(),
  adapterVersion: Type.String(),
  roles: Type.Array(ExecutorRole),
  harness: Type.String(),
  isolation: IsolationLevel,
  supportsCancellation: Type.Boolean(),
  supportsReconciliation: Type.Boolean(),
  // Optional v1 fields — selection logic lands with the pi-subagents adapter (phase 5):
  profileSemantics: Type.Optional(
    StringEnum(["initiating", "named", "executor-defined"]),
  ),
  maxConcurrency: Type.Optional(Type.Number()),
  available: Type.Optional(Type.Boolean()),
  priority: Type.Optional(Type.Number()),
  /**
   * True when the executor can launch a run in the BACKGROUND: the run is
   * accepted on a launch receipt, takes none of the executor's foreground
   * capacity, and its end is still reported as `run:completed`. Absent or
   * false means every run is a foreground run. Only the outcome step
   * (`src/outcome.ts`) asks for one, and it asks only an executor that
   * offers this.
   */
  supportsBackground: Type.Optional(Type.Boolean()),
});
export type ExecutorOfferT = Static<typeof ExecutorOffer>;

// ---------------------------------------------------------------------------
// Run lifecycle
// ---------------------------------------------------------------------------

/**
 * core → adapter: request a run. Addressed to exactly one executor
 * (`executorId` — selection happened before emission); other adapters on
 * the shared bus must ignore requests not addressed to them.
 */
export const RunRequest = Type.Object({
  ...envelopeProps,
  /** The SELECTED executor this request is addressed to. */
  executorId: Type.String(),
  issue: Type.Object({
    id: Type.String(),
    title: Type.String(),
    description: Type.Optional(Type.String()),
    acceptanceCriteria: Type.Optional(Type.String()),
    dependencies: Type.Optional(Type.Array(Type.String())),
    repoRef: Type.Optional(Type.String()),
    /** Per-issue topology hint; absent means the conservative reviewed path. */
    workflowClass: Type.Optional(WorkflowClass),
    /** Judgment strictness, kept separate from workflow topology. */
    riskTier: Type.Optional(StringEnum(["low", "medium", "high"])),
  }),
  workflowRunId: Type.String(),
  leaseEpoch: Type.Number(),
  role: ExecutorRole,
  attempt: Type.Number(),
  /** Caller-supplied instructions for this role, separate from issue content. */
  instructions: Type.Optional(Type.String()),
  workspace: Type.Object({
    /** The commit the work started from; "" when the core recorded none. */
    baseRevision: Type.String(),
    requiresIsolation: Type.Boolean(),
    /** Source checkout; an adapter can retain one worktree for this workflow. */
    repoPath: Type.Optional(Type.String()),
    /** Retained workspace from a previous run of this issue (human follow-up). */
    sourceWorkflowRunId: Type.Optional(Type.String({ minLength: 1 })),
    /**
     * Where the implementer's work lives, as its completion reported it.
     * Set on every request AFTER the implementation (reviewer, revision,
     * finalizer): the role runs in this directory. Absent on planning-time
     * and implementer requests.
     */
    path: Type.Optional(Type.String({ minLength: 1 })),
    /** Tree the work started from; with `tree`, the change is `git diff <baseTree> <tree>`. */
    baseTree: Type.Optional(Type.String({ minLength: 1 })),
    /** Tree of the result under judgment. */
    tree: Type.Optional(Type.String({ minLength: 1 })),
  }),
  outputSchema: Type.Optional(Type.Unknown()),
  /** Prior judgment findings — used from phase 3. */
  priorFindings: Type.Optional(Type.Array(Type.String())),
  /**
   * The accepted plan, attached to the runs DOWNSTREAM of a planner run
   * (implementer, and revisions of that implementation). Optional and
   * v1-safe: absent whenever no planner ran, and an adapter that ignores it
   * behaves exactly as it did before the role existed. Carried as text — the
   * structured {@link PlanT} lives in the plan comment trail; what the
   * executor needs is the prompt-ready rendering.
   */
  plan: Type.Optional(Type.String()),
  /**
   * What the previous run of this role left undone, for the NEXT run to
   * address. Planner: the human's feedback on a rejected plan. Reviewer:
   * the acceptance criteria its last verdict left unanswered. Optional and
   * v1-safe.
   */
  feedback: Type.Optional(Type.String()),
  /**
   * A question an earlier run of this issue parked for a human, with the
   * answer (workgraph_answer_decision). Attached to every later run of the
   * issue so no role re-asks it. Optional and v1-safe.
   */
  decision: Type.Optional(
    Type.Object({ question: Type.String(), answer: Type.String() }),
  ),
  /**
   * Launch the run in the executor's background mode (see
   * `ExecutorOffer.supportsBackground`). Sent only with role `finalizer`,
   * for the outcome step that follows a close: the issue is closed and no
   * lease is held, so `leaseEpoch` is the closed run's last epoch and
   * serves correlation only. `instructions` are the caller's own and must
   * reach the run unchanged; what the core adds travels in a tolerated
   * extra field, `outcomeReport`. Optional and v1-safe, but validated once
   * present: a value that is not a boolean fails the whole request.
   */
  background: Type.Optional(Type.Boolean()),
});
export type RunRequestT = Static<typeof RunRequest>;

/** adapter → core: bind the workflow request to an executor run. */
export const RunAccepted = Type.Object({
  ...envelopeProps,
  /** messageId of the `run:request` this accepts. */
  inReplyTo: Type.String(),
  workflowRunId: Type.String(),
  executionId: Type.String(),
  issueId: Type.String(),
  leaseEpoch: Type.Number(),
  executorId: Type.String(),
  /** Advisory executor state. Acceptance alone does not mean work started. */
  executionState: Type.Optional(
    Type.Union([Type.Literal("queued"), Type.Literal("starting")]),
  ),
  queuePosition: Type.Optional(Type.Integer({ minimum: 1 })),
});
export type RunAcceptedT = Static<typeof RunAccepted>;

/** adapter → core: reject before starting, with a stable reason code. */
export const RunRejected = Type.Object({
  ...envelopeProps,
  /** messageId of the `run:request` this rejects. */
  inReplyTo: Type.String(),
  workflowRunId: Type.String(),
  issueId: Type.String(),
  leaseEpoch: Type.Number(),
  executorId: Type.String(),
  reason: Type.String(),
  /** False when another claim cannot repair the refusal. Omitted means retry. */
  retryable: Type.Optional(Type.Boolean()),
});
export type RunRejectedT = Static<typeof RunRejected>;

/** adapter → core: advisory progress; never a durable transition by itself. */
export const RunProgress = Type.Object({
  ...envelopeProps,
  workflowRunId: Type.String(),
  executionId: Type.String(),
  issueId: Type.String(),
  leaseEpoch: Type.Number(),
  note: Type.Optional(Type.String()),
  /** Display-only telemetry; never execution or acceptance evidence. */
  role: Type.Optional(ExecutorRole),
  model: Type.Optional(Type.String()),
  output: Type.Optional(Type.Array(Type.String())),
  executionState: Type.Optional(
    Type.Union([
      Type.Literal("queued"),
      Type.Literal("starting"),
      Type.Literal("working"),
    ]),
  ),
  queuePosition: Type.Optional(Type.Integer({ minimum: 1 })),
});
export type RunProgressT = Static<typeof RunProgress>;

/**
 * adapter → core: structured result, artifacts, evidence, provenance —
 * plus the full fencing triple the coordinator re-validates against the store.
 */
export const RunCompleted = Type.Object({
  ...envelopeProps,
  workflowRunId: Type.String(),
  executionId: Type.String(),
  issueId: Type.String(),
  leaseEpoch: Type.Number(),
  outcome: RunOutcome,
  /** Executor failed before producing a child result; no artifact to judge. */
  executionError: Type.Optional(Type.String()),
  /** Explicit human input request; bypass judgment and revision budgets. */
  decisionQuestion: Type.Optional(
    Type.String({ minLength: 1, maxLength: 20000 }),
  ),
  /** A detached child still exists. Cancellation must be confirmed before resuming. */
  workerPending: Type.Optional(Type.Boolean()),
  /** Changed files / patch refs. */
  artifacts: Type.Array(Type.String()),
  evidence: Type.Array(Type.String()),
  provenance: Type.Object({
    harness: Type.String(),
    profile: Type.Optional(Type.String()),
    model: Type.Optional(Type.String()),
    provider: Type.Optional(Type.String()),
    /**
     * The context the run was launched in, as the adapter knows it: `fresh`
     * for a run that started with no memory of earlier runs of the issue.
     * Recorded on a review's verdict record; no policy reads it. Optional
     * and v1-safe, but VALIDATED when present: a `context` that is not a
     * string fails the whole message.
     */
    context: Type.Optional(Type.String()),
  }),
  /**
   * Where the work is. An implementer reports the directory it wrote in, so
   * the core can snapshot it and send every later role there; an isolated
   * executor adds the revision its workspace was cut from. Optional and
   * v1-safe, but VALIDATED when present: a `workspace` without a non-empty
   * string `path` fails the whole message.
   */
  workspace: Type.Optional(
    Type.Object({
      path: Type.String({ minLength: 1 }),
      baseRevision: Type.Optional(Type.String()),
    }),
  ),
});
export type RunCompletedT = Static<typeof RunCompleted>;

/**
 * core → adapter: interrupt a run. `executionId` (optional, v1-safe
 * addition — phase 4) names the RECORDED execution being cancelled so a
 * reordered `run:cancelled` arriving after a NEW run started correlates to
 * the old execution and has no effect on the new one.
 */
export const RunCancel = Type.Object({
  ...envelopeProps,
  workflowRunId: Type.String(),
  issueId: Type.String(),
  executionId: Type.Optional(Type.String()),
  reason: Type.Optional(Type.String()),
});
export type RunCancelT = Static<typeof RunCancel>;

/** adapter → core: acknowledge cancellation. */
export const RunCancelled = Type.Object({
  ...envelopeProps,
  workflowRunId: Type.String(),
  issueId: Type.String(),
  executionId: Type.Optional(Type.String()),
});
export type RunCancelledT = Static<typeof RunCancelled>;

/**
 * core → adapter: reconcile a persisted active run after restart (phase 4).
 * `executorId`/`executionId` are optional, v1-safe additions: the request is
 * addressed to the RECORDED executor (adapters must ignore requests not
 * addressed to them — the `RunRequest.executorId` precedent) about the
 * RECORDED execution.
 */
export const RunStatusRequest = Type.Object({
  ...envelopeProps,
  workflowRunId: Type.String(),
  issueId: Type.String(),
  executorId: Type.Optional(Type.String()),
  executionId: Type.Optional(Type.String()),
});
export type RunStatusRequestT = Static<typeof RunStatusRequest>;

/**
 * adapter → core: report active, terminal, missing, or unreachable
 * (phase 4). Optional v1-safe additions: `inReplyTo` correlates to the
 * status request's messageId (fall back to workflowRunId when absent);
 * `completion` carries the terminal result inline so a
 * terminal-during-downtime outcome can flow through the coordinator's
 * normal fenced completion handler — one code path, tested once. A
 * `terminal` answer WITHOUT a completion cannot be applied (RunStatus has
 * no other result payload) and is abandoned to the TTL sweep.
 */
export const RunStatus = Type.Object({
  ...envelopeProps,
  workflowRunId: Type.String(),
  issueId: Type.String(),
  status: StringEnum(["active", "terminal", "missing", "unreachable"]),
  inReplyTo: Type.Optional(Type.String()),
  executionId: Type.Optional(Type.String()),
  completion: Type.Optional(RunCompleted),
});
export type RunStatusT = Static<typeof RunStatus>;

/**
 * core → observers: canonical lifecycle changes for UI/presence (phase 5).
 * Emitted strictly POST-COMMIT (after the corresponding store writes resolved)
 * from the coordinator's transition/escalation/close choke points; nothing
 * in-core subscribes. The optional fields are v1-safe additions for
 * presence/kanban overlays:
 *  - `kind`: what changed — `claim`, `transition`, `verdict`, `escalation`,
 *    or `close` (a string, not an enum, so observers tolerate growth);
 *  - `workflowRunId`/`actor`: correlation and attribution;
 *  - `summary`: one human-readable line (e.g. the compact verdict summary).
 *
 * COVERAGE GAP BY DESIGN: only coordinator-owned canonical changes emit
 * activity. The expiry sweep's reclaim/phase-reset and recovery's
 * re-adopt/abandon paths do not — observers needing those must read the
 * audit trail (README "Optional executor" notes the gap).
 */
export const Activity = Type.Object({
  ...envelopeProps,
  issueId: Type.String(),
  phase: Type.String(),
  note: Type.Optional(Type.String()),
  kind: Type.Optional(Type.String()),
  workflowRunId: Type.Optional(Type.String()),
  actor: Type.Optional(Type.String()),
  summary: Type.Optional(Type.String()),
});
export type ActivityT = Static<typeof Activity>;

// ---------------------------------------------------------------------------
// pi-subagents adapter version gate (phase 5)
// ---------------------------------------------------------------------------

/**
 * Version-gate constants for the OPTIONAL pi-subagents bridge
 * (`src/adapters/pi-subagents.ts`). They live HERE deliberately: protocol.ts
 * is the single frozen-vocabulary module, and the gate is part of the
 * bridge's public contract (the spec's file table names this placement).
 *
 * Upstream's event names are NOT a declared public API and upstream
 * advertises no version on its bus (verified: zero handshake/version events
 * anywhere in pi-subagents @ commit 3fc6b6b) — so the bridge probes the
 * INSTALLED package's package.json (a filesystem read, never an import).
 * By default any installed version bridges; an explicit
 * `subagentsExecutor.versionRange` (`major.minor` prefix: `"0.34"` accepts
 * every `0.34.x` patch and nothing else) restores strict gating. The
 * constant below records the last contract-verified upstream line.
 *
 * Re-verified against pi-subagents 0.34.8: event names, request parameters,
 * response shape, structured output, progress, and cancellation are intact.
 */
export const SUBAGENTS_PACKAGE_NAME = "pi-subagents";
export const SUBAGENTS_SUPPORTED_VERSION_RANGE = "0.34";

/**
 * The upstream `major.minor` lines whose BACKGROUND launch the bridge has
 * verified by reading the published source (never by running it): an async
 * request answers with a launch receipt carrying the run's id, the end of
 * that run is announced as `subagent:async-complete` with the same id, and
 * an async launch does not take the foreground lock. The bridge offers
 * `supportsBackground` only on one of these lines. 0.34 is absent on
 * purpose: there an async launch goes through the same single-dispatch
 * guard as a foreground call, so one sent while a foreground run is in
 * flight is refused as a duplicate.
 */
export const SUBAGENTS_BACKGROUND_VERSION_LINES: readonly string[] = [
  "0.41",
  "0.89",
];

/** True when `version` is on a line whose background launch was verified. */
export function subagentsSupportsBackground(version: string): boolean {
  return SUBAGENTS_BACKGROUND_VERSION_LINES.some((line) =>
    subagentsVersionInRange(version, line),
  );
}

/** True when `version` (e.g. "0.34.8") falls inside a `major.minor` prefix range. */
export function subagentsVersionInRange(
  version: string,
  range: string = SUBAGENTS_SUPPORTED_VERSION_RANGE,
): boolean {
  return version === range || version.startsWith(`${range}.`);
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

/** Thrown when an incoming payload fails schema validation. */
export class ProtocolError extends Error {
  readonly channel: string;
  readonly detail: string;

  constructor(channel: string, detail: string) {
    super(`Invalid message on ${channel}: ${detail}`);
    this.name = "ProtocolError";
    this.channel = channel;
    this.detail = detail;
  }
}

/**
 * Validate an INCOMING payload against its channel schema. Returns the
 * typed message or throws {@link ProtocolError} with the channel and the
 * first few validation failures. Handlers must parse before acting — a
 * malformed message causes zero state change.
 */
export function parseMessage<T extends TSchema>(
  channel: string,
  schema: T,
  raw: unknown,
): Static<T> {
  if (Value.Check(schema, raw)) return raw as Static<T>;
  const detail = [...Value.Errors(schema, raw)]
    .slice(0, 3)
    .map((e) => `${e.instancePath || "/"} ${e.message}`)
    .join("; ");
  throw new ProtocolError(channel, detail || "schema mismatch");
}

// ---------------------------------------------------------------------------
// Handler idempotency
// ---------------------------------------------------------------------------

/**
 * Bounded seen-set over message ids: the first half of the terminal-handler
 * idempotency contract (the second half is the current-phase check the
 * handler applies to its own state). Duplicate, late, and reordered
 * deliveries are all safe: a duplicate id is recognized regardless of
 * arrival order, and distinct ids are never conflated.
 */
export class SeenMessages {
  private readonly ids = new Set<string>();
  private readonly capacity: number;

  constructor(capacity = 4096) {
    this.capacity = capacity;
  }

  /** True if this id was already seen; records it otherwise (bounded FIFO). */
  seen(messageId: string): boolean {
    if (this.ids.has(messageId)) return true;
    this.ids.add(messageId);
    if (this.ids.size > this.capacity) {
      const oldest = this.ids.values().next().value;
      if (oldest !== undefined) this.ids.delete(oldest);
    }
    return false;
  }
}
