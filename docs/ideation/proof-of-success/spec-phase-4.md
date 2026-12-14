# Implementation Spec: Proof of Success - Phase 4

**Contract**: ./contract.md
**Estimated Effort**: L

Phase title: **Reviewer verdict hardening**

## Technical Approach

Today a verdict is a list of complaints, and an empty list is a pass. This phase makes a pass positive: the acceptance criteria are split into numbered items, the reviewer must answer each one as met, unmet or unanswered with evidence, and code decides whether that adds up to a pass. A criterion nobody answered is never a pass.

It also protects the other direction. A reviewer's blocking finding sends work back for an implementer run and another review, so it has to be backed by the code first. Code confirms that the finding cites a file and line that exist in the reviewed tree, and then the reviewer gets one follow-up run to keep each surviving blocker with the lines that prove it, or downgrade it. Findings written by code (the failed check from phase 3, the guards in phase 5) skip both steps: their evidence is already a receipt or a diff.

Last, the review's provenance records the context it ran in, and the verdict record shows it. That is one field. The policy axis that would reject a review without a fresh context is in the Stretch tier, because the only reviewer-capable adapter launches every review fresh.

## Decisions Considered and Rejected

_Carried from the contract; consult before making gap decisions._

- **A blocking finding needs a code-checked file and line citation and then one reviewer recheck** — rejected: the citation check alone. A citation check cannot tell a real blocker from a wrong one that happens to cite a real line.
- **The check command, waiver and all new state live in scalar metadata keys and comments; acceptance criteria stay one stored string that code splits into numbered lines** — rejected: new columns or a structured criteria table. The store has no migration mechanism.
- **Fresh-context independence ships as recorded provenance; the policy axis that rejects a review moves to Stretch** — rejected: shipping the rejecting policy axis in Full. The only reviewer-capable adapter launches every review fresh, so the axis has one value today.
- **A diff guard that cannot determine an answer records unknown and does not block; the review, tree-binding, check and criteria-evidence gates block on unknown under enforce** — rejected: blocking on every unknown.
- **The whole bar is frozen at claim: check command, criteria, gate modes and risk tier** — rejected: freezing only the check command.
- **Criteria include cases that run with no gate configuration on a git-backed scratch** — rejected: suites that all set gates explicitly.

## Feedback Strategy

**Inner-loop command**: `npm test -- test/criteria-evidence.test.ts`

**Playground**: vitest on `makeScratchRepo()`, with reviewer role scripts returning hand-built verdicts.

**Why this approach**: the logic is verdict evaluation, which the fake executor can drive exhaustively by scripting verdict payloads.

## File Changes

### New Files

| File Path | Purpose |
| --- | --- |
| `src/criteria.ts` | Split the criteria string into numbered items; evaluate a verdict's answers against them. |
| `test/criteria-evidence.test.ts` | Empty, partial, unevidenced and complete verdicts under default config. |
| `test/blocker-recheck.test.ts` | Citation check, recheck keep and downgrade, recheck failure, code-authored findings. |
| `test/review-context.test.ts` | The bridge's review provenance carries its context and the verdict record keeps it. |

### Modified Files

| File Path | Changes |
| --- | --- |
| `src/types.ts` | `CriterionAnswer`; `Verdict.criteria`; `Finding.citation`; `BlockerRecheck` schema; `provenance.context`. |
| `src/protocol.ts` | `RunCompleted.provenance.context?: string`. |
| `src/verdict.ts` | Blocker processing (citation check, apply recheck answers); summary counts criteria; canonical findings keep `author` and `citation`. |
| `src/coordinator.ts` | Send numbered criteria on the review request; evaluate `criteria-evidence`; run the citation check and the recheck before the blocking branch. |
| `src/adapters/pi-subagents.ts` | Reviewer prompt lists criteria and asks for citations; recheck prompt; report `context` in provenance. |
| `test/helpers/fake-executor.ts` | Role scripts can return a `recheck` payload and a per-request verdict sequence. |
| `README.md` | The verdict shape, criteria numbering, the blocker rules, and the context field. |

## Implementation Details

### Numbered criteria

**Overview**: one stored string in, a stable numbered list out.

```typescript
export interface Criterion { id: string; text: string }   // id is "C1", "C2", ...
export const MAX_CRITERIA = 30;
export function parseCriteria(text: string | undefined): Criterion[];
```

**Key decisions**:

- Split on newlines; drop blank lines; strip a leading bullet (`-`, `*`, `+`), number (`1.`, `1)`), or checkbox (`[ ]`, `[x]`).
- Text with no newline is one criterion. That keeps every existing single-line criteria string valid.
- More than `MAX_CRITERIA` lines: the remainder is folded into the last item.
- The source is `run.bar.criteria` (frozen in phase 3), never the plan's refined criteria.

**Feedback loop**:

- **Playground**: a `describe("parseCriteria")` block.
- **Experiment**: `undefined`, `""`, one line, three bulleted lines, numbered lines with blank lines between, 40 lines.
- **Check command**: `npm test -- test/criteria-evidence.test.ts`

### Verdict shape and the `criteria-evidence` gate

**Pattern to follow**: `Verdict` and `Finding` in `src/types.ts` near line 255; `parseVerdict` in `src/verdict.ts`

**Overview**: the reviewer answers every criterion; code decides.

```typescript
export const CriterionAnswer = Type.Object({
  id: Type.String(),
  status: StringEnum(["met", "unmet", "unanswered"]),
  evidence: Type.Optional(Type.String()),
});

export const Verdict = Type.Object({
  findings: Type.Array(Finding),
  criteria: Type.Optional(Type.Array(CriterionAnswer)),
  summary: Type.Optional(Type.String()),
});

export interface CriteriaEvaluation {
  result: GateResult;                 // pass | violation | unknown | not-applicable
  unmet: Criterion[];
  unanswered: Criterion[];            // missing, "unanswered", or "met" with no evidence
}
export function evaluateCriteria(criteria: Criterion[], verdict: VerdictT): CriteriaEvaluation;
```

Gate results:

| Situation | Result | Effect under enforce |
| --- | --- | --- |
| Issue has no criteria | `not-applicable` | none |
| Every criterion `met` with non-empty evidence | `pass` | none |
| Any criterion `unmet` | `violation` | each becomes a blocking finding (`author: "reviewer"`, `criterion: <text>`, `note: <evidence>`) and joins the blocking path |
| Any criterion missing, `unanswered`, or `met` with empty evidence (and none `unmet`) | `unknown` | the review is not a pass: bounded review retry, then escalation |

**Key decisions**:

- `criteria` stays optional in the schema so an old-shape verdict still parses; evaluation is where an absent answer becomes `unknown`.
- The retry reuses `reviewRetries` and `MAX_REVIEW_RETRIES`. The follow-up review request carries `feedback` naming the unanswered ids.
- Under observe, `violation` and `unknown` record a would-block and the review counts as it does today.
- `verdictSummary` gains `criteria=<met>/<total>`.

**Implementation steps**:

1. Add the schema fields.
2. Write `evaluateCriteria`.
3. On the review request, add `criteria: parseCriteria(run.bar.criteria)` (a tolerated extra field, like `artifacts`).
4. In the bridge's `buildSubagentTask` reviewer branch, list the criteria by id and add: `Answer every criterion by id in "criteria": met with evidence (a file path and line, or the check receipt), unmet with what is missing, or unanswered if you could not determine it.`
5. In `judgeInner`, after independence passes and the verdict is persisted, evaluate the gate, record it, and apply the table. Synthesized `unmet` findings are appended before the citation step below.
6. Exhausted retries escalate with `criteria unanswered after <n> reviews: C2, C3`.

**Feedback loop**:

- **Playground**: `test/criteria-evidence.test.ts`, default config, medium risk, criteria `"retries back off\ncapped at five attempts"`.
- **Experiment**: verdicts `{findings: []}`; C1 only; both `met` but C2 with empty evidence; C1 `met`, C2 `unmet`; both `met` with evidence. Only the last closes. The fourth goes to `revising` with a finding whose criterion is C2's text. Then repeat the first with `{ medium: { gates: { "criteria-evidence": "observe" } } }` and assert it closes with a would-block record.
- **Check command**: `npm test -- test/criteria-evidence.test.ts`

### Citation check

**Pattern to follow**: `blockingFindings` and `canonicalFindings` in `src/verdict.ts`

**Overview**: a reviewer's blocker must point at a file and line that exist in the reviewed tree.

```typescript
export const Finding = Type.Object({
  criterion: Type.String(),
  severity: StringEnum(["blocking", "advisory"]),
  note: Type.Optional(Type.String()),
  evidence: Type.Optional(Type.String()),
  citation: Type.Optional(Type.Object({ path: Type.String(), line: Type.Integer({ minimum: 1 }) })),
  author: Type.Optional(StringEnum(["reviewer", "code"])),
});

/** Returns the verdict with unresolvable reviewer blockers downgraded to advisory. */
export function checkCitations(
  verdict: VerdictT, tree: string | undefined, read: (path: string) => string | undefined,
): VerdictT;
```

**Key decisions**:

- The citation comes from `citation` when present, otherwise from the first `path:line` pattern in `evidence`.
- It resolves when `fileAt(workspace, tree, path)` returns content and `line` is no greater than the file's line count.
- A blocker that does not resolve becomes `advisory` with ` [Downgraded: citation does not resolve in the reviewed tree]` appended to its note. It is kept, not dropped.
- `author: "code"` findings are never touched.
- With no tree (the `tree-binding` gate is off or observed without git), the citation check is skipped and blockers stand.

**Feedback loop**:

- **Playground**: `test/blocker-recheck.test.ts` on `makeScratchRepo()` with a known ten-line file in the result tree.
- **Experiment**: blockers citing that file at line 3, at line 11, a file that does not exist, no citation at all, and a `path:line` embedded in `evidence`. Then a code-authored blocker with no citation.
- **Check command**: `npm test -- test/blocker-recheck.test.ts`

### Blocker recheck

**Pattern to follow**: the reviewer request and `awaitCompletion` sequence in `judgeInner` (lines 2634-2737)

**Overview**: blockers that survive the citation check go back to the same reviewer executor once.

```typescript
export const BlockerRecheck = Type.Object({
  answers: Type.Array(Type.Object({
    n: Type.Integer({ minimum: 1 }),
    decision: StringEnum(["keep", "downgrade"]),
    reason: Type.String(),
  })),
});
```

**Key decisions**:

- One request to the executor that produced the verdict: role `reviewer`, a tolerated extra field `recheck: { blockers: [{ n, criterion, note, citation }] }`, `outputSchema: BlockerRecheck`, and the same workspace and trees. The completion carries `recheck`.
- It can only take a blocker away. `downgrade` turns blocker `n` into `advisory` with ` [Not a blocker on a second look: <reason>]`. `keep` leaves it.
- It fails safe. A rejected or timed-out request, a failed completion, an invalid payload, or a missing `n` leaves the affected blockers standing.
- The recheck completion passes the same fencing check as a review. If the workspace tree changed, the phase 2 rule applies and the verdict is discarded.
- A verdict with no surviving reviewer blocker costs nothing: no recheck request.
- The verdict comment written earlier is the first reply. The recheck outcome is written as a second `workgraph-verdict recheck {json}` comment, so the trail shows both.

**Implementation steps**:

1. Write `applyRecheck(verdict, answers): VerdictT` in `src/verdict.ts`.
2. In `judgeInner`, after `checkCitations`, if any reviewer blocker remains, send the recheck and apply its answers.
3. Only then compute `blocking` and enter the existing blocking branch. The `review` gate's result is computed from the blockers that remain.
4. Bridge: when `msg.recheck` is present, the task text is the numbered blockers plus `For each numbered blocker reply keep with the lines that prove it, or downgrade with why it does not hold.`; the completion returns the structured output as `recheck`.

**Feedback loop**:

- **Playground**: `test/blocker-recheck.test.ts` with a reviewer role script that returns a verdict on the first request and a recheck payload on the second.
- **Experiment**: keep (issue goes to `revising`, `fake.requests` shows review then recheck then revision); downgrade of the only blocker (no revision; the issue proceeds); recheck request times out (blocker stands, revision starts); answers omit `n` (blocker stands); a code-authored blocker alone (no recheck request at all).
- **Check command**: `npm test -- test/blocker-recheck.test.ts`

### Review context in provenance

**Overview**: record what the adapter already knows.

**Implementation steps**:

1. Add `context` to the provenance object in `RunCompleted`.
2. In the bridge's completion builder (near `src/adapters/pi-subagents.ts:640-680`), set `provenance.context` to the `context` value the launch used (`"fresh"`, line 846).
3. `recordVerdict` already stores `reviewerProvenance`; confirm the field survives into the comment.
4. Print it in `workgraph_status` beside the last verdict when present.

**Feedback loop**:

- **Playground**: `test/review-context.test.ts` using the real bridge with `installFakeSubagents`.
- **Experiment**: one bridged review; assert the `run:completed` provenance has `context: "fresh"` and the persisted `workgraph-verdict` comment's JSON has `reviewerProvenance.context === "fresh"`.
- **Check command**: `npm test -- test/review-context.test.ts`

## Testing Requirements

### Unit Tests

| Test File | Coverage |
| --- | --- |
| `test/criteria-evidence.test.ts` | `parseCriteria`, `evaluateCriteria`. |
| `test/blocker-recheck.test.ts` | `checkCitations`, `applyRecheck`. |

### Integration Tests

| Test File | Coverage |
| --- | --- |
| `test/criteria-evidence.test.ts` | The gate across the five verdict shapes, default config and observe. |
| `test/blocker-recheck.test.ts` | The full keep, downgrade and failure sequences through the coordinator. |
| `test/review-context.test.ts` | Bridge to verdict record. |

**Key scenarios**:

- An issue with no criteria and a clean verdict still closes (`criteria-evidence: not-applicable`).
- A verdict with one kept blocker and one downgraded blocker: one revision, whose prior findings include only the kept blocker as blocking.
- Existing suites: their `CLEAN_VERDICT` of `{findings: []}` still closes because `PRE_PROOF_POLICY` sets `criteria-evidence` to `off`.

## Error Handling

| Error Scenario | Handling Strategy |
| --- | --- |
| Criterion unanswered | Bounded review retry with feedback; then escalate naming the ids. |
| Citation does not resolve | Downgrade to advisory with a note. |
| Recheck request rejected, timed out, or invalid | Blockers stand; record a `recheck-failed` audit event. |
| Reviewer answers an id that does not exist | Ignored. |

## Failure Modes

| Component | Failure Mode | Trigger | Impact | Mitigation |
| --- | --- | --- | --- | --- |
| Criteria parsing | Over-splitting | Multi-line prose criteria | Many small criteria the reviewer must each answer | Accepted; the README tells authors one criterion per line. |
| Criteria gate | Lazy evidence | Reviewer writes "looks fine" as evidence | Passes the non-empty test | Named: evidence text is not validated beyond non-empty in this phase. |
| Citation check | Legitimate blocker about missing code | The problem is an absence, so there is no line to cite | Downgraded to advisory | The prompt tells the reviewer to cite the nearest existing line; unmet criteria are a second route that needs no citation. |
| Recheck | Reviewer rubber-stamps its own blockers | Same model, same context | No blockers removed | Fails safe by design; the cost is one run. |
| Recheck | Extra run on every blocking verdict | Frequent blockers | Higher cost per issue | Accepted and documented; no recheck when no reviewer blocker survives. |
| Verdict schema | Upstream reviewer profile ignores the schema | A reviewer agent that returns only `findings` | Every review is `unknown` | Retry feedback names the ids; escalation names the cause; `criteria-evidence: "observe"` is the escape. |

## Validation Commands

```bash
npm run typecheck
npm test -- test/criteria-evidence.test.ts
npm test -- test/blocker-recheck.test.ts
npm test -- test/review-context.test.ts
npm test
```

## Rollout Considerations

- **Breaking change**: at medium and high risk, an issue with criteria no longer closes on a verdict that does not answer them. The CHANGELOG names the `criteria` field and the escape.
- **Rollback plan**: revert the phase commit; set `gates.criteria-evidence` to `off` as a no-code escape.

## Future Considerations

- Stretch: a `requireAuthorIndependence.freshContext` policy axis that rejects a review whose provenance does not attest a fresh context.

---

_This spec is ready for implementation. Follow the patterns and validate at each step._
