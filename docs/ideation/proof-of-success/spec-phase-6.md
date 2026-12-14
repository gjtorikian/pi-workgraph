# Implementation Spec: Proof of Success - Phase 6

**Contract**: ./contract.md
**Estimated Effort**: L

Phase title: **Outcome step and scorecard**

## Technical Approach

Nothing today tells the project whether an accepted issue held up. This phase adds the feedback: an **outcome record** on a closed issue (clean, needed fixes with a round count, abandoned, or unknown), one tool that writes it, and a scorecard that counts how many accepted issues needed nothing.

It also adds an optional, caller-defined **outcome step**. When configured, the core launches it after an issue closes, with the caller's own instructions, the close stamp and the finalization result. A user can point those instructions at a skill that watches a pull request until it is mergeable. The core names no skill and no hosting service.

Two design choices keep the step cheap. It is sent under the existing `finalizer` role with a background flag, so no new role has to be threaded through the ten places that list roles. And it reports through the outcome tool, which the child already has, so the core never parses a background run's result: it only needs to know the step ended. The step holds no lease and is launched in the executor's background mode, so a step that waits an hour on a pull request does not hold the foreground slot that reviews use.

One part needs verification before coding. The bridge was last verified against pi-subagents 0.34.8 and 0.41 and uses only foreground calls. Upstream 0.89.1 documents an async launch and a `subagent:async-complete` event. The first implementation step confirms the shapes for the supported versions; if they cannot be confirmed, the bridge does not offer background launch and the core records `unknown`.

## Decisions Considered and Rejected

_Carried from the contract; consult before making gap decisions._

- **The babysit-style step runs after close as a caller-defined outcome step, alongside an outcome record and a tool to report one** — rejected: running it inside finalization, before close. That would hold the lease until the pull request is green and make dependent issues wait that long.
- **The outcome step is launched in the executor's background mode and reports through the outcome tool** — rejected: running it in the bridge's foreground queue. A step waiting on a pull request would hold the single foreground slot and queue other issues' reviews behind it.
- **The automatic outcome step stays in the Full tier** — rejected: shipping only the record, the tool and a context nudge, with the step deferred to Stretch. The user wants the step to start by itself after close, and background launch removes the capacity cost.
- **The outcome step reuses the existing finalizer role with a background flag** — rejected: a new outcome role. Role lists are repeated in about ten places and silently drop a role they do not know; the cost is that the finalizer's model and skills settings apply to both steps.
- **The check command, waiver and all new state live in scalar metadata keys and comments** — rejected: new columns. The store has no migration mechanism.
- **Opening, merging or watching pull requests in the core** is out of scope; naming any skill in source or defaults is out of scope.

## Feedback Strategy

**Inner-loop command**: `npm test -- test/outcome.test.ts`

**Playground**: vitest with the fake executor for coordinator behavior, and the real bridge with `installFakeSubagents` for the background launch.

**Why this approach**: the record, tool and scorecard are store logic; the launch is protocol sequencing; both are covered by the existing harnesses.

## File Changes

### New Files

| File Path | Purpose |
| --- | --- |
| `src/outcome.ts` | Outcome schema, record write and read, pending tracking, and the scorecard computation. |
| `test/outcome.test.ts` | Tool, launch, verbatim instructions, no lease, no foreground delay, unknown on silence and after restart, no launch when unconfigured, scorecard. |

### Modified Files

| File Path | Changes |
| --- | --- |
| `src/config.ts` | `outcome?: { instructions, timeoutMs? }` from flag `workgraph-outcome` / env `WORKGRAPH_OUTCOME`; add to `FLAGS`; parse like `finalizationValue`. |
| `src/protocol.ts` | `ExecutorOffer.supportsBackground?: boolean`; `RunRequest.background?: boolean`. |
| `src/types.ts` | Tool parameter schemas; metadata key constants; `outcome-launched` and `outcome-recorded` audit kinds. |
| `src/tools.ts` | New tools `workgraph_record_outcome` and `workgraph_scorecard`; `workgraph_status` shows the outcome. |
| `src/tools.test.ts` | The tool-count assertion rises by two. |
| `src/store.ts` | A query for closed issues by a metadata key and value, for pending outcomes and the scorecard. |
| `src/coordinator.ts` | `launchOutcome` after both close paths; a completion route for outcome executions; the deadline sweep. |
| `src/recovery.ts` | On start, re-track pending outcomes from metadata. |
| `src/adapters/pi-subagents.ts` | Offer `supportsBackground` when upstream supports it; background launch path; map the async completion to `run:completed`. |
| `test/helpers/fake-executor.ts` | `supportsBackground` and scripted background completion. |
| `test/helpers/fake-subagents.ts` | Model an async launch receipt and completion event (it already has `asyncByDefault`). |
| `README.md` | The outcome record, the two tools, the outcome step with a neutral configuration example, and the role-sharing caveat. |

## Implementation Details

### Outcome record

**Pattern to follow**: `src/finalization.ts` (schema) and `recordVerdict` (comment trail)

```typescript
export const OUTCOME_PREFIX = "workgraph-outcome";

export const Outcome = Type.Object({
  outcome: Type.Union([
    Type.Literal("clean"), Type.Literal("needed_fixes"),
    Type.Literal("abandoned"), Type.Literal("unknown"),
  ]),
  fixRounds: Type.Optional(Type.Integer({ minimum: 0 })),
  summary: Type.String({ minLength: 1 }),
  data: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
});

export function recordOutcome(cwd: string, issueId: string, outcome: OutcomeT,
  details: { actor?: string; executionId?: string }, actor?: string): Promise<void>;
export function latestOutcome(cwd: string, issueId: string): Promise<(OutcomeT & { at: string }) | undefined>;
```

Metadata: `workgraph_outcome` (compact, for example `needed_fixes:2`), `workgraph_outcome_status` (`pending` or `recorded`), `workgraph_outcome_execution_id`, `workgraph_outcome_deadline` (ISO time).

**Key decisions**:

- The comment is `workgraph-outcome outcome {json}`. Recording again is allowed; the latest wins and the history stays in the trail.
- A record is an annotation on a closed issue. It changes no lifecycle state, which is why it is not lease-fenced. State that exception next to the README's fencing rule.
- `needed_fixes` with no `fixRounds` is stored as given; the scorecard treats a missing count as 1.

**Feedback loop**:

- **Playground**: a `describe("record")` block.
- **Experiment**: record `clean`, then `needed_fixes` with 2 rounds on the same issue; `latestOutcome` returns the second and two comments exist.
- **Check command**: `npm test -- test/outcome.test.ts`

### `workgraph_record_outcome`

**Pattern to follow**: `workgraph_answer_decision` in `src/tools.ts` (near line 611)

**Overview**: the single writer of outcome records.

**Key decisions**:

- Parameters: `id`, `outcome`, `fixRounds?`, `summary`.
- The issue must be `closed` and carry a close stamp (phase 2). Otherwise the tool returns an error naming which condition failed. An issue closed by `workgraph_override` has no stamp and is not graded.
- It sets `workgraph_outcome_status` to `recorded`.
- The description is neutral: `Record what happened to accepted work after it closed.`

**Feedback loop**:

- **Playground**: `makeToolContext` against a scratch graph with one gate-closed issue, one open issue, and one override-closed issue.
- **Experiment**: call on each; only the first succeeds. Call with `outcome: "weird"`; schema rejection.
- **Check command**: `npm test -- test/outcome.test.ts`

### Scorecard

```typescript
export interface Scorecard {
  windowDays: number; total: number;
  clean: number; neededFixes: number; abandoned: number; unknown: number; none: number;
  byCheck: Record<"passed" | "waived" | "none", { total: number; clean: number }>;
  worst: Array<{ issueId: string; title: string; outcome: string; fixRounds?: number }>;
}
export function scorecard(rows: ScorecardRow[], opts: { now: Date; windowDays: number }): Scorecard;
```

**Key decisions**:

- Counted: issues closed by the gate (they have a stamp) inside the window, default 7 days.
- `none` is a gate-closed issue with no outcome record; it is never counted as clean.
- `worst` is ordered: abandoned, then needed fixes by rounds descending, then unknown.
- Under ten counted issues the tool prints counts (`3 of 4 needed nothing`), never a percentage.
- `byCheck` splits by the stamp's `check` field, so the report shows whether waived work fares worse.

**Feedback loop**:

- **Playground**: a `describe("scorecard")` block on hand-built rows.
- **Experiment**: 0 rows; 4 rows (2 clean, 1 needed fixes, 1 none); 12 rows; a row outside the window.
- **Check command**: `npm test -- test/outcome.test.ts`

### Verify upstream's background API (do this first for the bridge work)

**Overview**: confirm, for the upstream versions the bridge accepts, how a background run is launched and how its end is signaled.

**Implementation steps**:

1. Obtain the upstream source for the installed or accepted version (`npm pack pi-subagents@<version>` into a scratch directory; read, do not execute). Read `docs/extension-api.md` and `docs/observability.md`.
2. Confirm: (a) a `subagent:slash:request` with `async: true` and no `foregroundOnly` returns a response carrying an async run id (the bridge already recognizes `details.asyncId` near `src/adapters/pi-subagents.ts:955-965`); (b) a `subagent:async-complete` event carries that id and a terminal status; (c) a background launch does not take the foreground lock.
3. Record the verified version and shapes in the `UPSTREAM_EVENTS` comment, and mirror them in `test/helpers/fake-subagents.ts`.
4. If any of the three cannot be confirmed, the bridge does not set `supportsBackground`. The rest of this phase ships unchanged and the core records `unknown` for the step. Say so in the README.

### Background launch in the bridge

**Pattern to follow**: `launchNext` and the response handler in `src/adapters/pi-subagents.ts` (lines 525-542 and 930-1040)

**Implementation steps**:

1. Offer `supportsBackground: true` only when step 2 above confirmed the capability for the detected upstream version.
2. For a request with `background: true`: send `async: true`, omit `foregroundOnly`. The launch receipt is the acceptance. Mark the run as background so `launchNext` does not treat it as the submitted foreground run, and call `launchNext` at once.
3. On `subagent:async-complete` for that id, emit `run:completed` with the outcome mapped from the terminal status and no structured result.
4. The task text for a background finalizer request is the caller's instructions verbatim, followed by a separate block the core supplied (see below). Skills come from the existing `options.finalizer.skills`.
5. Cancellation of a background run uses the upstream interrupt the bridge already sends for detached runs (`cancelDetached`, near line 1077).

**Feedback loop**:

- **Playground**: the real bridge with `installFakeSubagents({ singleForeground: true })`.
- **Experiment**: send a background request, then a foreground reviewer request before the background run completes; assert the reviewer's upstream request is emitted immediately. Complete the background run; assert one `run:completed` for its execution id.
- **Check command**: `npm test -- test/outcome.test.ts`

### `launchOutcome` in the coordinator

**Pattern to follow**: `finalize` (`src/coordinator.ts` lines 2341-2551) for discovery, selection and the request shape

**Overview**: after a gate close, fire the step and track it without a lease.

**Implementation steps**:

1. Call it after the close in `judgeInner`'s tail and in `finishOneshot`, only when `config.outcome` is set. It must not delay or fail the close: run it after `untrackLease`, and catch everything.
2. Discover executors; select one that offers `finalizer` and `supportsBackground`. If none, record `unknown` with the summary `no executor can run a background outcome step` and stop.
3. Send the request: role `finalizer`, `background: true`, `instructions: config.outcome.instructions` unchanged, `workspace` as for finalization, and a tolerated extra field `outcomeReport` holding the issue id, the close stamp, the finalization result if any, and the sentence `When finished, call workgraph_record_outcome for issue <id> with outcome clean, needed_fixes or abandoned, the number of fix rounds, and a one-line summary.` `leaseEpoch` carries the closed run's last epoch for correlation only.
4. On acceptance, write `workgraph_outcome_status: "pending"`, the execution id and the deadline (`now + (timeoutMs ?? 7_200_000)`), record an `outcome-launched` audit event, and add the execution to `state.outcomes`. It is not a held run: no heartbeat, not in `heldRuns`, not in `inFlightCounts`.
5. In `onCompleted`, before the branch that discards completions for unknown runs (near lines 906-919): if `state.outcomes` has the execution id, settle it. If an outcome was recorded since launch, leave it. Otherwise record `unknown` with `the outcome step ended without reporting` and any execution error.
6. On each tick, and once at reconcile: for every closed issue with `workgraph_outcome_status: "pending"` whose deadline has passed, record `unknown` with `the outcome step did not report before its deadline`. Before the deadline, a pending outcome found at restart is re-tracked and left alone, since the child may still be running and can still report through the tool.

**Feedback loop**:

- **Playground**: `test/outcome.test.ts` with a fake executor that offers `finalizer` with `supportsBackground` and can call the tool from its script.
- **Experiment**: (a) step reports `needed_fixes` with 2 rounds through the tool, then completes: record is `needed_fixes:2`. (b) step completes without reporting: `unknown`. (c) step never completes and the clock passes the deadline (inject `now`): `unknown`. (d) tear down and restart before the deadline, then pass it: `unknown`. (e) no `outcome` config: `fake.requests` holds no background request. (f) the request's `instructions` equals the configured string exactly. (g) `heldLeases` is empty right after the close while the step is pending, and a second ready issue is claimed in the same tick sequence.
- **Check command**: `npm test -- test/outcome.test.ts`

## Testing Requirements

### Unit Tests

| Test File | Coverage |
| --- | --- |
| `test/outcome.test.ts` | Outcome schema, `recordOutcome`, `latestOutcome`, `scorecard`. |

### Integration Tests

| Test File | Coverage |
| --- | --- |
| `test/outcome.test.ts` | Tool guards; launch after both close paths; verbatim instructions; no lease; no foreground delay through the real bridge; unknown on silence, deadline and restart; no launch when unconfigured. |

**Key scenarios**:

- The step's request carries the caller's instructions verbatim, the close stamp and the finalization result.
- The tool records an outcome on a gate-closed issue with no executor installed at all.
- The scorecard for four counted issues prints counts, not a percentage.

## Error Handling

| Error Scenario | Handling Strategy |
| --- | --- |
| No background-capable executor | Record `unknown` with the reason. |
| Launch rejected or acceptance times out | Record `unknown` with the reason; never retried automatically. |
| Step ends or times out without reporting | Record `unknown`. |
| Tool called on an open or override-closed issue | Error naming the failed condition. |
| `launchOutcome` throws | Caught and logged; the close is already complete. |

## Failure Modes

| Component | Failure Mode | Trigger | Impact | Mitigation |
| --- | --- | --- | --- | --- |
| Background launch | Upstream shape differs from the documentation read | Supported version predates async events | The step cannot be launched | The verification step decides `supportsBackground`; absence degrades to `unknown`. |
| Background launch | Step outlives the session | Pi exits while the child runs | No completion event | The child can still report through the tool; otherwise the deadline records `unknown` on the next start. |
| Shared role | Finalizer settings leak into the step | `options.finalizer.skills` and model apply to both | The outcome step loads the finalizer's skills | Named in the README; instructions differ per step. |
| Outcome record | Child reports for the wrong issue | A model passes a different id | A wrong record on another closed issue | The tool requires a stamp; the record stores the reporting actor and execution id. Named, accepted. |
| Outcome record | Post-close fixes are not re-judged | The step pushes fix commits | The accepted tree's stamp no longer describes what lands | By design: the stamp is unchanged and the outcome's `fixRounds` is the signal. |
| Scorecard | Mostly `none` | No outcome step and nobody calls the tool | The report says little | It prints the `none` count first when it is the majority. |

## Validation Commands

```bash
npm run typecheck
npm test -- test/outcome.test.ts
npm test -- test/pi-subagents-adapter.test.ts
bash -c 'test -d src && ! grep -rniE "babysit|github|gitlab|bitbucket" src'
npm test
```

## Rollout Considerations

- **Feature flag**: the step is off unless `WORKGRAPH_OUTCOME` is set. The record, tool and scorecard are always available.
- **Documentation**: the README example uses a placeholder skill name and plain instructions (`Watch the pull request named in the finalization result until it can be merged. Report how many fix rounds it needed.`).
- **Rollback plan**: unset `WORKGRAPH_OUTCOME`; revert the phase commit to remove the tools.

## Open Items

- [ ] Which upstream versions support async launch with a completion event; resolved by the verification step and recorded in `UPSTREAM_EVENTS`.

---

_This spec is ready for implementation. Follow the patterns and validate at each step._
