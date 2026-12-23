/**
 * The OPTIONAL pi-subagents bridge (spec-phase-5): a config-gated,
 * version-gated translator between the workgraph executor protocol and the
 * pi-subagents slash bridge — communicating EXCLUSIVELY by event names. It
 * imports ZERO pi-subagents code, and this package declares no pi-subagents
 * entry in any dependency block (the CI dep-check enforces it). Upstream
 * event names are not a declared public API, so the adapter ships
 * EXPERIMENTAL and bridges any installed upstream version by default — an
 * explicit `versionRange` config restores strict gating (see below).
 *
 * Two contract rules this module owns:
 *  - UNCONFIGURED = NOT REGISTERED. index.ts never calls
 *    {@link registerPiSubagentsExecutor} when `subagentsExecutor` is
 *    absent/disabled, AND this function re-checks the config itself before
 *    subscribing to anything — an unconfigured extension answers discovery
 *    with no subagents offer and leaves ZERO subscription side effects.
 *  - SELF-ACCEPTANCE IS NEVER JUDGMENT (invariant 6). An upstream
 *    `acceptance` ledger on a response is parent-controlled self-review —
 *    upstream's own guidelines say so verbatim ("acceptance … is not
 *    independent review", extension/index.ts:397-398 @ 3fc6b6b). The bridge
 *    maps it to implementation-completion evidence at most; a reviewer
 *    verdict is emitted ONLY from a separately launched reviewer run's
 *    structured output.
 *
 * UPSTREAM-PR CANDIDATES (recorded, not acted on — spec rollout row):
 *  1. A version/capabilities handshake event. Upstream advertises no
 *     version anywhere on its bus (verified @ 3fc6b6b — the intercom
 *     identity response carries only a sessionId), so the gate below must
 *     probe the installed package.json instead of validating an advertised
 *     version.
 *  2. Adopting the generic workgraph protocol upstream (the refactor plan's
 *     standing proposal) so this bridge becomes a thin rename layer.
 *  3. Explicit provider + model provenance on responses:
 *     `SingleResult.model` is a bare string and `modelAttempts` proves the
 *     effective model can differ from the requested one — see
 *     {@link splitProvider}.
 */
import { publicChildCalls, publicChildEvents, publicChildUsage } from "./observation.ts";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type {
  SubagentsExecutorConfig,
  SubagentsRoleRoutes,
  WorkgraphConfig,
} from "../config.ts";
import { MAX_RENDER_CHARS, MAX_STEPS, MAX_TARGETS } from "../plan.ts";
import { implementationTimeoutMs } from "../implementation-timeout.ts";
import { tierFor } from "../tiers.ts";
import {
  CH,
  newEnvelope,
  parseMessage,
  Discover,
  RunCancel,
  RunRequest,
  SUBAGENTS_PACKAGE_NAME,
  subagentsSupportsBackground,
  subagentsVersionInRange,
  type ExecutorOfferT,
  type ExecutorRoleT,
  type RunCompletedT,
  type RunOutcomeT,
  type RunRequestT,
} from "../protocol.ts";
import { DEFAULT_WORKFLOW_CLASS, type WorkflowClassT } from "../types.ts";
import { ISSUE_HALT_EVENT, issueHaltNotice, renderDecision } from "../issue-control.ts";
import {
  WorkspaceConflict,
  workflowWorkspace,
  type WorkflowWorkspace,
} from "./workspace.ts";
import { supervisorQuestion } from "./subagent-decision.ts";

export const PI_SUBAGENTS_EXECUTOR_ID = "pi-subagents";
export const PI_SUBAGENTS_ADAPTER_VERSION = "0.1.0";

/** Pi's child runtime may inherit ambient extensions. It must not start a
 * second workgraph scheduler while executing a role for its parent. */
export function isPiSubagentProcess(env = process.env): boolean {
  return !!env.PI_SUBAGENT_RUN_ID;
}

/**
 * Upstream event names and shapes re-verified against pi-subagents 0.34.8.
 * EVENT NAMES ONLY — never import from the package;
 * `test/helpers/fake-subagents.ts` fakes this exact surface.
 *
 * BACKGROUND LAUNCH, verified by reading the published source of 0.41.0 and
 * 0.89.1 (read, never executed), and offered only on those lines
 * (`SUBAGENTS_BACKGROUND_VERSION_LINES` in `src/protocol.ts`):
 *  (a) a `subagent:slash:request` with `async: true` and no `foregroundOnly`
 *      emits `started` and then answers on `subagent:slash:response` with a
 *      launch RECEIPT: `details: { mode: "single", runId, results: [],
 *      asyncId, asyncDir, … }`, where `asyncId` equals `runId`
 *      (runs/background/async-execution, 0.41.0 line 1549);
 *  (b) the end of that run is `subagent:async-complete`, carrying the result
 *      file plus `runId`: `{ id, runId, success, state, results[] }`
 *      (runs/background/result-watcher). It is emitted only in the session
 *      that launched the run, so after a restart it never arrives;
 *  (c) an async launch skips the session-wide `subagentInProgress` latch
 *      that serializes foreground calls (runs/foreground/subagent-executor,
 *      0.41.0 lines 5199-5208).
 * 0.34.0 was read as well and fails (c): there every non-management call,
 * async included, takes the single-dispatch guard for the length of the
 * launch, so a background launch sent while a foreground run is in flight
 * is refused as a duplicate. The bridge offers no background launch there.
 * A `worktree` parameter of any value is rejected by 0.41+ before `started`,
 * so a background launch never sends one. An async launch honors
 * `timeoutMs`.
 */
export const UPSTREAM_EVENTS = {
  /** `{requestId, params}` → runs `executor.execute` (slash-bridge.ts:74-158). */
  request: "subagent:slash:request",
  /** `{requestId}` — emitted after the cancel-pending check (slash-bridge.ts:114). */
  started: "subagent:slash:started",
  /** `{requestId, progress?, currentTool?, toolCount?}` (slash-bridge.ts:124-130). */
  update: "subagent:slash:update",
  /** `{requestId, result, isError, errorText?}` (slash-bridge.ts:135-154). */
  response: "subagent:slash:response",
  /**
   * `{requestId}` — aborts an in-flight run; an UNKNOWN requestId parks in
   * `pendingCancels` and is never acknowledged (slash-bridge.ts:62-72),
   * which is why the bridge answers unknown-run cancels itself.
   */
  cancel: "subagent:slash:cancel",
  /** Detached child process has exited (verified against pi-subagents 0.41). */
  foregroundComplete: "subagent:foreground-complete",
  /**
   * `{id, runId, success, state, results[]}` — a background (async) run has
   * ended; `runId` is the `asyncId` of its launch receipt. Verified against
   * pi-subagents 0.41.0 and 0.89.1 (see the comment above).
   */
  asyncComplete: "subagent:async-complete",
} as const;

/**
 * Explicit role mapping (spec key decision). Upstream launches are named
 * agent profiles (`profileSemantics: "named"`); implementer/revision runs
 * request a worktree-isolated fresh worker; reviewer runs are SEPARATE
 * fresh launches carrying the structured-verdict output schema — never a
 * finalization pass on the implementer's own run. Planner runs use the
 * upstream `planner` profile and structured output. Plan-critic runs use
 * the upstream `reviewer` profile by default and carry the plan-critique
 * output schema; they judge a PLAN, never an implementation. `verifier` is
 * deliberately unmapped (and not offered).
 */
export const ROLE_MAP: Partial<
  Record<ExecutorRoleT, { agent: string; worktree: boolean }>
> = {
  planner: { agent: "planner", worktree: false },
  implementer: { agent: "worker", worktree: true },
  revision: { agent: "worker", worktree: true },
  reviewer: { agent: "reviewer", worktree: false },
  finalizer: { agent: "worker", worktree: false },
  plan_critic: { agent: "reviewer", worktree: false },
};

export const PI_SUBAGENTS_ROLES: ExecutorRoleT[] = [
  "planner",
  "implementer",
  "reviewer",
  "revision",
  "plan_critic",
];

/** Resolve a named upstream profile without coupling the core to model IDs. */
export function resolveSubagentAgent(
  config: SubagentsExecutorConfig,
  workflowClass: WorkflowClassT,
  role: ExecutorRoleT,
): string | undefined {
  return (
    config.routes?.[workflowClass]?.[role as keyof SubagentsRoleRoutes] ??
    ROLE_MAP[role]?.agent
  );
}

/**
 * Accepted FOREGROUND runs, including queued work. Upstream foreground calls
 * are serial. A background run (the outcome step) is not one of them: it
 * takes no foreground slot upstream and is not counted here.
 */
export const PI_SUBAGENTS_MAX_CONCURRENCY = 4;

/** How long a background outcome step may run upstream when none is configured (2 h). */
export const PI_SUBAGENTS_BACKGROUND_TIMEOUT_MS = 7_200_000;

/**
 * Deliberately above in-session's implicit 0: an operator who opted into
 * the subagents executor prefers isolated background workers over the chat
 * session for implementer selection (the two-executor determinism test
 * pins this choice).
 */
export const PI_SUBAGENTS_PRIORITY = 10;

export interface PiSubagentsDeps {
  /** Session path supplied by Pi itself, never by a worker. */
  parentSession?: () => string | undefined;
  /** Effective config; resolved lazily (flags are not readable at load). */
  getConfig: () => WorkgraphConfig;
  /** Clock injection for tests (default Date.now). */
  now?: () => number;
  /**
   * Probe the INSTALLED upstream package version WITHOUT importing any of
   * its code — the default reads pi-subagents/package.json off the
   * filesystem (resolved from this module, then walking node_modules up
   * from the working directory). Injectable so tests fake versions.
   */
  probeVersion?: () => string | undefined;
  /** Warning sink (default console.error). */
  warn?: (message: string) => void;
}

/** Handle returned by {@link registerPiSubagentsExecutor}. */
export interface PiSubagentsController {
  /** True when the bridge actually registered (configured + version-gated). */
  active(): boolean;
  /** Number of live bridged foreground runs, queued ones included (tests). */
  activeRunCount(): number;
  /** Number of live background runs: launched, or awaiting their receipt (tests). */
  backgroundRunCount(): number;
  /** Unsubscribe every event-bus handler (tests). */
  teardown(): void;
}

/**
 * Default version probe: a package.json READ, not an import — the smoke
 * test's "probe, not import" rule blesses exactly this mechanism.
 */
export function defaultProbeVersion(): string | undefined {
  const read = (path: string): string | undefined => {
    try {
      const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
      const version = (parsed as { version?: unknown } | null)?.version;
      return typeof version === "string" ? version : undefined;
    } catch {
      return undefined;
    }
  };
  try {
    const require = createRequire(import.meta.url);
    const resolved = require.resolve(`${SUBAGENTS_PACKAGE_NAME}/package.json`);
    const version = read(resolved);
    if (version !== undefined) return version;
  } catch {
    // not resolvable from here — fall through to the pi package store
  }
  // Pi installs `npm:` packages under `<config dir>/npm/node_modules`, which
  // node resolution from a git-installed extension never visits — probe it
  // directly (PI_CODING_AGENT_DIR is pi's documented config-dir override).
  const agentDir =
    process.env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".pi", "agent");
  const fromStore = read(
    join(
      agentDir,
      "npm",
      "node_modules",
      SUBAGENTS_PACKAGE_NAME,
      "package.json",
    ),
  );
  if (fromStore !== undefined) return fromStore;
  let dir = process.cwd();
  for (;;) {
    const version = read(
      join(dir, "node_modules", SUBAGENTS_PACKAGE_NAME, "package.json"),
    );
    if (version !== undefined) return version;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** One bridged run: the requestId ↔ executionId mapping is OURS — upstream
 *  slash events carry no executionId, so the bridge mints one and keeps the
 *  correlation for update/response/cancel routing. */
/**
 * Where a bridged run works: the retained worktree's whole manifest for a
 * run that resolved one, or only the path for a role sent to a directory
 * the request named. Either way the completion reports it as `workspace`.
 */
type BridgedWorkspace = WorkflowWorkspace | { path: string };

interface BridgedRun {
  detached?: { runId?: string; question: string };
  /**
   * Set on a BACKGROUND run (the outcome step). It is kept apart from the
   * foreground runs: it is never queued, never the submitted foreground
   * run, and takes none of the four accepted-run slots. `asyncId` is the
   * upstream run id from the launch receipt, unset until that arrives; the
   * run's end is the `subagent:async-complete` event carrying it.
   */
  background?: { asyncId?: string };
  workspace?: BridgedWorkspace;
  requestId: string;
  workflowRunId: string;
  executionId: string;
  issueId: string;
  leaseEpoch: number;
  role: ExecutorRoleT;
  /** A reviewer run asked to recheck blockers, not to review: its
   *  structured output is a recheck answer and rides the completion as
   *  `recheck`, never as `verdict`. */
  recheck: boolean;
  /** messageId of the `run:request` (inReplyTo on accepted/rejected). */
  requestMessageId: string;
  /** Accepted by our queue or by upstream's started event (a background
   *  run: by its launch receipt). */
  accepted: boolean;
  /** The request has been forwarded upstream. */
  submitted: boolean;
  params: Record<string, unknown>;
  /** Upstream emitted `started`. */
  started: boolean;
  /** A workgraph `run:cancel` was forwarded upstream: the post-cancel
   *  response maps to `run:cancelled`, never to a failed completion —
   *  upstream reports cancellation as an error RESPONSE, not a distinct
   *  event (slash-bridge.ts:100-111 and the AbortSignal path). */
  cancelPending: boolean;
}

/** Minimal structural view of an upstream response (never imported). */
interface UpstreamResponse {
  requestId: string;
  result?: unknown;
  isError?: boolean;
  errorText?: string;
}

/** The slices of upstream's SingleResult the bridge reads (types.ts:388-422). */
interface UpstreamSingleResult {
  exitCode?: unknown;
  interrupted?: unknown;
  detached?: unknown;
  model?: unknown;
  structuredOutput?: unknown;
  finalOutput?: unknown;
  error?: unknown;
  acceptance?: unknown;
  artifactPaths?: unknown;
}

function firstResult(result: unknown): UpstreamSingleResult | undefined {
  if (result === null || typeof result !== "object") return undefined;
  const details = (result as { details?: unknown }).details;
  if (details === null || typeof details !== "object") return undefined;
  const results = (details as { results?: unknown }).results;
  if (!Array.isArray(results)) return undefined;
  const first: unknown = results[0];
  if (first === null || typeof first !== "object") return undefined;
  return first as UpstreamSingleResult;
}

/**
 * Split a provider off a reported model string ONLY when the format is
 * unambiguous — the modelOverride "provider/id" shape with exactly one
 * slash. The model itself is always reported VERBATIM (what upstream
 * REPORTED, never what was requested); anything else leaves `provider`
 * unset (both fields are optional in `RunCompleted.provenance`).
 */
export function splitProvider(model: string): string | undefined {
  const idx = model.indexOf("/");
  if (idx <= 0) return undefined;
  if (model.indexOf("/", idx + 1) !== -1) return undefined;
  const provider = model.slice(0, idx);
  return /\s/.test(provider) ? undefined : provider;
}

/** One numbered acceptance criterion, as a review request lists it. */
interface RequestedCriterion {
  id: string;
  text: string;
}

/** One numbered blocker, as a recheck request lists it. */
interface RequestedBlocker {
  n: number;
  criterion: string;
  note?: string;
  citation?: { path: string; line: number };
}

/**
 * The tolerated extra fields a reviewer request may carry. They are not in
 * the `RunRequest` schema, so they arrive unvalidated: each reader below
 * checks the shape itself and reads a wrong one as absent.
 */
type ReviewRequest = RunRequestT & {
  artifacts?: unknown;
  criteria?: unknown;
  recheck?: unknown;
};

/** The request's numbered criteria; empty when it has none or the shape is wrong. */
function requestedCriteria(msg: ReviewRequest): RequestedCriterion[] {
  const raw = msg.criteria;
  if (!Array.isArray(raw)) return [];
  const criteria: RequestedCriterion[] = [];
  for (const item of raw as unknown[]) {
    if (item === null || typeof item !== "object") return [];
    const { id, text } = item as { id?: unknown; text?: unknown };
    if (typeof id !== "string" || typeof text !== "string") return [];
    criteria.push({ id, text });
  }
  return criteria;
}

/**
 * The blockers a reviewer request asks to have rechecked, or undefined when
 * the request is an ordinary review (no `recheck`, an empty list, or a shape
 * that is not one). Decides both the task text and where the run's
 * structured output goes.
 */
function requestedRecheck(
  msg: ReviewRequest,
): RequestedBlocker[] | undefined {
  if (msg.role !== "reviewer") return undefined;
  const raw = msg.recheck;
  if (raw === null || typeof raw !== "object") return undefined;
  const list = (raw as { blockers?: unknown }).blockers;
  if (!Array.isArray(list) || list.length === 0) return undefined;
  const blockers: RequestedBlocker[] = [];
  for (const item of list as unknown[]) {
    if (item === null || typeof item !== "object") return undefined;
    const { n, criterion, note, citation } = item as {
      n?: unknown;
      criterion?: unknown;
      note?: unknown;
      citation?: unknown;
    };
    if (
      typeof n !== "number" ||
      !Number.isInteger(n) ||
      n < 1 ||
      typeof criterion !== "string"
    ) {
      return undefined;
    }
    const cited =
      citation !== null && typeof citation === "object"
        ? (citation as { path?: unknown; line?: unknown })
        : undefined;
    blockers.push({
      n,
      criterion,
      ...(typeof note === "string" ? { note } : {}),
      ...(cited !== undefined &&
      typeof cited.path === "string" &&
      typeof cited.line === "number"
        ? { citation: { path: cited.path, line: cited.line } }
        : {}),
    });
  }
  return blockers;
}

/** What the core supplies to an outcome step beside the caller's instructions. */
interface RequestedOutcomeReport {
  issueId: string;
  stamp: Record<string, unknown>;
  finalization?: unknown;
  instruction: string;
}

/**
 * The `outcomeReport` of a background request, or undefined when it has none
 * or the shape is wrong. A tolerated extra field like the reviewer's, so it
 * arrives unvalidated and is checked here.
 */
function requestedOutcomeReport(
  msg: RunRequestT & { outcomeReport?: unknown },
): RequestedOutcomeReport | undefined {
  const raw = msg.outcomeReport;
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }
  const { issueId, stamp, finalization, instruction } = raw as {
    issueId?: unknown;
    stamp?: unknown;
    finalization?: unknown;
    instruction?: unknown;
  };
  if (
    typeof issueId !== "string" ||
    typeof instruction !== "string" ||
    stamp === null ||
    typeof stamp !== "object" ||
    Array.isArray(stamp)
  ) {
    return undefined;
  }
  return {
    issueId,
    stamp: stamp as Record<string, unknown>,
    ...(finalization !== undefined ? { finalization } : {}),
    instruction,
  };
}

/**
 * The task prompt for a BACKGROUND run (the outcome step): the caller's
 * instructions exactly as configured, then a separate block holding what the
 * core supplied (the closed issue, its close stamp, the finalization result
 * when there is one, and how to report). Nothing is put in front of the
 * instructions and nothing is woven into them, and none of the workflow
 * sentences {@link buildSubagentTask} adds for a supervised role appear: the
 * issue is closed and this run is judged by nobody. A request whose
 * `outcomeReport` is missing or malformed gets the instructions alone.
 */
export function buildOutcomeTask(
  msg: RunRequestT & { outcomeReport?: unknown },
): string {
  const instructions = msg.instructions ?? "";
  const report = requestedOutcomeReport(msg);
  if (report === undefined) return instructions;
  const block = [
    "---",
    `[workgraph outcome step] Issue ${report.issueId}: "${msg.issue.title}" is closed; its work was accepted. Supplied by the workgraph coordinator:`,
    `Close stamp: ${JSON.stringify(report.stamp)}`,
    ...(report.finalization !== undefined
      ? [`Finalization result: ${JSON.stringify(report.finalization)}`]
      : []),
    report.instruction,
  ];
  return `${instructions}\n\n${block.join("\n")}`;
}

/** The task prompt an upstream agent receives for a bridged run. */
export function buildSubagentTask(msg: ReviewRequest): string {
  const lines = [
    `[workgraph ${msg.role}] Issue ${msg.issue.id}: "${msg.issue.title}" (workflow run ${msg.workflowRunId}, attempt ${msg.attempt}).`,
  ];
  if (msg.issue.description) lines.push("", msg.issue.description);
  if (msg.issue.acceptanceCriteria) {
    lines.push("", `Acceptance criteria: ${msg.issue.acceptanceCriteria}`);
  }
  if (msg.plan) {
    // A critic reads the plan BEFORE the human gate: calling it accepted
    // would tell the critic the decision it informs was already made.
    lines.push(
      "",
      msg.role === "plan_critic"
        ? "Proposed implementation plan (not yet approved by a human):"
        : "Accepted implementation plan:",
      msg.plan,
    );
  }
  if (msg.decision) lines.push("", ...renderDecision(msg.decision));
  if (msg.instructions)
    lines.push("", "Workflow instructions:", msg.instructions);
  const recheck = requestedRecheck(msg);
  if (msg.role === "reviewer" && recheck !== undefined) {
    // A recheck is a new launch that remembers nothing of the review, so
    // the task carries each blocker's text and citation, and the same tree
    // sentence a review gets.
    lines.push(
      "",
      "You are an INDEPENDENT reviewer taking a second look. An earlier review of this implementation reported the blocking findings below, and each one sends the work back for a revision. Do not review anything else.",
    );
    const { path, baseTree, tree } = msg.workspace;
    if (path && baseTree && tree) {
      lines.push(
        `The change under review is "git diff ${baseTree} ${tree}" in ${path}. Do not modify any file.`,
      );
    }
    lines.push(
      "Blocking findings to recheck:",
      ...recheck.map(
        (b) =>
          `${b.n}. ${b.criterion}${b.note ? ` — ${b.note}` : ""}${
            b.citation ? ` (cited: ${b.citation.path}:${b.citation.line})` : ""
          }`,
      ),
      "For each numbered blocker reply keep with the lines that prove it, or downgrade with why it does not hold.",
      'Report your answers as structured output matching the provided schema: one entry per blocker in "answers", with its number as "n", "decision" ("keep" or "downgrade") and "reason".',
    );
  } else if (msg.role === "reviewer") {
    lines.push(
      "",
      "You are an INDEPENDENT reviewer: evaluate the implementation against the acceptance criteria and report your verdict as structured output matching the provided schema.",
    );
    // Only when the core bound the work to trees: the sentence names all
    // three, and a request without them (tree binding off, or no git
    // repository) keeps the task text it always had.
    const { path, baseTree, tree } = msg.workspace;
    if (path && baseTree && tree) {
      lines.push(
        `The change under review is "git diff ${baseTree} ${tree}" in ${path}. Do not modify any file.`,
        // Beside the tree sentence, and only with it: the core checks a
        // citation against that tree, so without one it checks nothing.
        'Give every blocking finding a "citation": the path and line in that tree that show the problem. A blocking finding whose citation does not exist there is downgraded to advisory. If the problem is something missing, cite the nearest existing line.',
      );
    }
    if (Array.isArray(msg.artifacts) && msg.artifacts.length > 0) {
      lines.push(
        "Artifacts under review:",
        ...(msg.artifacts as unknown[]).map((a) => `- ${String(a)}`),
      );
    }
    // Only when the request numbers the criteria (the `criteria-evidence`
    // gate is evaluated and the issue has some): a request without the
    // list keeps the task text it always had.
    const criteria = requestedCriteria(msg);
    if (criteria.length > 0) {
      lines.push(
        "Acceptance criteria by id:",
        ...criteria.map((c) => `- ${c.id}: ${c.text}`),
        'Answer every criterion by id in "criteria": met with evidence (a file path and line, or the check receipt), unmet with what is missing, or unanswered if you could not determine it.',
      );
    }
    if (msg.feedback) {
      lines.push(
        "",
        "Your previous verdict for this result was not accepted — address this:",
        msg.feedback,
      );
    }
  }
  if (msg.role === "planner") {
    if (msg.feedback) {
      lines.push(
        "",
        "A previous plan for this issue was REJECTED with this feedback — address it:",
        msg.feedback,
      );
    }
    lines.push(
      "",
      "Produce a concrete implementation plan as structured output matching the provided schema. Do not modify product code.",
      `Keep the plan concise. Include exact constraints, fixtures and checks. Refer to files for longer examples. The full plan must fit ${MAX_RENDER_CHARS} characters, with at most ${MAX_STEPS} steps and ${MAX_TARGETS} file targets per step.`,
      "In each step's targets, list the repository-relative file paths the step expects to change (a directory covers everything under it). Once the plan is approved, a change to a file outside those paths is flagged as out of scope; test files, and a lockfile beside a changed manifest, are exempt.",
    );
  }
  if (msg.role === "plan_critic") {
    // The default upstream profile is `reviewer`, whose own prompt reviews
    // an implementation. The task has to say plainly that none exists, or
    // the critic goes looking for changes instead of gaps in the plan.
    lines.push(
      "",
      "You are a PLAN CRITIC reading this plan cold. You have the issue, its acceptance criteria, the proposed plan above, and this repository. You did not see how the plan was made. No implementation exists yet: there is nothing to review except the plan.",
      "Answer one question: what would an implementer who receives only this plan have to guess?",
      "Report at most 5 gaps, most important first, as structured output matching the provided schema. For each gap, `step` is the 1-based number of the plan step it concerns (omit it for a gap about the plan as a whole), and `note` is the specific question the implementer would have to answer, in one sentence.",
      "Worth reporting: a step with two plausible readings; a decision the plan leaves open; a file, function, or type the plan names that does not exist in this repository and is not marked as new; an acceptance criterion that no step delivers.",
      "Not worth reporting: style preferences, alternative designs, general risks, or open questions the plan already lists.",
      "If the plan can be built as written, return an empty gaps list. An empty list is a valid and useful answer.",
      "Do not modify any files. Your output is advisory: a human reads it next to the plan and decides.",
    );
  }
  if (msg.priorFindings !== undefined && msg.priorFindings.length > 0) {
    lines.push(
      "",
      "Prior judgment findings to address:",
      ...msg.priorFindings.map((f) => `- ${f}`),
    );
  }
  if (msg.role === "finalizer") {
    lines.push(
      "",
      "Perform the supplied post-verification task and report its actual outcome using the requested structured output.",
    );
  }
  if (msg.role === "implementer" || msg.role === "revision") {
    lines.push(
      "",
      "Implement and validate the changes. Leave the result in this workspace for independent review and subsequent workflow stages.",
      "Stay on the current branch. Workgraph retains this checkout for later steps. If the requested PR has a different base, report the mismatch before editing. Do not switch branches or detach HEAD.",
    );
  }
  if (msg.outputSchema !== undefined) {
    lines.push(
      "",
      "Completion contract for this workflow: finish by calling the structured_output tool with { value: <your result> }, where value matches the supplied outputSchema. A Markdown answer or a plan.md file alone does not submit a result. This workflow contract takes precedence over the agent profile's default output format. If validation fails, correct the value and call structured_output again.",
    );
  }
  lines.push(
    "",
    "Helper tooling: use Node.js for ad hoc JSON/JSONL, XML test-report summaries, manifests, transcripts, and file processing. Do not use Python, python3, pyenv, or mise for these helper scripts. Continue to use the repository's own build and test commands.",
    "Run reporting helpers separately from builds/tests and give each helper an explicit 60-second bash timeout. Give builds/tests an appropriate finite timeout. If a helper times out, change the approach rather than repeating it unchanged; replace a stalled Python helper with Node.js.",
    "",
    "Do not close or release the issue yourself — the workgraph coordinator records your result and its judgment gate decides what it means.",
  );
  return lines.join("\n");
}

export function registerPiSubagentsExecutor(
  pi: ExtensionAPI,
  deps: PiSubagentsDeps,
): PiSubagentsController {
  const nowFn = deps.now ?? Date.now;
  const warnSink = deps.warn ?? ((message: string) => console.error(message));
  const warned = new Set<string>();
  function warnOnce(message: string): void {
    if (warned.has(message)) return;
    warned.add(message);
    warnSink(message);
  }

  const inert: PiSubagentsController = {
    active: () => false,
    activeRunCount: () => 0,
    backgroundRunCount: () => 0,
    teardown: () => {},
  };

  // DOUBLE GATE, inner half: index.ts only calls this when configured, and
  // the function re-checks BEFORE any `events.on` — an unconfigured bridge
  // must leave zero subscription side effects (stricter than the in-session
  // gate-per-event pattern; the contract test asserts both halves).
  const configured = deps.getConfig().subagentsExecutor;
  if (configured?.enabled !== true) return inert;

  // VERSION GATE (opt-in): no handshake exists upstream (PR candidate #1),
  // so probe the installed package. Default: any installed version bridges.
  // An explicit `versionRange` restores strict gating; a missing package
  // (no probe result) always refuses — warn ONCE, register NOTHING.
  const probe = deps.probeVersion ?? defaultProbeVersion;
  const version = probe();
  const range = configured.versionRange;
  if (
    version === undefined ||
    (range !== undefined && !subagentsVersionInRange(version, range))
  ) {
    warnOnce(
      `[pi-workgraph] pi-subagents bridge disabled: ${
        version === undefined
          ? `no installed ${SUBAGENTS_PACKAGE_NAME} package found (version probe)`
          : `installed version ${version} is outside the supported range ${range}.x`
      } — registering nothing`,
    );
    return inert;
  }

  /**
   * Whether the installed upstream line had its background launch verified.
   * Decides `supportsBackground` on the offer and whether a background
   * request is launched at all; an unverified line gets neither.
   */
  const backgroundCapable = subagentsSupportsBackground(version);

  /** Live bridged FOREGROUND runs by upstream requestId, queued ones included. */
  const runs = new Map<string, BridgedRun>();
  /**
   * Live BACKGROUND runs by upstream requestId. A map of its own on
   * purpose: everything that reads `runs` (the capacity count, the offer's
   * `available`, the serial queue in `launchNext`) is about foreground
   * calls, and a background run that sat there would hold one of the four
   * slots for hours and could be submitted a second time.
   */
  const backgroundRuns = new Map<string, BridgedRun>();
  const unsubs: (() => void)[] = [];
  const haltedEpochs = new Map<string, number>();
  unsubs.push(
    pi.events.on(ISSUE_HALT_EVENT, (value) => {
      const notice = issueHaltNotice(value);
      if (!notice) return;
      haltedEpochs.set(
        notice.issueId,
        Math.max(haltedEpochs.get(notice.issueId) ?? 0, notice.leaseEpoch),
      );
      for (const run of runs.values()) {
        if (
          run.issueId === notice.issueId &&
          run.leaseEpoch <= notice.leaseEpoch
        )
          notice.workflowRunIds.push(run.workflowRunId);
      }
    }),
  );

  function accept(run: BridgedRun): void {
    if (run.accepted) return;
    run.accepted = true;
    pi.events.emit(CH.runAccepted, {
      ...newEnvelope(nowFn),
      inReplyTo: run.requestMessageId,
      workflowRunId: run.workflowRunId,
      executionId: run.executionId,
      issueId: run.issueId,
      leaseEpoch: run.leaseEpoch,
      executorId: PI_SUBAGENTS_EXECUTOR_ID,
      executionState: run.submitted ? "starting" : "queued",
      ...(!run.submitted
        ? {
            queuePosition:
              [...runs.values()]
                .filter((entry) => !entry.submitted)
                .indexOf(run) + 1,
          }
        : {}),
    });
  }

  function reportState(
    run: BridgedRun,
    executionState: "queued" | "starting",
    queuePosition?: number,
  ): void {
    pi.events.emit(CH.runProgress, {
      ...newEnvelope(nowFn),
      workflowRunId: run.workflowRunId,
      executionId: run.executionId,
      issueId: run.issueId,
      leaseEpoch: run.leaseEpoch,
      role: run.role,
      executionState,
      ...(queuePosition ? { queuePosition } : {}),
      note:
        executionState === "queued"
          ? "Waiting for an executor slot"
          : "Executor launching worker",
    });
  }

  function reportQueue(): void {
    let position = 0;
    for (const run of runs.values()) {
      if (!run.submitted) reportState(run, "queued", ++position);
    }
  }

  // pi-subagents rejects overlapping foreground calls, even though its slash
  // bridge emits started before checking that lock. Own queued requests so
  // they can be accepted within the protocol deadline and cancelled locally.
  // Background runs are not in `runs` and never pass through here: upstream
  // launches them outside that lock, so they are sent at once.
  function launchNext(): void {
    if ([...runs.values()].some((run) => run.submitted)) {
      reportQueue();
      return;
    }
    const run = runs.values().next().value as BridgedRun | undefined;
    if (!run) return;
    run.submitted = true;
    if (run.accepted) reportState(run, "starting");
    reportQueue();
    pi.events.emit(UPSTREAM_EVENTS.request, {
      requestId: run.requestId,
      params: run.params,
    });
  }

  function findByWorkflowRun(
    workflowRunId: string,
    executionId?: string,
  ): BridgedRun | undefined {
    // Foreground first: a cancel that names no execution means the run the
    // coordinator supervises, never an outcome step that follows a close.
    for (const run of [...runs.values(), ...backgroundRuns.values()]) {
      if (run.workflowRunId !== workflowRunId) continue;
      if (executionId !== undefined && run.executionId !== executionId)
        continue;
      return run;
    }
    return undefined;
  }

  function emitCancelled(run: BridgedRun): void {
    pi.events.emit(CH.runCancelled, {
      ...newEnvelope(nowFn),
      workflowRunId: run.workflowRunId,
      issueId: run.issueId,
      executionId: run.executionId,
    });
  }

  /** Build the fenced `run:completed` from an upstream response. */
  function emitCompleted(run: BridgedRun, payload: UpstreamResponse): void {
    const first = firstResult(payload.result);
    const childError =
      typeof first?.error === "string" ? first.error : undefined;
    const outcome: RunOutcomeT =
      payload.isError !== true &&
      first?.exitCode === 0 &&
      first.interrupted !== true &&
      first.detached !== true &&
      !first.error
        ? "success"
        : "failure";
    const evidence: string[] = [];
    if (run.detached)
      evidence.push(`Needs your decision: ${run.detached.question}`);
    else if (!first)
      evidence.push("upstream returned no completed child result");
    else if (outcome !== "success") {
      evidence.push(
        `upstream child did not complete successfully (exitCode: ${String(first.exitCode)})`,
      );
      if (typeof first.error === "string") evidence.push(first.error);
    }
    if (
      typeof first?.finalOutput === "string" &&
      first.finalOutput.length > 0
    ) {
      const text = first.finalOutput;
      evidence.push(text.length > 500 ? `${text.slice(0, 500)}…` : text);
    }
    if (typeof payload.errorText === "string" && payload.errorText.length > 0) {
      evidence.push(`upstream error: ${payload.errorText}`);
    }
    // Invariant 6: an acceptance ledger is parent-controlled SELF-review —
    // implementation-completion evidence at most, NEVER a verdict.
    const acceptance = first?.acceptance;
    if (acceptance !== null && typeof acceptance === "object") {
      const status = (acceptance as { status?: unknown }).status;
      evidence.push(
        `upstream self-acceptance ledger (status: ${
          typeof status === "string" ? status : "unknown"
        }) — parent-controlled self-review, not independent judgment`,
      );
    }
    const artifacts: string[] = [];
    if (run.workspace) artifacts.push(run.workspace.path);
    const artifactPaths = first?.artifactPaths;
    if (artifactPaths !== null && typeof artifactPaths === "object") {
      for (const value of Object.values(
        artifactPaths as Record<string, unknown>,
      )) {
        if (typeof value === "string" && value.length > 0)
          artifacts.push(value);
      }
    }
    // REPORTED provenance: the effective model, without Pi's thinking suffix.
    // A thinking-level change does not make the same model independent.
    // provider split only from the unambiguous "provider/id" shape.
    const model =
      typeof first?.model === "string"
        ? first.model.replace(/:(off|minimal|low|medium|high|xhigh|max)$/, "")
        : undefined;
    const provider = model !== undefined ? splitProvider(model) : undefined;
    // The verdict rides ONLY a reviewer run's structured output (non-strict
    // schemas tolerate the extra field). Missing or malformed structured
    // output is emitted as-is: the coordinator's verdict-invalid path is
    // the handler; the bridge never synthesizes. A reviewer run that was
    // asked to RECHECK blockers answers with a recheck, not a verdict, and
    // its output rides as `recheck` under the same rule: sent as `verdict`
    // it would read as an invalid answer and no blocker could ever be
    // downgraded, with nothing failing.
    const reviewed =
      run.role === "reviewer" && first?.structuredOutput !== undefined
        ? first.structuredOutput
        : undefined;
    const verdict = run.recheck ? undefined : reviewed;
    const recheck = run.recheck ? reviewed : undefined;
    const plan =
      run.role === "planner" && first?.structuredOutput !== undefined
        ? first.structuredOutput
        : undefined;
    // The critique rides ONLY a plan-critic run's structured output, under
    // the same rule: emitted as-is, never synthesized. The coordinator's
    // critique parser is the validator, and its failure path parks the plan.
    const critique =
      run.role === "plan_critic" && first?.structuredOutput !== undefined
        ? first.structuredOutput
        : undefined;
    const completed: RunCompletedT & {
      verdict?: unknown;
      recheck?: unknown;
      plan?: unknown;
      critique?: unknown;
      finalization?: unknown;
      workspace?: BridgedWorkspace;
    } = {
      ...newEnvelope(nowFn),
      workflowRunId: run.workflowRunId,
      executionId: run.executionId,
      issueId: run.issueId,
      leaseEpoch: run.leaseEpoch,
      outcome: run.detached ? "blocked" : outcome,
      ...(run.detached
        ? { decisionQuestion: run.detached.question, workerPending: true }
        : {}),
      artifacts,
      evidence,
      ...(!first || childError
        ? {
            executionError:
              childError ||
              payload.errorText ||
              "upstream returned no completed child result",
          }
        : {}),
      provenance: {
        harness: "pi-subagents",
        ...(model !== undefined ? { model } : {}),
        ...(provider !== undefined ? { provider } : {}),
        // What the launch was actually given, read back from its own
        // parameters so the report cannot drift from the launch.
        ...(typeof run.params.context === "string"
          ? { context: run.params.context }
          : {}),
      },
      ...(verdict !== undefined ? { verdict } : {}),
      ...(recheck !== undefined ? { recheck } : {}),
      ...(plan !== undefined ? { plan } : {}),
      ...(critique !== undefined ? { critique } : {}),
      ...(run.role === "finalizer"
        ? { finalization: first?.structuredOutput }
        : {}),
      ...(run.workspace ? { workspace: run.workspace } : {}),
    };
    pi.events.emit(CH.runCompleted, completed);
  }

  // ---- discovery ----
  unsubs.push(
    pi.events.on(CH.discover, (data) => {
      let msg;
      try {
        msg = parseMessage(CH.discover, Discover, data);
      } catch {
        return; // malformed discovery — no state change
      }
      const offer: ExecutorOfferT = {
        ...newEnvelope(nowFn),
        inReplyTo: msg.messageId,
        executorId: PI_SUBAGENTS_EXECUTOR_ID,
        adapterVersion: PI_SUBAGENTS_ADAPTER_VERSION,
        // `finalizer` serves two steps: finalization (before the close) and
        // the outcome step (after it, in the background). Offered once when
        // either is configured.
        roles:
          deps.getConfig().finalization || deps.getConfig().outcome
            ? [...PI_SUBAGENTS_ROLES, "finalizer"]
            : [...PI_SUBAGENTS_ROLES],
        harness: "pi-subagents",
        isolation: "worktree",
        supportsCancellation: true,
        supportsReconciliation: false,
        profileSemantics: "named",
        maxConcurrency: PI_SUBAGENTS_MAX_CONCURRENCY,
        available: runs.size < PI_SUBAGENTS_MAX_CONCURRENCY,
        priority: PI_SUBAGENTS_PRIORITY,
        ...(backgroundCapable ? { supportsBackground: true } : {}),
      };
      pi.events.emit(CH.offer, offer);
    }),
  );

  // ---- run requests addressed to this executor ----
  unsubs.push(
    pi.events.on(CH.runRequest, (data) => {
      let msg: RunRequestT;
      try {
        msg = parseMessage(CH.runRequest, RunRequest, data);
      } catch {
        return;
      }
      if (msg.executorId !== PI_SUBAGENTS_EXECUTOR_ID) return; // not for us

      const reject = (reason: string, retryable = true): void => {
        pi.events.emit(CH.runRejected, {
          ...newEnvelope(nowFn),
          inReplyTo: msg.messageId,
          workflowRunId: msg.workflowRunId,
          issueId: msg.issue.id,
          leaseEpoch: msg.leaseEpoch,
          executorId: PI_SUBAGENTS_EXECUTOR_ID,
          reason,
          ...(!retryable ? { retryable } : {}),
        });
      };

      if (msg.leaseEpoch <= (haltedEpochs.get(msg.issue.id) ?? -1)) {
        reject("Issue halted by the user");
        return;
      }

      const mapping = ROLE_MAP[msg.role];
      // A `finalizer` request is one of two steps, told apart by the
      // background flag, and each needs the key that configures it.
      const background = msg.background === true;
      if (background) {
        if (msg.role !== "finalizer") {
          reject(`background launch is not supported for role ${msg.role}`);
          return;
        }
        if (!deps.getConfig().outcome) {
          reject("the outcome step is disabled");
          return;
        }
        if (!backgroundCapable) {
          reject(
            `background launch is not verified for ${SUBAGENTS_PACKAGE_NAME} ${version}`,
          );
          return;
        }
      } else if (msg.role === "finalizer" && !deps.getConfig().finalization) {
        reject("finalization is disabled");
        return;
      }
      const requestedWorkflowClass = msg.issue.workflowClass;
      const workflowClass: WorkflowClassT =
        requestedWorkflowClass === "oneshot" ||
        requestedWorkflowClass === "reviewed" ||
        requestedWorkflowClass === "planned"
          ? requestedWorkflowClass
          : DEFAULT_WORKFLOW_CLASS;
      const agent = resolveSubagentAgent(configured, workflowClass, msg.role);
      if (!mapping || !agent) {
        reject(`unsupported role: ${msg.role}`);
        return;
      }
      // Foreground capacity only: a background run takes no slot.
      if (!background && runs.size >= PI_SUBAGENTS_MAX_CONCURRENCY) {
        reject("at-capacity");
        return;
      }

      // WHERE THE ROLE RUNS.
      //  - planner, plan_critic: the source checkout. The workflow's
      //    workspace is cut for the implementer, so none exists yet.
      //  - implementer: ALWAYS a workgraph-owned worktree, cut from the pinned revision or HEAD and
      //    retained, whether or not finalization is configured. The core
      //    snapshots the work where it lives, so it must learn that path,
      //    and an upstream-owned worktree never reports one. This requires
      //    a git repository with at least one commit.
      //  - reviewer, revision, finalizer: the directory the request names
      //    (`workspace.path`, the implementer's reported workspace). No
      //    manifest is looked up, which is what lets a bridged reviewer
      //    judge work an in-session implementer left in the user's checkout.
      //    A request without a path keeps the older behavior: the retained
      //    worktree when finalization is configured, else an upstream one.
      //  - a background finalizer (the outcome step): the directory the
      //    request names, else the source checkout. Never a worktree cut for
      //    it, and never the `worktree` parameter, which upstream lines that
      //    can launch in the background reject outright.
      let workspace: BridgedWorkspace | undefined;
      const planning = msg.role === "planner" || msg.role === "plan_critic";
      if (!planning && msg.role !== "implementer" && msg.workspace.path) {
        workspace = { path: msg.workspace.path };
      } else if (background) {
        if (msg.workspace.repoPath) workspace = { path: msg.workspace.repoPath };
      } else if (
        msg.role === "implementer" ||
        (!planning && deps.getConfig().finalization)
      ) {
        try {
          if (!msg.workspace.repoPath)
            throw new WorkspaceConflict(
              "workflow request is missing its repository path",
            );
          workspace = workflowWorkspace(
            msg.workspace.repoPath,
            msg.workspace.sourceWorkflowRunId ?? msg.workflowRunId,
            msg.issue.id,
            msg.role === "implementer",
            msg.workspace.baseRevision,
          );
        } catch (error) {
          reject(
            error instanceof Error ? error.message : String(error),
            !(error instanceof WorkspaceConflict || error instanceof SyntaxError),
          );
          return;
        }
      }
      let workerTimeout: number | undefined;
      if (msg.role === "implementer" || msg.role === "revision") {
        try {
          workerTimeout = implementationTimeoutMs(msg.workspace.repoPath);
        } catch (error) {
          reject(error instanceof Error ? error.message : String(error));
          return;
        }
      }
      // A resolved tier is the default launch model for the role; an explicit
      // per-role option (model, thinking, skills) still wins.
      const tier = tierFor(msg.role);
      const roleOptions = {
        ...(tier
          ? { model: tier.id, ...(tier.thinking ? { thinking: tier.thinking } : {}) }
          : {}),
        ...configured.options?.[msg.role as keyof SubagentsRoleRoutes],
      };
      if (roleOptions?.thinking && !roleOptions.model) {
        reject("a thinking override requires an explicit model");
        return;
      }
      const model =
        roleOptions?.model && roleOptions.thinking
          ? `${roleOptions.model.replace(/:(off|minimal|low|medium|high|xhigh|max)$/, "")}:${roleOptions.thinking}`
          : roleOptions?.model;
      const run: BridgedRun = {
        requestId: crypto.randomUUID(),
        workflowRunId: msg.workflowRunId,
        executionId: crypto.randomUUID(),
        issueId: msg.issue.id,
        leaseEpoch: msg.leaseEpoch,
        role: msg.role,
        recheck: requestedRecheck(msg) !== undefined,
        requestMessageId: msg.messageId,
        accepted: false,
        submitted: false,
        started: false,
        cancelPending: false,
        ...(workspace ? { workspace } : {}),
        ...(background ? { background: {} } : {}),
        params: background
          ? {
              agent,
              // The slash response is a launch receipt; the run's end comes
              // later, as `subagent:async-complete`. No `foregroundOnly`.
              async: true,
              task: buildOutcomeTask(msg),
              ...(workspace ? { cwd: workspace.path } : {}),
              ...(model ? { model } : {}),
              ...(roleOptions?.skills ? { skill: roleOptions.skills } : {}),
              timeoutMs:
                deps.getConfig().outcome?.timeoutMs ??
                PI_SUBAGENTS_BACKGROUND_TIMEOUT_MS,
              context: "fresh",
            }
          : {
              agent,
              // The slash response must contain the finished child result. Pi's
              // default background mode returns a launch receipt immediately.
              async: false,
              foregroundOnly: true,
              task: buildSubagentTask(msg),
              // Workgraph owns this checkout. Modern upstream runtimes reject
              // the legacy worktree option even when its value is false.
              ...(workspace
                ? { cwd: workspace.path }
                : { worktree: mapping.worktree }),
              ...(model ? { model } : {}),
              ...(roleOptions?.skills ? { skill: roleOptions.skills } : {}),
              ...(workerTimeout !== undefined ? { timeoutMs: workerTimeout } : {}),
              ...(msg.role === "finalizer"
                ? {
                    timeoutMs:
                      deps.getConfig().finalization?.timeoutMs ?? 3_600_000,
                  }
                : {}),
              context: "fresh",
              ...(msg.outputSchema !== undefined
                ? { outputSchema: msg.outputSchema }
                : {}),
            },
      };
      if (background) {
        // Sent at once, whatever the foreground queue holds. Acceptance is
        // the launch receipt, handled with the response below.
        backgroundRuns.set(run.requestId, run);
        run.submitted = true;
        pi.events.emit(UPSTREAM_EVENTS.request, {
          requestId: run.requestId,
          params: run.params,
        });
        return;
      }
      runs.set(run.requestId, run);
      // A queued acceptance reserves an execution owned by this adapter;
      // it does not claim that an upstream child has already started.
      if (runs.size > 1) {
        accept(run);
        reportQueue();
      }
      launchNext();
    }),
  );

  // ---- upstream: started → run:accepted ----
  unsubs.push(
    pi.events.on(UPSTREAM_EVENTS.started, (data) => {
      if (data === null || typeof data !== "object") return;
      const requestId = (data as { requestId?: unknown }).requestId;
      if (typeof requestId !== "string") return;
      // A background run is accepted by its launch receipt, not by
      // `started`: upstream emits `started` before it has launched anything.
      const launching = backgroundRuns.get(requestId);
      if (launching) {
        launching.started = true;
        return;
      }
      const run = runs.get(requestId);
      if (!run || run.started) return;
      run.started = true;
      accept(run);
    }),
  );

  // Observer-only, outside the executor protocol. Session references never
  // enter work issue metadata, the public progress feed or model prompts.
  function observeChild(run: BridgedRun, progress?: unknown, result?: unknown): void {
    if (process.env.WORKGRAPH_OBSERVE_CHILDREN !== "1") return;
    try {
      const child = result as { sessionFile?: unknown; sessionPath?: unknown } | undefined;
      const source = child?.sessionFile ?? child?.sessionPath;
      const snapshot = progress as { recentTools?: unknown; currentTool?: unknown } | undefined;
      const identity = {
        workflowRunId: run.workflowRunId,
        executionId: run.executionId,
        issueId: run.issueId,
        role: run.role,
        leaseEpoch: run.leaseEpoch,
      };
      const usage = publicChildUsage(result);
      // Keep each observer packet below the RPC status limit. The final
      // aggregate remains authoritative for older hosts and partial results.
      const calls = publicChildCalls(result, deps.parentSession?.());
      for (let offset = 0; offset < calls.length; offset += 20) {
        pi.events.emit("workgraph:observer:child", {
          ...identity, offset, calls: calls.slice(offset, offset + 20),
        });
      }
      if (usage) pi.events.emit("workgraph:observer:child", {
        ...identity, usage, callCount: calls.length,
      });
      const events = publicChildEvents(result);
      if (events.length > 0) {
        for (const message of events) {
          pi.events.emit("workgraph:observer:child", { ...identity, message });
        }
      } else if (typeof source === "string") {
        pi.events.emit("workgraph:observer:child", { ...identity, source, callsReported: calls.length > 0 });
      } else if (Array.isArray(snapshot?.recentTools) && snapshot.recentTools.length) {
        const tools = snapshot.recentTools.slice(-8).map(({ tool, args, endMs }) => ({
          tool: typeof tool === "string" ? tool.slice(0, 100) : undefined,
          args: typeof args === "string" ? args.slice(0, 300) : undefined,
          endMs: typeof endMs === "number" ? endMs : undefined,
        }));
        pi.events.emit("workgraph:observer:child", { ...identity, tools });
      }
    } catch {
      // Observer failures must never prevent completion or cancellation.
    }
  }

  // ---- upstream: update → run:progress (advisory, fire-and-forget) ----
  unsubs.push(
    pi.events.on(UPSTREAM_EVENTS.update, (data) => {
      if (data === null || typeof data !== "object") return;
      const payload = data as {
        requestId?: unknown;
        currentTool?: unknown;
        toolCount?: unknown;
        progress?: Array<{ model?: unknown; recentOutput?: unknown }>;
      };
      if (typeof payload.requestId !== "string") return;
      const run = runs.get(payload.requestId);
      if (!run || !run.started) return;
      const progress = Array.isArray(payload.progress)
        ? payload.progress[0]
        : undefined;
      observeChild(run, progress);
      const model =
        typeof progress?.model === "string"
          ? progress.model.replace(
              /:(off|minimal|low|medium|high|xhigh|max)$/,
              "",
            )
          : undefined;
      // Upstream exposes visible assistant/tool output here, never thinking.
      // Bound this advisory snapshot; consumers choose what to display.
      const output = Array.isArray(progress?.recentOutput)
        ? progress.recentOutput
            .filter((line): line is string => typeof line === "string")
            .slice(-10)
            .map((line) => line.slice(0, 500))
        : undefined;
      const note =
        typeof payload.currentTool === "string"
          ? `tool: ${payload.currentTool}${
              typeof payload.toolCount === "number"
                ? ` (${payload.toolCount} calls)`
                : ""
            }`
          : "progress";
      pi.events.emit(CH.runProgress, {
        ...newEnvelope(nowFn),
        workflowRunId: run.workflowRunId,
        executionId: run.executionId,
        issueId: run.issueId,
        leaseEpoch: run.leaseEpoch,
        note,
        executionState: "working",
        role: run.role,
        ...(model ? { model } : {}),
        ...(output?.length ? { output } : {}),
      });
    }),
  );

  // ---- upstream: response → run:completed | run:cancelled | run:rejected ----
  unsubs.push(
    pi.events.on(UPSTREAM_EVENTS.response, (data) => {
      if (data === null || typeof data !== "object") return;
      const payload = data as Partial<UpstreamResponse>;
      if (typeof payload.requestId !== "string") return;
      const launching = backgroundRuns.get(payload.requestId);
      if (launching) {
        onBackgroundResponse(launching, payload);
        return;
      }
      const run = runs.get(payload.requestId);
      if (!run || !run.submitted) return; // not an upstream execution
      const first = firstResult(payload.result);
      observeChild(run, undefined, first);
      if (first?.detached === true || first?.exitCode === -2) {
        if (run.detached) return; // repeated handoff receipt
        const runId = (payload.result as { details?: { runId?: unknown } })
          ?.details?.runId;
        run.detached = {
          ...(typeof runId === "string" && runId ? { runId } : {}),
          question: supervisorQuestion(first.artifactPaths),
        };
        // A handoff is a request for input, never a reviewable failure. Keep
        // ownership and the executor slot until the CHILD confirms exit.
        if (run.cancelPending) cancelDetached(run);
        else emitCompleted(run, payload as UpstreamResponse);
        return;
      }
      const details = (
        payload.result as
          { details?: { asyncId?: unknown; results?: unknown[] } } | undefined
      )?.details;
      if (
        payload.isError !== true &&
        typeof details?.asyncId === "string" &&
        details.results?.length === 0
      ) {
        // Unexpected background handoff is nonterminal. Keep ownership until
        // a terminal response or an acknowledged cancellation, never judge it.
        warnOnce(
          "[pi-workgraph] upstream returned a background launch receipt despite foregroundOnly; run remains pending",
        );
        return;
      }
      if (run.detached && typeof first?.exitCode !== "number") return;
      runs.delete(run.requestId);
      // Finish emitting this result before starting the next upstream call.
      queueMicrotask(launchNext);

      if (payload.result === null || typeof payload.result !== "object") {
        // Shape drift from the harvest: the version gate is the primary
        // guard; this is the secondary net (spec error-handling row).
        warnOnce(
          `[pi-workgraph] pi-subagents response payload failed validation (requestId ${run.requestId}) — upstream shape drift?`,
        );
        if (!run.accepted) {
          pi.events.emit(CH.runRejected, {
            ...newEnvelope(nowFn),
            inReplyTo: run.requestMessageId,
            workflowRunId: run.workflowRunId,
            issueId: run.issueId,
            leaseEpoch: run.leaseEpoch,
            executorId: PI_SUBAGENTS_EXECUTOR_ID,
            reason: "upstream-shape-drift",
          });
          return;
        }
        if (run.cancelPending) {
          emitCancelled(run);
          return;
        }
        emitCompleted(run, {
          requestId: run.requestId,
          result: { details: { results: [] } },
          isError: true,
          errorText:
            "upstream response payload failed validation (shape drift)",
        });
        return;
      }

      const response = payload as UpstreamResponse;
      if (!run.accepted) {
        // Never accepted (no upstream context, cancelled-before-start, …):
        // the coordinator is still inside its bounded accept window — this
        // is a REJECTION, never a completion.
        if (run.cancelPending) {
          emitCancelled(run);
          return;
        }
        pi.events.emit(CH.runRejected, {
          ...newEnvelope(nowFn),
          inReplyTo: run.requestMessageId,
          workflowRunId: run.workflowRunId,
          issueId: run.issueId,
          leaseEpoch: run.leaseEpoch,
          executorId: PI_SUBAGENTS_EXECUTOR_ID,
          reason:
            typeof response.errorText === "string" &&
            response.errorText.length > 0
              ? `upstream: ${response.errorText}`
              : "upstream error before start",
        });
        return;
      }
      if (run.cancelPending) {
        // Upstream reports an aborted run as an error RESPONSE, not a
        // distinct event — the post-cancel response IS the ack.
        emitCancelled(run);
        return;
      }
      if (!run.detached) emitCompleted(run, response);
    }),
  );

  // ---- workgraph: run:cancel → upstream cancel (or a no-op ack) ----
  unsubs.push(
    pi.events.on(CH.runCancel, (data) => {
      let msg;
      try {
        msg = parseMessage(CH.runCancel, RunCancel, data);
      } catch {
        return;
      }
      const run = findByWorkflowRun(msg.workflowRunId, msg.executionId);
      if (run?.background) {
        // The acknowledgment is the run's end (`subagent:async-complete`).
        // Before the receipt there is no upstream id to interrupt yet; the
        // receipt handler sends the interrupt once it has one.
        run.cancelPending = true;
        if (run.background.asyncId !== undefined) {
          interruptUpstream(run.background.asyncId);
        }
        return;
      }
      if (run) {
        if (!run.submitted) {
          runs.delete(run.requestId);
          emitCancelled(run);
          launchNext();
          return;
        }
        run.cancelPending = true;
        if (run.detached) cancelDetached(run);
        else
          pi.events.emit(UPSTREAM_EVENTS.cancel, { requestId: run.requestId });
        return; // the ack follows upstream's post-cancel response
      }
      // Unknown/finished run: upstream parks unknown requestIds in
      // pendingCancels and NEVER acks them (slash-bridge.ts:62-72) — the
      // no-op-ack contract is satisfied by the BRIDGE answering directly.
      pi.events.emit(CH.runCancelled, {
        ...newEnvelope(nowFn),
        workflowRunId: msg.workflowRunId,
        issueId: msg.issueId,
        ...(msg.executionId !== undefined
          ? { executionId: msg.executionId }
          : {}),
      });
    }),
  );

  /** Ask upstream to interrupt a run it owns by its own run id. The
   *  management receipt that answers is ignored: it is not the run's exit. */
  function interruptUpstream(runId: string): void {
    pi.events.emit(UPSTREAM_EVENTS.request, {
      requestId: newEnvelope(nowFn).messageId,
      params: { action: "interrupt", id: runId },
    });
  }

  function cancelDetached(run: BridgedRun): void {
    if (!run.detached?.runId) return; // No target, no invented acknowledgment.
    // The original slash controller has gone away after detaching. Target
    // the retained child.
    interruptUpstream(run.detached.runId);
  }

  /**
   * The slash response to a background launch. A receipt (`asyncId`, no
   * results, no error) ACCEPTS the run and is all the response ever says
   * about it. Anything else means nothing was launched: a rejection, since
   * the coordinator is still inside its accept window.
   */
  function onBackgroundResponse(
    run: BridgedRun,
    payload: Partial<UpstreamResponse>,
  ): void {
    if (run.background?.asyncId !== undefined) return; // repeated receipt
    const details = (
      payload.result as { details?: { asyncId?: unknown } } | null | undefined
    )?.details;
    const asyncId =
      payload.isError !== true &&
      typeof details?.asyncId === "string" &&
      details.asyncId !== ""
        ? details.asyncId
        : undefined;
    if (asyncId === undefined) {
      backgroundRuns.delete(run.requestId);
      if (run.cancelPending) {
        emitCancelled(run);
        return;
      }
      pi.events.emit(CH.runRejected, {
        ...newEnvelope(nowFn),
        inReplyTo: run.requestMessageId,
        workflowRunId: run.workflowRunId,
        issueId: run.issueId,
        leaseEpoch: run.leaseEpoch,
        executorId: PI_SUBAGENTS_EXECUTOR_ID,
        reason:
          typeof payload.errorText === "string" && payload.errorText.length > 0
            ? `upstream: ${payload.errorText}`
            : "upstream returned no background launch receipt",
      });
      return;
    }
    run.background = { asyncId };
    accept(run);
    // A cancel that arrived before the receipt had nothing to address.
    if (run.cancelPending) interruptUpstream(asyncId);
  }

  // ---- upstream: async-complete → run:completed for a background run ----
  unsubs.push(
    pi.events.on(UPSTREAM_EVENTS.asyncComplete, (data) => {
      if (!data || typeof data !== "object") return;
      const event = data as {
        id?: unknown;
        runId?: unknown;
        success?: unknown;
        state?: unknown;
      };
      // Matched by the upstream run id of a receipt this bridge holds. An
      // event for anything else (the user's own background runs, a repeat
      // for a run already reported) changes nothing.
      for (const run of backgroundRuns.values()) {
        const asyncId = run.background?.asyncId;
        if (
          asyncId === undefined ||
          (asyncId !== event.runId && asyncId !== event.id)
        ) {
          continue;
        }
        backgroundRuns.delete(run.requestId);
        if (run.cancelPending) {
          emitCancelled(run);
          return;
        }
        const children = (data as { results?: unknown }).results;
        if (Array.isArray(children) && children.length === 1) {
          observeChild(run, undefined, children[0]);
        }
        const succeeded = event.success === true;
        const state = typeof event.state === "string" ? event.state : "unknown";
        // No structured result on purpose: the step reports through the
        // outcome tool, and this only says that it ended and how.
        const completed: RunCompletedT & { workspace?: BridgedWorkspace } = {
          ...newEnvelope(nowFn),
          workflowRunId: run.workflowRunId,
          executionId: run.executionId,
          issueId: run.issueId,
          leaseEpoch: run.leaseEpoch,
          outcome: succeeded ? "success" : "failure",
          artifacts: [],
          evidence: [
            succeeded
              ? "upstream background run completed"
              : `upstream background run did not complete successfully (state: ${state})`,
          ],
          ...(!succeeded
            ? { executionError: `upstream background run ended ${state}` }
            : {}),
          provenance: {
            harness: "pi-subagents",
            ...(typeof run.params.context === "string"
              ? { context: run.params.context }
              : {}),
          },
          ...(run.workspace ? { workspace: run.workspace } : {}),
        };
        pi.events.emit(CH.runCompleted, completed);
        return;
      }
    }),
  );
  unsubs.push(
    pi.events.on(UPSTREAM_EVENTS.foregroundComplete, (data) => {
      if (!data || typeof data !== "object") return;
      const event = data as {
        runId?: unknown;
        taskIndex?: unknown;
        state?: unknown;
        source?: unknown;
      };
      if (
        event.source !== "foreground" ||
        event.taskIndex !== 0 ||
        !["complete", "completed", "failed", "paused", "stopped"].includes(
          String(event.state),
        )
      )
        return;
      for (const run of runs.values()) {
        if (!run.detached?.runId || run.detached.runId !== event.runId)
          continue;
        runs.delete(run.requestId);
        if (run.cancelPending) emitCancelled(run);
        queueMicrotask(launchNext);
        break;
      }
    }),
  );

  return {
    active: () => true,
    activeRunCount: () => runs.size,
    backgroundRunCount: () => backgroundRuns.size,
    teardown: () => {
      for (const off of unsubs) off();
      unsubs.length = 0;
      runs.clear();
      // Background children are left running: they belong to closed issues
      // and report through the outcome tool, not through this bridge.
      backgroundRuns.clear();
    },
  };
}
