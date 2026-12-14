# Implementation Spec: Proof of Success - Phase 3

**Contract**: ./contract.md
**Estimated Effort**: XL

Phase title: **Core-run check and waiver**

## Technical Approach

This phase adds the one proof that does not rest on a model's word: the coordinator itself runs a deterministic check command against the result tree and writes a receipt. The README's rule that the core never executes model work stands; a shell command with an exit code is not model work.

A human sets the check when creating, approving or splitting work, or once per repository as a default in settings. Medium- and high-risk work cannot be approved without a check unless the approver gives an explicit waiver reason. The runner spawns its own process (not `pi.exec`, which reports exit code 0 for a child killed by a signal), streams output to a log it hashes as it writes, and treats a timeout or a signal as a failure with a reason. A receipt is bound to a tree: one tree is checked once, before the reviewer is asked, so a failing check costs no review. A failed check becomes a code-authored blocking finding that goes down the existing revise path.

The phase also freezes the bar. The check command, the criteria, the gate modes and the risk tier are captured when the issue is claimed and used for the whole claim, because settings are re-read from a file inside the checkout on every lookup and an implementer could otherwise edit what it is judged against.

## Decisions Considered and Rejected

_Carried from the contract; consult before making gap decisions._

- **The core itself runs the check command and writes the receipt** — rejected: a verifier executor runs the command and reports the receipt. A self-reported receipt is the same trust gap the project has today.
- **The check runner spawns its own process and treats a signal or timeout as a failure with a reason** — rejected: using pi.exec. It reports exit code 0 for a child killed by a signal.
- **Medium- or high-risk work with no check can be approved only with an explicit waiver reason, and closes stamped waived** — rejected: always refusing approval without a check. Refusing outright pushes people to label work low risk to get unstuck.
- **Check enforces at every tier, and the other six gates observe at low risk** — rejected: leaving the low tier unstated. One-shot work is always low risk.
- **The whole bar is frozen at claim: check command, criteria, gate modes and risk tier** — rejected: freezing only the check command. Settings are re-read from a file inside the checkout on every lookup.
- **The close stamp is written before finalization; a tree changed by finalization is recorded on the stamp and re-checked** — rejected: blocking the close whenever the tree differs after finalization.
- **The check command, waiver and all new state live in scalar metadata keys and comments** — rejected: new columns. The store has no migration mechanism.
- **Criteria include cases that run with no gate configuration on a git-backed scratch** — rejected: suites that all set gates explicitly.

## Feedback Strategy

**Inner-loop command**: `npm test -- test/proof-check.test.ts`

**Playground**: vitest on `makeScratchRepo()` (phase 2), with check commands that are tiny real shell scripts (`exit 0`, `exit 1`, `sleep 30`, `kill -9 $$`).

**Why this approach**: the runner's whole job is to be right about real process exits, so it has to be tested against real processes.

## File Changes

### New Files

| File Path | Purpose |
| --- | --- |
| `src/check.ts` | The runner, the receipt type, the command digest, and resolution of the effective check for an issue. |
| `test/proof-check.test.ts` | Exit codes, timeout, signal, receipts, one check per tree, reviewed, planned and one-shot paths under default config. |
| `test/check-waiver.test.ts` | Approval refusal and waiver, split, legacy issues, and the frozen bar. |

### Modified Files

| File Path | Changes |
| --- | --- |
| `src/types.ts` | `check` and `checkWaiver` parameters on create, approve and split; metadata key constants; `bar-frozen` and `bar-changed` audit event kinds; optional `author` on `Finding`. |
| `src/tools.ts` | Store the check and waiver; refuse approval at medium or high risk without either when the `check` gate enforces; show both in `workgraph_status`. |
| `src/settings.ts` | A `check` key under `"workgraph"`: `{ command?, timeoutMs?, setup? }` (`setup` is read in phase 5). |
| `src/config.ts` | Carry the settings `check` block on `WorkgraphConfig` as `check?`. |
| `src/coordinator.ts` | Freeze the bar at claim and read it everywhere judgment reads policy or criteria; `ensureReceipt` before review and before the stamp; failed check to the revise path; one-shot path; re-check after finalization. |
| `src/recovery.ts` | Rebuild the frozen bar from the `bar-frozen` event. |
| `src/proof.ts` | `recordReceipt` / `receiptFor`; the stamp gains `check`. |
| `README.md` | The check, the repository default, the waiver, receipts, and the frozen bar. |

## Implementation Details

### Check runner

**Overview**: run one shell command in a directory, capture everything, and never mistake a killed process for a pass.

```typescript
export interface CheckSpec { command: string; timeoutMs: number }

export interface CheckRun {
  commandDigest: string;          // sha256 of the command text
  exitCode: number | null;        // null when killed
  signal?: string;
  timedOut: boolean;
  passed: boolean;                // exitCode === 0 && !timedOut && !signal
  reason?: string;                // "exited 1" | "timed out after 600s" | "killed by SIGKILL" | "could not start: ..."
  startedAt: string; endedAt: string;
  log: { path: string; bytes: number; sha256: string; tail: string };
}
export interface CheckReceipt extends CheckRun { tree: string }

export const DEFAULT_CHECK_TIMEOUT_MS = 600_000;
export function commandDigest(command: string): string;
export function runCheck(spec: CheckSpec, cwd: string, logPath: string): Promise<CheckRun>;
```

**Key decisions**:

- `spawn(command, { shell: true, cwd, detached: true, stdio: ["ignore", "pipe", "pipe"] })`. `detached` gives the child its own process group so a timeout can kill the whole group (`process.kill(-pid, "SIGTERM")`, then `SIGKILL` after 5 s).
- The log file is created with flag `wx` after removing anything at that path, and each chunk is hashed as it is written. It keeps the first 10 MB and then writes a note that the rest was cut. `tail` is the last 400 characters, for findings and status.
- A log that cannot be opened is a failed run with the reason `could not write log`, never a pass.
- Logs go under the store directory (`<store dir>/proof/<issue id>/<n>.log`). That directory ships its own `.gitignore`, so logs never enter a snapshot.

**Implementation steps**:

1. Write `commandDigest` and `runCheck`; resolve the promise only on the child's `close` event.
2. Find the store-directory resolver in `src/store.ts` and add a small exported helper for the proof log path if none fits.

**Feedback loop**:

- **Playground**: a `describe("runCheck")` block that calls it directly in a temp directory.
- **Experiment**: `exit 0`, `exit 3`, `sleep 30` with a 200 ms timeout, `kill -9 $$`, a command that does not exist, `yes | head -c 20000000` (log cap), and a command that spawns a background child and exits 0. Assert `passed` is true only for the first and the last, `exitCode` is `null` for the killed case, and the log's sha256 equals a fresh hash of the file.
- **Check command**: `npm test -- test/proof-check.test.ts`

### Authoring the check and the waiver

**Pattern to follow**: how `acceptanceCriteria` is accepted and stored in `src/tools.ts` (create near line 865, approve near lines 501-521, split near lines 381-395)

**Overview**: two new optional parameters, `check` and `checkWaiver`, stored as metadata `workgraph_check` and `workgraph_check_waiver`.

**Key decisions**:

- Refusal rule, applied in approve, in create with `approve: true`, and to each approved child in split: the issue's effective tier is medium or high, the `check` gate's mode at that tier is `enforce`, and there is no issue check, no repository default and no waiver. The error text: `<tier>-risk work needs a check command (check: "npm test") or an explicit waiver (checkWaiver: "<why no check applies>").`
- With the gate at `observe` or `off` for that tier, approval is never refused.
- The tool descriptions say the waiver is given only on explicit human instruction, in the same words `workgraph_override` uses.
- A waiver and a check together is an error.

**Implementation steps**:

1. Add the parameters to the three schemas in `src/types.ts`.
2. Write `resolveCheck(issue, config): { spec?: CheckSpec; waiver?: string }` in `src/check.ts`: issue check, then repository default.
3. Apply the refusal rule at the three sites before any state is written.
4. Print `Check: <command>` or `Check waived: <reason>` in `workgraph_status`.

**Feedback loop**:

- **Playground**: `test/check-waiver.test.ts` with `makeToolContext`.
- **Experiment**: approve at low, medium and high with: nothing, a check, a waiver, a repository default, both check and waiver. Then set `{ medium: { gates: { check: "observe" } } }` and approve with nothing. Repeat the medium cases through split.
- **Check command**: `npm test -- test/check-waiver.test.ts`

### Frozen bar

**Overview**: capture what the run is judged against at claim, and use only that.

```typescript
export interface Bar {
  riskTier: RiskTier;
  policy: GatePolicy;                 // resolved gates, independence, maxRevisions
  criteria?: string;
  check?: CheckSpec;
  checkWaiver?: string;
}
export function barDigest(bar: Bar): string;   // sha256 of canonical JSON
```

**Implementation steps**:

1. Where the coordinator takes a workflow-run lease in `tickInner`, build the bar from the issue and `deps.getConfig()`, set `run.bar`, record a `bar-frozen` audit event carrying the bar, and write `workgraph_bar_digest`.
2. Replace every judgment-time read of `resolvePolicy(riskTierOf(issue), config.policy)` and `issue.acceptance_criteria` (in `onCompleted`, `judgeInner`, `runRevision`, `finalize`, `finishOneshot`) with `run.bar`.
3. Once per judgment iteration, rebuild a bar from the current store and config and compare digests. On a mismatch, record one `bar-changed` event naming the fields that differ, and keep using `run.bar`.
4. `src/recovery.ts`: rebuild `run.bar` from the latest `bar-frozen` event for the workflow run. A run with none (from before the upgrade) freezes at re-adoption.

**Feedback loop**:

- **Playground**: `test/check-waiver.test.ts`, with a config object the test mutates between `settle` calls.
- **Experiment**: after the claim, change `workgraph_check` to `exit 0` when the frozen command is `exit 1`; the issue must not close and the receipt's digest must equal the frozen command's. After the claim, set `gates.check` to `off` in config; the check must still run. In both cases exactly one `bar-changed` event exists.
- **Check command**: `npm test -- test/check-waiver.test.ts`

### Receipts and the check gate

**Pattern to follow**: the loop and gate tail of `judgeInner` (lines 2566-2968); the revise path beginning near line 2818

**Overview**: `ensureReceipt` runs the check for a tree at most once and turns the result into a gate result.

```typescript
/** Returns the receipt for (tree, command), running the check only when none exists. */
async function ensureReceipt(run: CoordinatorRun, tree: string): Promise<CheckReceipt>;
```

Gate results for `check`:

| Situation | Result |
| --- | --- |
| Receipt passed | `pass` |
| Receipt failed (exit, timeout, signal, could not start) | `violation` |
| Waiver on the bar | `not-applicable`, reason `waived: <reason>` |
| No check, tier where none is required | `not-applicable`, reason `no check` |
| No check and no waiver at a tier that requires one (split or legacy paths that bypassed approval) | `unknown`, reason `no check command; approve with a check or a checkWaiver` |

**Implementation steps**:

1. Receipts are written as `workgraph-proof receipt {json}` comments and cached in memory by `tree + commandDigest`.
2. At the start of each `judgeInner` iteration, before reviewer selection, evaluate the gate for `run.resultTree`. With mode `off`, skip.
3. After a run, compare `treeOf(workspace)` with the tree checked. On a mismatch, discard the result, re-snapshot and retry, at most twice, then escalate with `workspace keeps changing during the check`.
4. `violation` under enforce: build a code-authored finding `{ criterion: "check", severity: "blocking", author: "code", note: <reason>, evidence: <log tail> }` and send it down the existing blocking path (fingerprint over finding and tree, `maxRevisions`, `judging -> revising`, `runRevision` with it as the prior finding). No reviewer is requested for that tree.
5. `violation` under observe: record the would-block and continue to review.
6. `unknown` under enforce: `escalateRun(run, "judging", <reason>)`.
7. Before `recordStamp`: the stamp's `check` field is `"passed"`, `"waived"` or `"none"`, with the log sha256 when passed. Because phase 2 already requires the workspace tree to equal the result tree here, no second run happens.
8. After finalization, when phase 2 recorded a `finalizedTree`: `ensureReceipt` for it. A failure escalates from `verifying` with `check failed on the tree finalization produced`.
9. `finishOneshot` (lines 773-886): on implementer success, evaluate the gate. A `violation` under enforce takes the existing one-shot failure branch (promote to `reviewed`, return to ready) with the check's reason. Otherwise stamp and close.
10. The heartbeat keeps running during a check because `runCheck` is asynchronous; confirm no lease expires during a check near the timeout by setting the check timeout no higher than is safe relative to `leaseTtlMs`, or by relying on the existing heartbeat timer (verify which in `startHeartbeat`).

**Feedback loop**:

- **Playground**: `test/proof-check.test.ts` on `makeScratchRepo()` with **no** policy override.
- **Experiment**: medium-risk reviewed and planned issues with check `exit 1`, `sleep 30` (short timeout via the settings default), and `kill -9 $$`: none closes, each has a receipt with a reason, and `fake.requests` holds no reviewer request for the failing tree. Check `exit 0`: one receipt, the reviewer is requested, the issue closes, and exactly one receipt comment exists. Low-risk one-shot with `exit 1`: not closed, promoted to reviewed. Low-risk one-shot with no check: closed, stamp `check: "none"`.
- **Check command**: `npm test -- test/proof-check.test.ts`

## Testing Requirements

### Unit Tests

| Test File | Coverage |
| --- | --- |
| `test/proof-check.test.ts` | `runCheck` against real processes; `commandDigest`. |

### Integration Tests

| Test File | Coverage |
| --- | --- |
| `test/proof-check.test.ts` | The gate across reviewed, planned and one-shot work under default config. |
| `test/check-waiver.test.ts` | Refusal, waiver, split, legacy issues, frozen bar. |

**Key scenarios**:

- A waived medium-risk issue closes with stamp `check: "waived"`, and `workgraph_gates` lists it under `check` as not applicable with the waiver reason.
- A legacy issue dispatched through the compat path (near `src/coordinator.ts:3030-3040`) at the medium default with no check: not closed; the escalation reason names `checkWaiver`.
- A revision that fixes a failing check: a second receipt for the new tree, then review, then close.

## Error Handling

| Error Scenario | Handling Strategy |
| --- | --- |
| Check exits non-zero, times out, or is killed | `violation`; revise path under enforce. |
| Check cannot start or log cannot be written | Failed run with a reason; same as above. |
| Workspace changes while the check runs | Discard, re-snapshot, retry twice, then escalate. |
| No check where one is required | `unknown`; escalate with the reason naming the fix. |
| Check fails on the finalized tree | Escalate from `verifying`; finalization status is left as recorded. |

## Failure Modes

| Component | Failure Mode | Trigger | Impact | Mitigation |
| --- | --- | --- | --- | --- |
| Runner | Orphaned grandchildren | The check starts a server that outlives it | Processes leak | The group kill on timeout covers the timeout case; a check that exits 0 and leaves a child is not killed. Named, accepted. |
| Runner | Lease expiry during a long check | Check time approaches the lease TTL | Run reclaimed mid-check | Step 10 verifies the heartbeat covers it; fencing rejects the stale result either way. |
| Runner | Check depends on state the worktree lacks | A fresh bridge worktree has no installed dependencies | The check fails for setup reasons | The implementer works in that worktree and is expected to install what it needs; the failure reason and log tail go back to it as the finding. Phase 5 adds an optional setup command for throwaway worktrees. |
| Gate | Red base branch | The check already fails before the change | Every issue burns revisions | Phase 5 adds the base-tree run and reports it. Until then the escalation reason carries the log tail. |
| Waiver | Agent invents a waiver | A model calls approve with `checkWaiver` unprompted | Unverified work passes approval | Same trust model as `workgraph_override`; the stamp says `waived` and the gate report lists it. |
| Frozen bar | Human fixes a typo in the check mid-run | Legitimate change after claim | The old command still runs | The `bar-changed` event says so; re-approve to start a claim with the new bar. |

## Validation Commands

```bash
npm run typecheck
npm test -- test/proof-check.test.ts
npm test -- test/check-waiver.test.ts
npm test
```

## Rollout Considerations

- **Breaking change**: approving medium- or high-risk work now requires `check`, a repository default, or `checkWaiver`. The CHANGELOG and README lead with the one-line settings example for a repository default.
- **Monitoring**: `workgraph_gates` shows blocks under `check`; `workgraph_status` shows the command and the latest receipt reason.
- **Rollback plan**: revert the phase commit; set `gates.check` to `off` per tier as a no-code escape.

---

_This spec is ready for implementation. Follow the patterns and validate at each step._
