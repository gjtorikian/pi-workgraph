/**
 * Shared data shapes and tool parameter schemas for pi-workgraph.
 *
 * the store guarantees five fields on every issue (`id`, `title`, `status`,
 * `priority`, `issue_type`); everything else is optional — issues created
 * with a bare the store omit assignee, description, metadata, etc.
 * Treating any non-guaranteed field as required is how prior art crashed on
 * minimally-populated issues.
 */
import { StringEnum } from "./schema.ts";
import { type Static, Type } from "typebox";

/** A reference to another issue inside a `dependencies` array. */
export interface WorkIssueRef {
  id: string;
  title?: string;
  status?: string;
  priority?: number;
  issue_type?: string;
  dependency_type?: string;
}

/** An issue as returned by `the store ... --json`. */
export interface WorkIssue {
  id: string;
  title: string;
  status: string;
  priority: number;
  issue_type: string;
  assignee?: string;
  owner?: string;
  description?: string;
  notes?: string;
  labels?: string[];
  metadata?: Record<string, unknown>;
  dependencies?: WorkIssueRef[];
  created_at?: string;
  created_by?: string;
  updated_at?: string;
  closed_at?: string;
  close_reason?: string;
  schema_version?: number;
  /** the store's native acceptance-criteria field (`--acceptance`, the store >= 1.1.2). */
  acceptance_criteria?: string;
}

/**
 * Lease state attached to claimed issues, stored in issue metadata. These
 * three key names are the frozen interop surface; renaming one in a future
 * release is a breaking protocol change.
 */
export interface LeaseFields {
  /** workerId() of the holder */
  lease_holder: string;
  /** fencing token — integer, monotonic per issue, never resets */
  lease_epoch: number;
  /** RFC3339 UTC, second precision */
  lease_expires_at: string;
}

/** The lease metadata keys, in one place (release unsets a subset of these). */
export const LEASE_HOLDER_KEY = "lease_holder";
export const LEASE_EPOCH_KEY = "lease_epoch";
export const LEASE_EXPIRES_AT_KEY = "lease_expires_at";

/**
 * The explicit identity a lease operation acts as. Lease functions have ZERO
 * ambient identity — callers always thread one of these (built from
 * `defaultLeaseActor()` until phase 2 starts generating workflow-run
 * holders), so the interactive session's lifetime never silently becomes the
 * lease's lifetime.
 */
export interface LeaseActor {
  /** Value written to the lease_holder metadata key. */
  holder: string;
  /** the store actor for audit attribution (may differ from holder: the initiator). */
  bdActor: string;
}

/** Prefix of generated workflow-run lease holders (phase 2+). */
export const WORKFLOW_RUN_PREFIX = "workgraph-run/";

/** Mint a fresh workflow-run holder id, e.g. `workgraph-run/6f9a…`. */
export function newWorkflowRunId(): string {
  return `${WORKFLOW_RUN_PREFIX}${crypto.randomUUID()}`;
}

/**
 * Lifecycle metadata keys the coordinator writes (README "Durable lifecycle
 * metadata"). Intent (`workgraph_workflow_run_id` + `workgraph_executor_id`)
 * is persisted BEFORE a run request is emitted, so a crash between claim and
 * accept is reconcilable (phase 4) and never orphans silently.
 */
/** Current operation within a phase, bound to one lease. Display only. */
export const WORKGRAPH_OPERATION_KEY = "workgraph_operation";
export const WORKGRAPH_PHASE_KEY = "workgraph_phase";
export const WORKGRAPH_WORKFLOW_RUN_ID_KEY = "workgraph_workflow_run_id";
export const WORKGRAPH_EXECUTOR_ID_KEY = "workgraph_executor_id";
export const WORKGRAPH_LIFECYCLE_VERSION_KEY = "workgraph_lifecycle_version";
export const WORKGRAPH_ATTEMPT_KEY = "workgraph_attempt";
export const WORKGRAPH_RISK_TIER_KEY = "workgraph_risk_tier";
export const WORKGRAPH_WORKFLOW_CLASS_KEY = "workgraph_workflow_class";
export const WORKGRAPH_ACTIVE_EXECUTION_ID_KEY = "workgraph_active_execution_id";
export const WORKGRAPH_AUTHOR_PROVENANCE_KEY = "workgraph_author_provenance";
export const WORKGRAPH_LAST_VERDICT_KEY = "workgraph_last_verdict";
export const WORKGRAPH_FAILURE_FINGERPRINT_KEY = "workgraph_failure_fingerprint";
export const WORKGRAPH_PLAN_SUMMARY_KEY = "workgraph_plan_summary";
export const WORKGRAPH_PLANNER_PROVENANCE_KEY = "workgraph_planner_provenance";
/** Set when a human approved the recorded plan; the next claim implements it. */
export const WORKGRAPH_PLAN_APPROVED_KEY = "workgraph_plan_approved";
/** Human feedback from a rejected plan, handed to the next planner run. */
export const WORKGRAPH_PLAN_FEEDBACK_KEY = "workgraph_plan_feedback";
/** Compact summary of the advisory critique of the parked plan ("" when none was attempted). */
export const WORKGRAPH_PLAN_CRITIQUE_KEY = "workgraph_plan_critique";
/** A parked run's question to the human (set with `workgraph_decision_pending`). */
export const WORKGRAPH_DECISION_QUESTION_KEY = "workgraph_decision_question";
/** The human's answer (workgraph_answer_decision); attached to every later run of the issue. */
export const WORKGRAPH_DECISION_ANSWER_KEY = "workgraph_decision_answer";
/** An optional full local commit ID for a new isolated implementation worktree. */
export const WORKGRAPH_START_COMMIT_KEY = "workgraph_start_commit";
/** Optional pinned second parent for an in-progress merge in the worktree. */
export const WORKGRAPH_MERGE_PARENT_KEY = "workgraph_merge_parent";

/**
 * Tree-binding keys (`src/snapshot.ts`): where an issue's work lives and the
 * git trees its proof records name. All scalar strings; a cleared key holds
 * "". Not to be confused with `workgraph_workspace_run_id`, which names the
 * RUN whose retained worktree a human follow-up reuses.
 */
/** The directory the implementer's work was reported in. The base below belongs to it. */
export const WORKGRAPH_WORKSPACE_PATH_KEY = "workgraph_workspace_path";
/** The commit (an anchored snapshot, or the reported base revision) the work started from. */
export const WORKGRAPH_BASE_COMMIT_KEY = "workgraph_base_commit";
/** The tree of {@link WORKGRAPH_BASE_COMMIT_KEY}. */
export const WORKGRAPH_BASE_TREE_KEY = "workgraph_base_tree";
/** The anchored snapshot of the latest implementation or revision result. */
export const WORKGRAPH_RESULT_COMMIT_KEY = "workgraph_result_commit";
/** The tree of {@link WORKGRAPH_RESULT_COMMIT_KEY}: what the verdict judges. */
export const WORKGRAPH_RESULT_TREE_KEY = "workgraph_result_tree";
/** The tree the close stamp accepted. */
export const WORKGRAPH_ACCEPTED_TREE_KEY = "workgraph_accepted_tree";
/** The tree after finalization, written only when finalization changed it. */
export const WORKGRAPH_FINALIZED_TREE_KEY = "workgraph_finalized_tree";

/** Every tree-binding key, for the one writer that clears them all (override release). */
export const WORKGRAPH_TREE_BINDING_KEYS: readonly string[] = [
  WORKGRAPH_WORKSPACE_PATH_KEY,
  WORKGRAPH_BASE_COMMIT_KEY,
  WORKGRAPH_BASE_TREE_KEY,
  WORKGRAPH_RESULT_COMMIT_KEY,
  WORKGRAPH_RESULT_TREE_KEY,
  WORKGRAPH_ACCEPTED_TREE_KEY,
  WORKGRAPH_FINALIZED_TREE_KEY,
];

/**
 * Check keys (`src/check.ts`). The check command and the waiver are set by a
 * human through create, approve or split and are mutually exclusive; a
 * cleared key holds "". The command is always stored as a string, so `true`
 * (the shell builtin) stays a command and never becomes a boolean.
 */
/** The shell command the core runs against the result tree. */
export const WORKGRAPH_CHECK_KEY = "workgraph_check";
/** Why no check applies to this issue, in the approver's words. */
export const WORKGRAPH_CHECK_WAIVER_KEY = "workgraph_check_waiver";
/** Digest of the bar frozen at the latest claim (the bar itself is in the `bar-frozen` event). */
export const WORKGRAPH_BAR_DIGEST_KEY = "workgraph_bar_digest";

/**
 * Diff-guard keys (`src/guards.ts`). The first two hold a comma-joined list
 * of guard gate names; a cleared key holds "". They outlive a claim on
 * purpose: a guard gets one revision round per issue, and a human's
 * allowance covers the gate for the rest of the issue. Only an override
 * release clears them.
 */
/** The guards whose one revision round was already spent on this issue. */
export const WORKGRAPH_GUARD_ROUNDS_KEY = "workgraph_guard_rounds";
/** The guards a human allowed for this issue (the answer `allow` to a guard question). */
export const WORKGRAPH_GUARD_ALLOWED_KEY = "workgraph_guard_allowed";
/** Who gave the latest allowance: the actor of that `workgraph_answer_decision` call. */
export const WORKGRAPH_GUARD_ALLOWED_BY_KEY = "workgraph_guard_allowed_by";
/**
 * The guards a pending decision is about, written by the core with the
 * question. It is what makes a question a guard question: an executor's own
 * question clears it, so text that merely reads like a guard question can
 * never turn the answer `allow` into an allowance.
 */
export const WORKGRAPH_DECISION_GATE_KEY = "workgraph_decision_gate";

/** Every diff-guard key, for the one writer that clears them all (override release). */
export const WORKGRAPH_GUARD_KEYS: readonly string[] = [
  WORKGRAPH_GUARD_ROUNDS_KEY,
  WORKGRAPH_GUARD_ALLOWED_KEY,
  WORKGRAPH_GUARD_ALLOWED_BY_KEY,
  WORKGRAPH_DECISION_GATE_KEY,
];

/**
 * Outcome keys (`src/outcome.ts`): what happened to accepted work after it
 * closed. All scalar strings; a cleared key holds "". They describe ONE
 * close, so an override release clears them with the keys above: an issue
 * that is closed again starts with no outcome.
 */
/** The latest recorded outcome, compact: `clean`, `needed_fixes:2`, `abandoned`, `unknown`. */
export const WORKGRAPH_OUTCOME_KEY = "workgraph_outcome";
/** `pending` while an outcome step is expected to report, `recorded` once an outcome exists. */
export const WORKGRAPH_OUTCOME_STATUS_KEY = "workgraph_outcome_status";
/** The execution of the outcome step launched for the latest close. */
export const WORKGRAPH_OUTCOME_EXECUTION_ID_KEY = "workgraph_outcome_execution_id";
/** ISO time after which a pending outcome is recorded as `unknown`. */
export const WORKGRAPH_OUTCOME_DEADLINE_KEY = "workgraph_outcome_deadline";

/** Every outcome key, for the one writer that clears them all (override release). */
export const WORKGRAPH_OUTCOME_KEYS: readonly string[] = [
  WORKGRAPH_OUTCOME_KEY,
  WORKGRAPH_OUTCOME_STATUS_KEY,
  WORKGRAPH_OUTCOME_EXECUTION_ID_KEY,
  WORKGRAPH_OUTCOME_DEADLINE_KEY,
];

/**
 * The lifecycle phase union (README "Durable lifecycle metadata"). the store'
 * four native statuses stay untouched; this is workgraph semantics stored in
 * `workgraph_phase`. Legal edges live in `src/lifecycle.ts`'s LEGAL table.
 */
export type WorkgraphPhase =
  | "draft"
  | "ready"
  | "planning"
  | "plan_review"
  | "implementing"
  | "reviewing"
  | "revising"
  | "verifying"
  | "accepted"
  | "escalated";

/** Per-issue execution topology, orthogonal to judgment risk. */
export const WorkflowClass = StringEnum(["oneshot", "reviewed", "planned"]);
export type WorkflowClassT = "oneshot" | "reviewed" | "planned";

/** Existing/unclassified lifecycle work takes the conservative reviewed path. */
export const DEFAULT_WORKFLOW_CLASS: WorkflowClassT = "reviewed";

// ---------------------------------------------------------------------------
// Identity seam (phase 3). Three nominal identity shapes plus the provider
// interface the coordinator consumes; `localIdentityProvider()` in
// identity.ts is the default (workerId-backed) implementation.
// ---------------------------------------------------------------------------

/** The human/session that initiated coordination (the store actor attribution). */
export interface InitiatorIdentity {
  kind: "initiator";
  id: string;
}

/** A generated workflow-run identity — the lease holder for delegated work. */
export interface WorkflowRunIdentity {
  kind: "workflow-run";
  id: string;
}

/** An executor adapter's advertised identity. */
export interface ExecutorIdentity {
  kind: "executor";
  id: string;
}

/** Mints the identities coordination acts as; injectable for tests/harnesses. */
export interface IdentityProvider {
  initiator(): InitiatorIdentity;
  newWorkflowRun(): WorkflowRunIdentity;
}

/**
 * A held lease as tracked by the holder. `epoch` is the fencing token: every
 * holder write first re-reads the issue and verifies this epoch is still
 * current; a stale holder that wakes up after a reclaim finds a higher epoch
 * and aborts.
 */
export interface Lease {
  issueId: string;
  epoch: number;
  /** RFC3339 expiry as last written by this holder. */
  expiresAt: string;
}

/** Audit-trail event kinds for lease transitions. */
export type LeaseEvent =
  | "claim"
  | "renew"
  | "release"
  | "expire-detected"
  | "reclaim"
  | "lost-acquisition-race"
  /** A holder's heartbeat discovered its lease was reclaimed (Phase 3 dispatch). */
  | "fencing-loss"
  /** Coordinator (phase 2): the executor rejected the run request. */
  | "executor-rejected"
  /** Coordinator (phase 2): no accept/reject inside the deadline — released. */
  | "accept-timeout"
  /** Coordinator (phase 2): a fenced run:completed landed; issue → reviewing.
   *  An implementer or revision completion also carries `workspacePath` and,
   *  when a result snapshot was taken, its `tree`. */
  | "run-completed"
  /** Tree binding: the workspace no longer matched the recorded result tree
   *  and was snapshotted again; the new tree goes back through review. */
  | "workspace-changed"
  /** Coordinator (phase 2): a run:completed failed the fencing triple — ignored. */
  | "stale-result-rejected"
  /** workgraph_approve: draft/legacy issue approved into the ready phase. */
  | "approve"
  /** workgraph_override: audited human close/release bypassing phase guards. */
  | "override"
  /** Judgment (phase 3): a review was discarded (non-independent or invalid). */
  | "review-rejected"
  /** Judgment (phase 3): a reviewer completion carried no parseable verdict. */
  | "verdict-invalid"
  /** Planner tier: a planner completion carried no parseable plan. */
  | "plan-invalid"
  /** Plan critique: a critic's gaps were recorded against a plan. */
  | "plan-critique"
  /** Plan critique: the critique could not be obtained; the plan parked without one. */
  | "plan-critique-unavailable"
  /** Planner tier: a plan was recorded and parked for human review. */
  | "plan-review"
  /** workgraph_approve_plan: a human approved the recorded plan. */
  | "plan-approved"
  /** workgraph_approve_plan: a human rejected the plan; it re-plans with feedback. */
  | "plan-rejected"
  /** One-shot work failed and was promoted to the reviewed workflow. */
  | "workflow-promoted"
  /** Successful one-shot work closed without an independent review. */
  | "oneshot-closed"
  /** Judgment (phase 3): blocking verdict → a revision run was requested. */
  | "revision-requested"
  /** Judgment (phase 3): escalated (fingerprint repeat, bounds, no reviewer). */
  | "escalated"
  | "decision-needed"
  /** workgraph_answer_decision: a human answered the parked question. */
  | "decision-answered"
  /** Judgment (phase 3): verdict passed the gate — issue accepted and closed. */
  | "judgment-closed"
  | "finalization-completed"
  /** Recovery (phase 4): a persisted run was re-adopted after a restart. */
  | "re-adopted"
  /** Recovery (phase 4): a persisted run was abandoned (missing, unreachable,
   *  status timeout, or no recorded execution) — left for the TTL sweep. */
  | "recovery-abandoned"
  /** Shutdown (phase 4): run:cancel went unacknowledged — heartbeat stopped,
   *  lease left INTACT for TTL reclaim (never released under a live mutator). */
  | "abandoned-unacked-cancel"
  /** Phase 4: best-effort run:cancel published for a recorded execution. */
  | "cancel-published"
  /** The bar a run is judged against (risk tier, gate policy, criteria, check
   *  or waiver) was captured at claim. Carries the bar and its digest; a
   *  restart rebuilds the run's bar from it. */
  | "bar-frozen"
  /** The issue or the configuration no longer matches the frozen bar. Names
   *  the fields that differ. The run keeps the frozen bar; the change
   *  applies to the next claim. */
  | "bar-changed"
  /** Judgment: the second look at a reviewer's blocking findings could not
   *  be obtained (rejected, not accepted or not finished in time, a failed
   *  or non-independent completion, an invalid answer). The blockers stand. */
  | "recheck-failed"
  /** The caller-defined outcome step was accepted by an executor for a
   *  closed issue. Carries its execution id and the deadline after which a
   *  silent step is recorded as `unknown`. No lease is held for it. */
  | "outcome-launched"
  /** An outcome record was written for a closed issue: by the outcome tool,
   *  or by the core as `unknown` when the step could not run or never
   *  reported. Carries the outcome and who recorded it. */
  | "outcome-recorded";

// ---------------------------------------------------------------------------
// Verdict shapes. A reviewer completion carries a `verdict` field
// (protocol-v1 schemas are non-strict, so the extra field rides RunCompleted
// untouched); `src/verdict.ts` validates it against these schemas before the
// judgment gate acts on it. A verdict is two lists: `findings`, what the
// reviewer objects to, and `criteria`, one answer per numbered acceptance
// criterion (`src/criteria.ts`). An empty `findings` list is not a pass by
// itself: the `criteria-evidence` gate reads the answers.
// ---------------------------------------------------------------------------

export const Finding = Type.Object({
  /** The acceptance criterion (or invariant) this finding is about. */
  criterion: Type.String(),
  /** `blocking` findings gate continuation when the `review` gate
   *  enforces; `advisory` findings are persisted but never block. */
  severity: StringEnum(["blocking", "advisory"]),
  note: Type.Optional(Type.String()),
  evidence: Type.Optional(Type.String()),
  /**
   * The file and 1-based line the finding points at. A reviewer's blocking
   * finding needs one that exists in the reviewed tree (here, or as the
   * first `path:line` in `evidence`); without it the core downgrades the
   * finding to advisory (`checkCitations` in `src/verdict.ts`).
   */
  citation: Type.Optional(
    Type.Object({ path: Type.String(), line: Type.Integer({ minimum: 1 }) }),
  ),
  /**
   * Who wrote the finding. `code` marks a finding the core produced itself
   * (a failed check). Never taken from a reviewer: `parseVerdict` removes
   * the field from every reported finding, so a reviewer cannot claim it.
   * `reviewer` is set by the core too, on a finding it builds from a
   * reviewer's `unmet` criterion answer.
   */
  author: Type.Optional(StringEnum(["reviewer", "code"])),
});
export type FindingT = Static<typeof Finding>;

/** A reviewer's answer to one numbered acceptance criterion. */
export const CriterionAnswer = Type.Object({
  /** The criterion's id: `C1`, `C2`, ... */
  id: Type.String(),
  /** `met` counts only with non-empty `evidence`. */
  status: StringEnum(["met", "unmet", "unanswered"]),
  /** `met`: what proves it. `unmet`: what is missing. */
  evidence: Type.Optional(Type.String()),
});
export type CriterionAnswerT = Static<typeof CriterionAnswer>;

export const Verdict = Type.Object({
  findings: Type.Array(Finding),
  /** Optional in the schema so a verdict without it still parses; a
   *  criterion with no answer is `unanswered`, never a pass. */
  criteria: Type.Optional(Type.Array(CriterionAnswer)),
  summary: Type.Optional(Type.String()),
});
export type VerdictT = Static<typeof Verdict>;

/**
 * The answer to a blocker recheck: the reviewer executor's second look at
 * the blocking findings of its own verdict, numbered as the request listed
 * them. Rides a reviewer completion as an extra `recheck` field, the way
 * the verdict rides as `verdict`.
 */
export const BlockerRecheck = Type.Object({
  answers: Type.Array(
    Type.Object({
      /** The blocker's number in the request. */
      n: Type.Integer({ minimum: 1 }),
      /** `keep`: it stands. `downgrade`: it becomes advisory. */
      decision: StringEnum(["keep", "downgrade"]),
      reason: Type.String(),
    }),
  ),
});
export type BlockerRecheckT = Static<typeof BlockerRecheck>;

// ---------------------------------------------------------------------------
// Plan shapes (planner role). Same TRANSPORT trick as the verdict: a planner
// completion carries a `plan` field on the non-strict RunCompleted schema, and
// `src/plan.ts` validates it before the plan is persisted or handed to the
// implementer. Deliberately thin — the plan is EVIDENCE the implementer reads,
// and the core does not interpret its steps. The core reads two things: the
// acceptance criteria the planner refined, because the judgment gate reviews
// against them, and the file paths among a step's `targets`, which the
// `scope` guard compares the change with once a human approved the plan
// (`src/guards.ts`).
// ---------------------------------------------------------------------------

export const PlanStep = Type.Object({
  /** One bounded unit of implementation work, in order. */
  description: Type.String(),
  /** What the step is expected to change. Entries that read as file paths
   *  are what the `scope` guard holds an approved plan to; symbol names are
   *  ignored. */
  targets: Type.Optional(
    Type.Array(Type.String(), {
      description:
        "Repository-relative file paths this step expects to change (a directory covers everything under it).",
    }),
  ),
  /** Why this step exists — the rationale the implementer would otherwise
   *  have to re-derive. */
  rationale: Type.Optional(Type.String()),
});
export type PlanStepT = Static<typeof PlanStep>;

export const Plan = Type.Object({
  steps: Type.Array(PlanStep),
  summary: Type.Optional(Type.String()),
  /**
   * Acceptance criteria the planner refined from the issue's. Recorded in the
   * plan trail for the reviewer to read; the approved criteria on the issue
   * are NOT overwritten (approval is a human gate — a planner that could
   * rewrite its own bar would defeat the judgment gate).
   */
  acceptanceCriteria: Type.Optional(Type.String()),
  /** Open questions the planner could not resolve; advisory only. */
  risks: Type.Optional(Type.Array(Type.String())),
});
export type PlanT = Static<typeof Plan>;

// ---------------------------------------------------------------------------
// Plan critique shapes (plan_critic role). Same TRANSPORT trick again: a
// critic completion carries a `critique` field on the non-strict RunCompleted
// schema, and `src/critique.ts` validates it before it is persisted. A
// critique is ADVISORY text for the human reviewing the plan — the core never
// acts on it and never forwards it to an implementer.
// ---------------------------------------------------------------------------

export const PlanGap = Type.Object({
  /** 1-based index into plan.steps. Omitted for a gap about the plan as a whole. */
  step: Type.Optional(Type.Integer({ minimum: 1 })),
  /** The question an implementer would have to answer. */
  note: Type.String({ minLength: 1 }),
});
export type PlanGapT = Static<typeof PlanGap>;

export const PlanCritique = Type.Object({
  /** What an implementer would have to guess at. Empty means build-ready. */
  gaps: Type.Array(PlanGap),
  summary: Type.Optional(Type.String()),
});
export type PlanCritiqueT = Static<typeof PlanCritique>;

// ---------------------------------------------------------------------------
// Tool parameter schemas (TypeBox). Pi validates tool-call arguments against
// these before the handler runs.
// ---------------------------------------------------------------------------

export const ReadyParams = Type.Object({
  limit: Type.Optional(
    Type.Integer({
      minimum: 1,
      maximum: 50,
      description: "Maximum number of issues to list (default 10)",
    }),
  ),
  legacy: Type.Optional(
    Type.Boolean({
      description:
        "List legacy issues (no workgraph_lifecycle_version) instead of the default approved lifecycle-v1 ready pool",
    }),
  ),
});
export type ReadyParamsT = Static<typeof ReadyParams>;

export const ClaimParams = Type.Object({
  id: Type.Optional(
    Type.String({
      description:
        "Issue id to claim. Omit to atomically claim the next ready issue.",
    }),
  ),
});
export type ClaimParamsT = Static<typeof ClaimParams>;

export const ReleaseParams = Type.Object({
  id: Type.String({ description: "Issue id to release back to the ready pool" }),
});
export type ReleaseParamsT = Static<typeof ReleaseParams>;

export const CloseParams = Type.Object({
  id: Type.String({ description: "Issue id to close" }),
  reason: Type.Optional(Type.String({ description: "Reason for closing" })),
});
export type CloseParamsT = Static<typeof CloseParams>;

export const SplitParams = Type.Object({
  id: Type.String({ description: "Parent issue id to split into child issues" }),
  children: Type.Array(
    Type.Object({
      title: Type.String({ minLength: 1, description: "Child issue title" }),
      description: Type.Optional(
        Type.String({ description: "Child issue description" }),
      ),
      priority: Type.Optional(
        Type.Integer({
          minimum: 0,
          maximum: 4,
          description: "Priority 0-4 (0 = highest); defaults to the parent's",
        }),
      ),
      acceptanceCriteria: Type.Optional(
        Type.String({
          description:
            "Acceptance criteria for the child issue, one criterion per line",
        }),
      ),
      riskTier: Type.Optional(
        StringEnum(["low", "medium", "high"], {
          description: "Judgment-gate risk tier for the child issue",
        }),
      ),
      workflowClass: Type.Optional(WorkflowClass),
      approved: Type.Optional(
        Type.Boolean({
          description:
            "Create the child already approved (lifecycle v1, phase ready) instead of draft",
        }),
      ),
      check: Type.Optional(
        Type.String({ minLength: 1, description: "Shell command the core runs against the result before review, e.g. npm test; it must exit 0. Comes from the human" }),
      ),
      checkWaiver: Type.Optional(
        Type.String({ minLength: 1, description: "Why no check applies to this work. Only on explicit human instruction, with the human's reason" }),
      ),
    }),
    { minItems: 1, maxItems: 20, description: "Child issues to create" },
  ),
});
export type SplitParamsT = Static<typeof SplitParams>;

export const HeartbeatParams = Type.Object({});
export type HeartbeatParamsT = Static<typeof HeartbeatParams>;

export const ApproveParams = Type.Object({
  id: Type.String({
    description: "Draft, legacy, or escalated issue id to approve",
  }),
  acceptanceCriteria: Type.Optional(
    Type.String({
      description:
        "Acceptance criteria recorded on the issue, one criterion per line (each line is numbered, and the reviewer must answer every one with evidence)",
    }),
  ),
  riskTier: Type.Optional(
    StringEnum(["low", "medium", "high"], {
      description:
        "Judgment-gate risk tier (default medium: every gate enforced + author independence)",
    }),
  ),
  workflowClass: Type.Optional(WorkflowClass),
  check: Type.Optional(
    Type.String({ minLength: 1, description: "Shell command the core runs against the result before review, e.g. npm test; it must exit 0. Comes from the human" }),
  ),
  checkWaiver: Type.Optional(
    Type.String({ minLength: 1, description: "Why no check applies to this work. Only on explicit human instruction, with the human's reason" }),
  ),
});
export type ApproveParamsT = Static<typeof ApproveParams>;

export const OverrideParams = Type.Object({
  id: Type.String({ description: "Issue id to override" }),
  action: StringEnum(["close", "release"], {
    description: "close the issue or release it back to the pool",
  }),
  reason: Type.String({
    minLength: 1,
    description: "REQUIRED reason, recorded in the audit trail with the actor",
  }),
});
export type OverrideParamsT = Static<typeof OverrideParams>;

export const AnswerDecisionParams = Type.Object({
  id: Type.String({ description: "Issue id whose run parked a question (phase escalated, decision pending)" }),
  answer: Type.String({
    minLength: 1,
    description: "The human's answer, handed to every later run of the issue",
  }),
});
export type AnswerDecisionParamsT = Static<typeof AnswerDecisionParams>;

export const RecordOutcomeParams = Type.Object({
  id: Type.String({ description: "Closed, accepted issue the outcome is about" }),
  outcome: StringEnum(["clean", "needed_fixes", "abandoned"], {
    description:
      "clean: the accepted work needed nothing more; needed_fixes: it needed follow-up fixes; abandoned: it was dropped or reverted",
  }),
  fixRounds: Type.Optional(
    Type.Integer({
      minimum: 0,
      description: "How many rounds of fixes the work needed after it closed (with needed_fixes)",
    }),
  ),
  summary: Type.String({
    minLength: 1,
    description: "One line on what happened after the close",
  }),
});
export type RecordOutcomeParamsT = Static<typeof RecordOutcomeParams>;

export const ScorecardParams = Type.Object({
  windowDays: Type.Optional(
    Type.Integer({
      minimum: 1,
      description: "Count issues closed within this many days (default 7)",
    }),
  ),
});
export type ScorecardParamsT = Static<typeof ScorecardParams>;

export const StatusParams = Type.Object({
  id: Type.String({ description: "Issue id to inspect" }),
});
export type StatusParamsT = Static<typeof StatusParams>;

export const GatesParams = Type.Object({
  id: Type.Optional(
    Type.String({
      description:
        "Narrow the report to one issue. Omit to report every issue in the graph.",
    }),
  ),
});
export type GatesParamsT = Static<typeof GatesParams>;

export const InitParams = Type.Object({
  prefix: Type.Optional(
    Type.String({
      description:
        "Issue-id prefix for this workspace (default: derived from the directory name)",
    }),
  ),
});
export type InitParamsT = Static<typeof InitParams>;

export const CreateParams = Type.Object({
  title: Type.String({ description: "Short issue title" }),
  description: Type.Optional(Type.String({ description: "What the work is" })),
  priority: Type.Optional(
    Type.Integer({ minimum: 0, maximum: 4, description: "0 (highest) to 4 (default 2)" }),
  ),
  issueType: Type.Optional(
    Type.String({ description: "task (default), bug, feature, chore, ..." }),
  ),
  acceptanceCriteria: Type.Optional(
    Type.String({
      description:
        "What the judgment gate checks the result against, one criterion per line (each line is numbered, and the reviewer must answer every one with evidence)",
    }),
  ),
  riskTier: Type.Optional(
    StringEnum(["low", "medium", "high"], {
      description: "Judgment-gate risk tier (default medium)",
    }),
  ),
  workflowClass: Type.Optional(
    StringEnum(["oneshot", "reviewed", "planned"], {
      description:
        "Execution topology: planned = plan first (human reviews the plan), reviewed (default) = implement then independent review, oneshot = low-risk direct",
    }),
  ),
  approve: Type.Optional(
    Type.Boolean({
      description:
        "Create the issue already approved (phase ready) so the coordinator dispatches it on the next tick",
    }),
  ),
  dependsOn: Type.Optional(
    Type.Array(Type.String(), {
      description: "Issue ids this one is blocked by",
    }),
  ),
  check: Type.Optional(
    Type.String({ minLength: 1, description: "Shell command the core runs against the result before review, e.g. npm test; it must exit 0. Comes from the human" }),
  ),
  checkWaiver: Type.Optional(
    Type.String({ minLength: 1, description: "Why no check applies to this work. Only on explicit human instruction, with the human's reason" }),
  ),
});
export type CreateParamsT = Static<typeof CreateParams>;

export const ApprovePlanParams = Type.Object({
  id: Type.String({ description: "Issue id whose plan is awaiting review (phase plan_review)" }),
  decision: StringEnum(["approve", "reject"], {
    description:
      "approve: implement this plan on the next tick; reject: plan again, with the feedback below",
  }),
  feedback: Type.Optional(
    Type.String({
      description: "What to change (handed to the next planner run on reject; recorded on approve)",
    }),
  ),
});
export type ApprovePlanParamsT = Static<typeof ApprovePlanParams>;

export const TiersParams = Type.Object({
  clear: Type.Optional(
    Type.Boolean({ description: "Clear the table stored for this repository" }),
  ),
  table: Type.Optional(
    Type.Record(
      Type.String(),
      Type.Union([
        Type.String({ description: "provider/id, * globs allowed" }),
        Type.Object({
          model: Type.String(),
          thinking: Type.Optional(
            StringEnum(["off", "minimal", "low", "medium", "high", "xhigh", "max"]),
          ),
        }),
      ]),
      {
        description:
          "Role → model table (roles: planner, implementer, reviewer, revision, verifier, finalizer, plan_critic, scout); a value is \"provider/id\" (globs allowed) or { model, thinking }",
      },
    ),
  ),
});
export type TiersParamsT = Static<typeof TiersParams>;
