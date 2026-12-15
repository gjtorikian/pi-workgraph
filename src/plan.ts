/**
 * Structured plans: validation, comment persistence, and the prompt-ready
 * rendering handed to the implementer.
 *
 * This module is `src/verdict.ts` for the planner tier, and deliberately
 * mirrors it decision-for-decision:
 *
 * TRANSPORT: protocol-v1 schemas are non-strict, so a planner completion
 * carries its plan as an extra `plan` field on `run:completed` — no protocol
 * change on the RETURN path. (The outbound path does add one optional
 * `plan` string to `run:request`, which an older adapter simply ignores.)
 * An invalid plan causes zero state change: the coordinator discards the
 * attempt and audits it, exactly as it does for an invalid verdict.
 *
 * PERSISTENCE follows the audit-trail pattern: one machine-readable comment
 * per plan under a stable prefix, written fire-and-forget, read back via
 * `listComments`. Metadata is NOT an event store — only the compact summary
 * lands in `workgraph_plan_summary`, riding the same `setMetadata` call as
 * the phase transition.
 *
 * The Inbox summary is short. The approved steps must survive storage and
 * dispatch intact. Budget the complete plan before accepting it so that a
 * long individual step cannot lose a fixture, command or constraint.
 *
 * TWO AUDIENCES: `renderPlan` is what an implementer receives;
 * `renderPlanForReview` is what a human approving the plan reads — the same
 * text plus the gaps of a plan critique (`src/critique.ts`). They share one
 * private line builder, and only the human-only function accepts a critique,
 * so no call to `renderPlan` can leak one into a prompt.
 *
 * WHAT A PLAN IS NOT: it is evidence, never authority. The core does not
 * interpret steps and does not let a planner's `acceptanceCriteria`
 * overwrite the approved criteria on the issue — a planner that could
 * rewrite its own bar would defeat the judgment gate.
 *
 * THE ONE THING THE CORE READS: the file paths among a plan's `targets`
 * ({@link planPathTargets}). Once a human approved the plan at the plan
 * gate, the `scope` guard (`src/guards.ts`) compares the change against
 * them. Only then: a plan nobody approved binds nothing.
 */
import { Value } from "typebox/value";
import { addComment, listComments } from "./store.ts";
import type { PlanCritiqueT, PlanStepT, PlanT } from "./types.ts";
import { Plan } from "./types.ts";

/** Prefix on every plan comment; tests and humans grep for it. */
export const PLAN_PREFIX = "workgraph-plan";

/** Cap on steps persisted per plan (the rest fold into a count). */
export const MAX_STEPS = 50;

/** Limit for a target label and compact critique text. */
export const MAX_STEP_CHARS = 400;

/** Cap on `targets` entries kept per step. */
export const MAX_TARGETS = 20;

/** Marker appended to truncated strings. */
export const TRUNCATION_MARKER = "…[truncated]";

/** Cap on the compact `workgraph_plan_summary` metadata value. */
export const MAX_SUMMARY_CHARS = 160;

/** Cap on the rendered plan text handed to an executor. */
export const MAX_RENDER_CHARS = 48_000;

/**
 * Cap on the plan text rendered for a human reviewer. Larger than the prompt
 * cap so the gaps of a full critique cannot push the last ones past the
 * truncation point.
 */
export const MAX_REVIEW_RENDER_CHARS = MAX_RENDER_CHARS + 2000;

/** Thrown when a reported plan payload fails schema validation. */
export class PlanError extends Error {
  readonly detail: string;

  constructor(detail: string) {
    super(`Invalid plan payload: ${detail}`);
    this.name = "PlanError";
    this.detail = detail;
  }
}

/**
 * Validate a reported plan payload. Returns the typed plan or throws
 * {@link PlanError}; a missing payload (`undefined`) is invalid — the
 * coordinator never infers a plan from silence, the same way the judgment
 * gate never infers a verdict from it.
 *
 * A plan with zero steps is REJECTED: an executor that answers the planner
 * role owes a plan, and an empty one is indistinguishable from a planner
 * that did nothing — which would otherwise hand the implementer an empty
 * prompt section and look like a successful tier.
 */
export function parsePlan(raw: unknown): PlanT {
  if (Value.Check(Plan, raw)) {
    if (raw.steps.length === 0) {
      throw new PlanError("plan carries no steps");
    }
    if (raw.steps.length > MAX_STEPS || (raw.risks?.length ?? 0) > MAX_STEPS) {
      throw new PlanError(`shorten the plan to at most ${MAX_STEPS} steps and ${MAX_STEPS} risks`);
    }
    for (const { targets = [] } of raw.steps) {
      if (targets.length > MAX_TARGETS || targets.some((t) => t.length > MAX_STEP_CHARS)) {
        throw new PlanError(
          `use at most ${MAX_TARGETS} file targets per step, each at most ${MAX_STEP_CHARS} characters`,
        );
      }
    }
    if (planLines(raw).join("\n").length > MAX_RENDER_CHARS) {
      throw new PlanError(`shorten the complete plan to ${MAX_RENDER_CHARS} characters before implementation`);
    }
    return raw;
  }
  const detail = [...Value.Errors(Plan, raw)]
    .slice(0, 3)
    .map((e) => `${e.instancePath || "/"} ${e.message}`)
    .join("; ");
  throw new PlanError(detail || "schema mismatch");
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, max) + TRUNCATION_MARKER;
}

function capStep(step: PlanStepT): PlanStepT {
  return {
    description: truncate(step.description, MAX_RENDER_CHARS),
    ...(step.targets !== undefined
      ? {
          targets: step.targets
            .slice(0, MAX_TARGETS)
            .map((t) => truncate(t, MAX_STEP_CHARS)),
        }
      : {}),
    ...(step.rationale !== undefined
      ? { rationale: truncate(step.rationale, MAX_RENDER_CHARS) }
      : {}),
  };
}

/**
 * Cap a plan for persistence. Unlike `canonicalFindings`, step ORDER IS
 * MEANING here — a plan is a sequence, so this never sorts. That asymmetry
 * with the verdict path is deliberate: findings are a set (and are sorted so
 * two verdicts fingerprint identically regardless of arrival order), steps
 * are a list.
 */
export function cappedSteps(steps: readonly PlanStepT[]): PlanStepT[] {
  return steps.map(capStep);
}

/**
 * The compact summary written to `workgraph_plan_summary` metadata: step
 * count plus the first step's description, capped.
 */
export function planSummary(plan: PlanT): string {
  const head = plan.summary ?? plan.steps[0]?.description;
  const parts = [`${plan.steps.length} step${plan.steps.length === 1 ? "" : "s"}`];
  if (head) parts.push(head);
  return truncate(parts.join(": "), MAX_SUMMARY_CHARS);
}

/**
 * Render a plan as the prompt-ready text attached to downstream
 * `run:request`s. Numbered so the implementer can report progress against
 * step numbers. New plans must fit before the coordinator accepts them.
 * Keep the final bound for imported and legacy records.
 *
 * Risks are rendered LAST and labelled advisory: they are the planner's open
 * questions, not instructions, and an implementer that treats them as work
 * items would expand scope past what was approved.
 */
export function renderPlan(plan: PlanT): string {
  return truncate(planLines(plan).join("\n"), MAX_RENDER_CHARS);
}

/** Reviewer notes the human-only render threads through {@link planLines}. */
interface ReviewNotes {
  /** 1-based step number → notes printed directly under that step's own lines. */
  byStep: ReadonlyMap<number, readonly string[]>;
  /** Notes about the plan as a whole, printed after the last step. */
  wholePlan: readonly string[];
}

/**
 * The one line builder behind {@link renderPlan} and
 * {@link renderPlanForReview}, so the two can never drift on step
 * formatting. Private on purpose: `notes` is how critique text reaches a
 * rendering, and the exported implementer-facing function has no parameter
 * that could carry it. With no notes the output is `renderPlan`'s, line for
 * line.
 */
function planLines(plan: PlanT, notes?: ReviewNotes): string[] {
  const lines: string[] = [];
  if (plan.summary) lines.push(plan.summary, "");
  if (plan.acceptanceCriteria) {
    lines.push(
      "Acceptance criteria (as refined by the planner; the approved criteria on the issue remain authoritative):",
      plan.acceptanceCriteria,
      "",
    );
  }
  lines.push("Steps:");
  const steps = cappedSteps(plan.steps).slice(0, MAX_STEPS);
  steps.forEach((step, i) => {
    lines.push(`${i + 1}. ${step.description}`);
    if (step.targets && step.targets.length > 0) {
      lines.push(`   targets: ${step.targets.join(", ")}`);
    }
    if (step.rationale) lines.push(`   why: ${step.rationale}`);
    for (const note of notes?.byStep.get(i + 1) ?? []) lines.push(`   ? ${note}`);
  });
  const folded = plan.steps.length - steps.length;
  if (folded > 0) lines.push(`… and ${folded} further step(s), folded.`);
  if (notes && notes.wholePlan.length > 0) {
    lines.push("", "Plan as a whole:");
    for (const note of notes.wholePlan) lines.push(`? ${note}`);
  }
  if (plan.risks && plan.risks.length > 0) {
    lines.push("", "Open questions from the planner (advisory — not work items):");
    for (const risk of plan.risks.slice(0, MAX_STEPS)) {
      lines.push(`- ${truncate(risk, MAX_RENDER_CHARS)}`);
    }
  }
  return lines;
}

/**
 * HUMAN-ONLY. The same text as {@link renderPlan}, with each critique gap on
 * its own line under the step it names, prefixed `   ? `. A gap with no
 * step, or one naming a step outside the rendered range (past the end of the
 * plan, or folded past {@link MAX_STEPS}), follows the last step under a
 * `Plan as a whole:` line with its step number kept in the text — step
 * routing never drops a gap. The render is still bounded by
 * {@link MAX_REVIEW_RENDER_CHARS}, so on a plan whose own text exceeds that
 * cap the tail is cut, late gaps included. Gaps keep the critic's order.
 *
 * Each note is flattened to ONE line first. A critic's line break would
 * otherwise start a line without the `?` prefix, and a note such as
 * "…\n6. Deploy to prod" would read as a plan step in the approval view.
 *
 * Never pass the result to an executor: a critique is advice for the human
 * approving the plan, and an implementer that read the gaps would treat a
 * critic's questions as instructions. With no critique, or one with no gaps,
 * this returns exactly `renderPlan(plan)`.
 */
export function renderPlanForReview(plan: PlanT, critique?: PlanCritiqueT): string {
  if (!critique || critique.gaps.length === 0) return renderPlan(plan);
  const rendered = Math.min(plan.steps.length, MAX_STEPS);
  const byStep = new Map<number, string[]>();
  const wholePlan: string[] = [];
  for (const gap of critique.gaps) {
    const note = gap.note.replace(/\s+/g, " ").trim();
    if (gap.step === undefined) {
      wholePlan.push(note);
    } else if (!Number.isInteger(gap.step) || gap.step < 1 || gap.step > rendered) {
      // Not a rendered step: keep the number so the reader can still place it.
      wholePlan.push(`(step ${gap.step}) ${note}`);
    } else {
      const notes = byStep.get(gap.step);
      if (notes) notes.push(note);
      else byStep.set(gap.step, [note]);
    }
  }
  return truncate(planLines(plan, { byStep, wholePlan }).join("\n"), MAX_REVIEW_RENDER_CHARS);
}

/**
 * Persist one plan as a machine-readable comment:
 * `workgraph-plan plan {json}` — steps capped/truncated, extra context
 * (`details`: workflowRunId, executionId, planner provenance, attempt)
 * folded in. Resolves (never rejects) even when the write fails, mirroring
 * `recordLeaseEvent`: a broken comment surface must not take the lifecycle
 * down.
 */
export async function recordPlan(
  cwd: string,
  issueId: string,
  plan: PlanT,
  details: Record<string, unknown>,
  actor?: string,
): Promise<void> {
  const capped = cappedSteps(plan.steps);
  const folded = capped.length - MAX_STEPS;
  const payload = {
    ...details,
    summary: planSummary(plan),
    ...(plan.summary !== undefined ? { description: truncate(plan.summary, MAX_RENDER_CHARS) } : {}),
    steps: capped.slice(0, MAX_STEPS),
    ...(folded > 0 ? { foldedSteps: folded } : {}),
    ...(plan.acceptanceCriteria !== undefined
      ? { acceptanceCriteria: truncate(plan.acceptanceCriteria, MAX_RENDER_CHARS) }
      : {}),
    ...(plan.risks !== undefined
      ? {
          risks: plan.risks
            .slice(0, MAX_STEPS)
            .map((r) => truncate(r, MAX_RENDER_CHARS)),
        }
      : {}),
  };
  const text = `${PLAN_PREFIX} plan ${JSON.stringify(payload)}`;
  try {
    await addComment(cwd, issueId, text, actor);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    // Loud, but non-blocking — the lifecycle proceeds without the trail.
    console.error(`[pi-workgraph] PLAN WRITE FAILED (${issueId}): ${msg}`);
  }
}

/**
 * The most recently recorded plan for an issue, rebuilt from the comment
 * trail — what `workgraph_approve_plan` shows a human and what the claim
 * path attaches to the implementation run once the plan is approved.
 * Undefined when no parseable plan comment exists.
 */
export async function latestPlan(cwd: string, issueId: string): Promise<PlanT | undefined> {
  const comments = await listComments(cwd, issueId);
  const marker = `${PLAN_PREFIX} plan `;
  for (let i = comments.length - 1; i >= 0; i--) {
    const text = comments[i]!.text;
    if (!text.startsWith(marker)) continue;
    try {
      const payload = JSON.parse(text.slice(marker.length)) as Record<string, unknown>;
      const plan: PlanT = {
        steps: Array.isArray(payload.steps) ? (payload.steps as PlanStepT[]) : [],
        ...(typeof payload.description === "string" ? { summary: payload.description } : {}),
        ...(typeof payload.acceptanceCriteria === "string"
          ? { acceptanceCriteria: payload.acceptanceCriteria }
          : {}),
        ...(Array.isArray(payload.risks) ? { risks: payload.risks as string[] } : {}),
      };
      return Value.Check(Plan, plan) && plan.steps.length > 0 ? plan : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** What a model tends to wrap a path in, or leave after it. */
const TARGET_WRAPPING = /^[`'"<]+|[`'">,;.]+$/g;

/** `:42` or `:42:7` after a path. */
const TARGET_LINE_SUFFIX = /:\d+(?::\d+)?$/;

/**
 * One target as a repository path, or undefined when it does not read as
 * one. A target is path-like when it has no whitespace and no parenthesis
 * and either contains a `/` or ends in a file extension: `src/a.ts`,
 * `src/lib/`, `docs/*.md` and `package.json` are, `parseConfig()`,
 * `RetryPolicy` and `the retry loop` are not. What a model adds around a
 * path is removed first: backticks and quotes, a trailing comma or period,
 * a leading `./`, a `:line` suffix.
 */
function pathTarget(raw: string): string | undefined {
  let target = raw.trim().replace(TARGET_WRAPPING, "").trim();
  if (target.endsWith(TRUNCATION_MARKER)) return undefined; // a cut path names nothing
  target = target.replace(TARGET_LINE_SUFFIX, "");
  while (target.startsWith("./")) target = target.slice(2);
  target = target.replace(/\/{2,}/g, "/");
  if (target === "" || /[\s()]/.test(target)) return undefined;
  const last = target.slice(target.lastIndexOf("/") + 1);
  const hasExtension = /\.[A-Za-z0-9_-]+$/.test(last);
  if (!target.includes("/") && !hasExtension) return undefined;
  return target;
}

/**
 * The path-like targets of a plan, each once, in plan order: what the
 * `scope` guard holds an approved plan to. Symbol names and prose are
 * dropped. An absolute path is returned as written; the caller that knows
 * the repository makes it relative.
 *
 * Read from the plan as recorded, so the recording caps apply: at most
 * {@link MAX_TARGETS} per step and {@link MAX_STEPS} steps.
 */
export function planPathTargets(plan: PlanT): string[] {
  const targets: string[] = [];
  for (const step of plan.steps) {
    for (const raw of step.targets ?? []) {
      const target = pathTarget(raw);
      if (target !== undefined && !targets.includes(target)) targets.push(target);
    }
  }
  return targets;
}
