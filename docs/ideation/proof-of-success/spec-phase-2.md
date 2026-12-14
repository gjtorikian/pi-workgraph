# Implementation Spec: Proof of Success - Phase 2

**Contract**: ./contract.md
**Estimated Effort**: XL

Phase title: **Tree binding**

## Technical Approach

Today nothing ties a verdict to the content it judged. Every request sends `baseRevision: ""`, the core never learns where an isolated executor's work lives, and the "artifact digest" hashes path strings. This phase gives the core two facts for every run and makes every proof record carry them: the **base tree** the work started from and the **result tree** the implementer handed back.

The core takes those snapshots itself with plain git plumbing, without committing on anyone's branch or touching the user's index: it stages the working tree into a temporary index, writes a tree, wraps it in a commit object, and anchors that commit under a private ref (`refs/workgraph/...`) so `git gc` cannot prune it. To do that the core must know the workspace path, so the implementer's completion now reports a typed `workspace`, and reviewer, revision and finalizer runs are sent to that same path. The subagents bridge creates its workgraph-owned worktree for implementers whether or not finalization is configured.

With trees in hand, the phase wires the `tree-binding` gate: the verdict and a new close stamp name the tree, the failure fingerprint uses it, the workspace is re-snapshotted after review and before the stamp, and the stamp is written before finalization. Two rules keep the binding honest. New claims wait while a run whose work sits in a shared, non-isolated checkout is in `judging` or `verifying`. And workspace, base and result tree are persisted at the `judging` transition so a restart does not lose them.

## Decisions Considered and Rejected

_Carried from the contract; consult before making gap decisions._

- **Uncommitted work is snapshotted as a git tree by the core under a private ref, without touching the user's index or branches** — rejected: requiring executors to commit their work. Nothing commits today, in-session work happens in the user's own checkout, and an unreferenced tree would be pruned by git gc.
- **Later roles run in the workspace the implementer's completion reported, and the bridge creates a workgraph-owned worktree for its own implementers whether or not finalization is configured** — rejected: keeping upstream-owned worktrees when finalization is not configured. The core cannot snapshot a workspace whose path it never learns, and a bridged reviewer must be able to review an in-session implementation.
- **While an issue is in judging or verifying, no new issue is claimed into the same non-isolated workspace** — rejected: having the reviewer read a detached worktree of the snapshot. Simpler, and the close can still compare against the live checkout; the cost is that in-session work goes through review one issue at a time.
- **The close stamp is written before finalization; a tree changed by finalization is recorded on the stamp and re-checked** — rejected: blocking the close whenever the tree differs after finalization. Finalization's external effects have already happened by then.
- **A diff guard that cannot determine an answer records unknown and does not block; the review, tree-binding, check and criteria-evidence gates block on unknown under enforce** — rejected: blocking on every unknown.
- **The check command, waiver and all new state live in scalar metadata keys and comments** — rejected: new columns. The store has no migration mechanism.
- **Criteria include cases that run with no gate configuration on a git-backed scratch** — rejected: suites that all set gates explicitly.

## Feedback Strategy

**Inner-loop command**: `npm test -- test/proof-binding.test.ts`

**Playground**: vitest against a real temporary git repository (pattern: `test/workspace.test.ts:17-62`) with the fake executor writing files into it.

**Why this approach**: the logic is git plumbing plus coordinator sequencing, and both are only trustworthy when exercised against a real repository.

## File Changes

### New Files

| File Path | Purpose |
| --- | --- |
| `src/snapshot.ts` | Git plumbing: detect a repository, snapshot a working tree to a tree and anchored commit, diff two trees, read a file at a tree. |
| `test/proof-binding.test.ts` | Tree on verdict, stamp and fingerprint; edits during review and before the stamp; finalization-changed tree; non-git behavior. |
| `test/workspace-claims.test.ts` | Claim waiting on a shared workspace; restart recovery; base across re-claims; bridged reviewer for an in-session implementation. |

### Modified Files

| File Path | Changes |
| --- | --- |
| `src/protocol.ts` | `RunCompleted.workspace?: { path, baseRevision? }`; `RunRequest.workspace` gains optional `path`, `baseTree`, `tree`; `baseRevision` is now filled. |
| `src/adapters/in-session.ts` | Completion reports `workspace: { path: <session cwd> }`. |
| `src/adapters/pi-subagents.ts` | Implementer always uses `workflowWorkspace(create=true)` (drop the finalization condition near lines 774-793); other roles use `msg.workspace.path` as `cwd` when present; completion reports `workspace`; reviewer prompt names the base and result trees. |
| `src/adapters/workspace.ts` | Export the manifest's `baseRevision` to the adapter's completion; no behavior change to creation. |
| `src/coordinator.ts` | Record base and result snapshots; send them on requests; `tree-binding` gate; re-snapshot after review and before the stamp; write the stamp before `finalize`; claim-wait rule in `tickInner`. |
| `src/recovery.ts` | Rebuild workspace path, base and result tree from metadata and the `run-completed` event; compare the live tree on re-adoption. |
| `src/verdict.ts` | Verdict record details carry `tree`; `failureFingerprint` takes the tree, with `artifactDigest` as the fallback when no tree exists. |
| `src/proof.ts` | `recordStamp` / `latestStamp` for `workgraph-proof stamp {json}`; durable write. |
| `src/types.ts` | Metadata key constants; `run-completed` audit event gains `workspacePath` and `tree`. |
| `test/helpers/scratch.ts` | `makeScratchRepo()`: a scratch graph inside an initialized git repository with one commit. |
| `test/helpers/fake-executor.ts` | Role scripts can report `workspace` and run an `onRequest` hook that edits files in the workspace. |
| `test/pi-subagents-adapter.test.ts` | Update the cases that pin the removed path (default requests with no `repoPath`, the upstream `worktree` flag; near lines 104, 276, 327, 351). |
| `README.md` | Add git to Requirements; document the workspace report, the private ref namespace, the stamp, and the claim-wait rule. |

## Implementation Details

### Snapshot module

**Pattern to follow**: the `git()` helper in `src/adapters/workspace.ts:19-27` (`execFileSync("git", ...)`, 20 s timeout, `GIT_TERMINAL_PROMPT=0`)

**Overview**: all git access for proof lives in one file.

```typescript
export interface Snapshot { commit: string; tree: string; ref: string }

export function isGitWorkspace(path: string): boolean;
/** Tree SHA of the working tree as it is now (tracked and untracked, ignored files excluded). */
export function treeOf(path: string): string;
/** treeOf, wrapped in a commit object and anchored at `ref`. */
export function snapshotWorkspace(path: string, ref: string, message: string): Snapshot;
export function treeOfCommit(path: string, commit: string): string;
export function changedFiles(path: string, baseTree: string, tree: string):
  Array<{ status: "A" | "M" | "D" | "R"; path: string; oldPath?: string }>;
export function fileAt(path: string, tree: string, file: string): string | undefined;
export function proofRef(issueId: string, name: string): string; // refs/workgraph/<sanitized issue>/<name>
```

**Key decisions**:

- `treeOf` copies the worktree's index (`git rev-parse --git-path index`) to a temp file when one exists, then runs `git add -A` and `git write-tree` with `GIT_INDEX_FILE` pointing at the copy. The real index is never written. Copying keeps the stat cache, so unchanged files are not rehashed.
- `snapshotWorkspace` runs `git commit-tree <tree> [-p HEAD] -m <message>` with a fixed author and committer identity passed through the environment, then `git update-ref <ref> <commit>`. A repository with no commits omits `-p`.
- Refs live under `refs/workgraph/`, which is not a branch namespace and is not pushed by default. Linked worktrees share refs, so a reviewer in another worktree can resolve them.
- Every function throws on failure; callers turn a throw into `tree-binding: unknown`.

**Implementation steps**:

1. Write `isGitWorkspace` (`git rev-parse --is-inside-work-tree`, false on throw).
2. Write `treeOf` with the temp-index copy; delete the temp file in `finally`.
3. Write `snapshotWorkspace`, `treeOfCommit` (`git rev-parse <commit>^{tree}`), `changedFiles` (`git diff --name-status -M <baseTree> <tree>`), `fileAt` (`git show <tree>:<file>`, undefined on failure).

**Feedback loop**:

- **Playground**: a `describe("snapshot")` block in `test/proof-binding.test.ts` on a `makeScratchRepo()`.
- **Experiment**: snapshot a clean repo, then with a modified tracked file, an untracked file, an ignored file, a deleted file, and a staged-but-uncommitted file. Assert the tree changes for the first, second, fourth and fifth and not for the ignored file; assert `git status --porcelain` and `git diff --cached --name-only` are identical before and after each snapshot; assert the ref resolves after `git gc --prune=now`.
- **Check command**: `npm test -- test/proof-binding.test.ts`

### Workspace report and routing

**Pattern to follow**: the existing shared-worktree path in `src/adapters/pi-subagents.ts` near lines 774-793 and 835-837

**Overview**: the implementer says where its work is; every later role goes there.

**Implementation steps**:

1. `src/protocol.ts`: add the optional fields. Schemas are non-strict, so older adapters stay valid.
2. In-session adapter: report `workspace: { path: ctx.cwd }` on implementer completions.
3. Bridge, implementer role: always call `workflowWorkspace(..., create=true)`; report `workspace: { path, baseRevision }` from the manifest.
4. Bridge, reviewer, revision and finalizer roles: when `msg.workspace.path` is set, launch with `cwd: msg.workspace.path` and do not look up a manifest. When it is absent, keep the current behavior. This removes the rejection of non-implementer roles that have no manifest of their own.
5. Coordinator: on an implementer completion set `run.workspacePath = msg.workspace?.path ?? run.cwd`, and pass `workspace.path` on every later request of the run.
6. Update `buildSubagentTask` for the reviewer: `The change under review is "git diff <baseTree> <tree>" in <path>. Do not modify any file.` Keep the artifact list for compatibility.
7. Update `test/pi-subagents-adapter.test.ts` for the removed upstream-`worktree` path.

**Feedback loop**:

- **Playground**: `test/workspace-claims.test.ts` using the real bridge with `installFakeSubagents`.
- **Experiment**: an in-session-style implementer completion reporting path P followed by a bridged reviewer request; assert the upstream request carries `cwd: P` and is accepted. Repeat with finalization configured and not configured.
- **Check command**: `npm test -- test/workspace-claims.test.ts`

### Base and result snapshots

**Overview**: one base per workspace per issue, one result per completed implementation or revision.

Metadata keys (all scalar strings): `workgraph_workspace_path`, `workgraph_base_commit`, `workgraph_base_tree`, `workgraph_result_commit`, `workgraph_result_tree`, `workgraph_accepted_tree`, `workgraph_finalized_tree`.

**Key decisions**:

- Non-isolated executor (the offer's `isolation` is `"none"`): the core snapshots `run.cwd` just before it sends the implementer request. The base then includes any uncommitted changes the user already had, so they are never attributed to the issue.
- Isolated executor: the base is the `baseRevision` the completion reports; the core resolves its tree with `treeOfCommit`.
- The base is keyed by workspace path. If the stored `workgraph_workspace_path` equals the workspace now in use, the stored base is kept across re-claims, promotion and re-approval. A different path (a fresh worktree) records its own base. An override release clears all of these keys.
- The result is snapshotted when an implementer or revision completion is accepted, to `proofRef(issue, "<runKey>/result-<attempt>")`.

**Implementation steps**:

1. In `dispatchImplementation` (near line 1347), before the request: if the selected executor is non-isolated and no base is stored for `run.cwd`, snapshot it and write the three base keys plus `workgraph_workspace_path`.
2. In `onCompleted`'s fenced implementer path (near lines 992-1096) and at the end of `runRevision`: resolve the workspace, establish the base for an isolated executor if needed, snapshot the result, and write the result keys in the same `transition` call that moves the issue to `judging`.
3. Add `workspacePath` and `tree` to the `run-completed` audit event.
4. Evaluate `tree-binding`: `pass` when both trees exist; `unknown` with the reason `workspace is not a git repository` (or the git error) otherwise. Under enforce, `unknown` escalates from `judging` with that reason plus `set gates.tree-binding to observe to close without it`. Under observe, record the would-block and continue with no tree (records simply omit it). Under off, skip snapshotting entirely.
5. Send `baseRevision`, `baseTree` and `tree` on reviewer, revision and finalizer requests.

**Feedback loop**:

- **Playground**: integration cases in `test/proof-binding.test.ts` on `makeScratchRepo()`, with a fake implementer whose `onRequest` hook writes a file.
- **Experiment**: (a) default config, medium risk, git repo: verdict record and stamp carry the result tree. (b) same on a non-git scratch: issue does not close, reason names git. (c) non-git with `tree-binding: "observe"`: issue closes, one would-block record. (d) a dirty checkout before claim: `changedFiles(base, result)` lists only the file the implementer wrote.
- **Check command**: `npm test -- test/proof-binding.test.ts`

### Binding the verdict, the fingerprint and the stamp

**Pattern to follow**: `recordVerdict` in `src/verdict.ts`; the gate tail of `judgeInner` near lines 2899-2968

**Overview**: every proof record names the tree, and the workspace is compared against it at two points.

```typescript
export interface Stamp {
  tree: string; baseTree: string; commit: string;
  workflowRunId: string; attempt: number;
  verdict?: { executionId: string; summary: string };
  gates: Record<string, GateResult>;   // latest result per evaluated gate
  finalizedTree?: string;              // set only when finalization changed the tree
}
export function recordStamp(cwd: string, issueId: string, stamp: Stamp, actor?: string): Promise<void>; // rejects on write failure
```

**Implementation steps**:

1. Pass `tree: run.resultTree` in the details given to `recordVerdict`.
2. Replace `artifactDigest(author.artifacts)` in the fingerprint with `run.resultTree ?? artifactDigest(author.artifacts)`.
3. After a review completion passes fencing and verdict parsing: if `treeOf(workspace) !== run.resultTree`, record `review-rejected` with the reason `workspace changed during review`, re-snapshot as the new result, and `continue`. Count this against `MAX_REVIEW_RETRIES`; when exhausted, escalate with that reason.
4. At the "gate passed" tail, before the `judging -> verifying` transition: compare `treeOf(workspace)` with `run.resultTree` again. On a mismatch, re-snapshot and `continue` the loop, so the new tree goes back through review (and, from phase 3, the check).
5. After the transition to `verifying` and before `finalize`: call `recordStamp`. A rejected write escalates from `verifying` and does not close. Write `workgraph_accepted_tree`.
6. After `finalize` returns true: if `treeOf(workspace)` differs from the stamp's tree, write `workgraph_finalized_tree` and a `workgraph-proof stamp-amended {finalizedTree}` record. Phase 3 adds the re-check on that tree. No block here.
7. Apply the same snapshot, stamp and amendment steps in `finishOneshot` (lines 773-886).

**Feedback loop**:

- **Playground**: `test/proof-binding.test.ts`, with reviewer and finalizer role scripts whose `onRequest` hooks edit a file.
- **Experiment**: (a) reviewer edits a file: the verdict is discarded and a second review is requested on the new tree. (b) a file is edited after the verdict (hook on the transition, or a direct write between `settle` calls): no close on the old tree; a second review runs. (c) finalizer edits a file: the stamp carries `finalizedTree` and the issue closes. (d) two blocking verdicts with identical findings: same fingerprint when the tree is unchanged, different when a file's content changed.
- **Check command**: `npm test -- test/proof-binding.test.ts`

### Claim-wait rule

**Pattern to follow**: the early returns at the top of `tickInner` (near line 2993)

**Overview**: no new issue is claimed into a non-isolated checkout that holds a run under judgment.

**Implementation steps**:

1. After executor selection and before the claim: if the selected executor's `isolation` is `"none"` and any run in `state.judged` has `workspacePath === ctx.cwd`, skip the claim for this tick with `logSkipOnce("workspace under review: <issue id>")`.
2. Isolated executors are never blocked by this rule.

**Feedback loop**:

- **Playground**: `test/workspace-claims.test.ts` with a non-isolated fake implementer and a reviewer that stalls.
- **Experiment**: two ready issues; while the first is in `judging`, settle again and assert the second is still `open` and unclaimed; complete the review and assert the second is then claimed. Repeat with an isolated fake implementer and assert the second is claimed while the first is still in review.
- **Check command**: `npm test -- test/workspace-claims.test.ts`

### Recovery

**Pattern to follow**: `src/recovery.ts:225-292` (rebuilding the author completion from the `run-completed` comment)

**Implementation steps**:

1. When rebuilding a run in `judging`, `revising` or `verifying`, read `workspacePath` and `tree` from the `run-completed` event and the base keys from metadata onto the run.
2. On re-adoption, if `treeOf(workspace)` differs from the recorded result tree, treat it as a workspace change: re-snapshot and send the run back through review.

**Feedback loop**:

- **Playground**: `test/workspace-claims.test.ts`, using the teardown-then-new-coordinator pattern from `test/recovery.test.ts`.
- **Experiment**: stall the review, tear the coordinator down, start a new one, complete the review; the verdict and stamp must carry the tree recorded before the restart. Repeat with a file edited while the coordinator was down.
- **Check command**: `npm test -- test/workspace-claims.test.ts`

## Testing Requirements

### Integration Tests

| Test File | Coverage |
| --- | --- |
| `test/proof-binding.test.ts` | Snapshot plumbing; tree on every record; edits during review and before the stamp; finalization-changed tree; fingerprint; non-git under enforce and observe. |
| `test/workspace-claims.test.ts` | Claim waiting; restart; base across re-claims; bridged reviewer for in-session work. |
| `test/pi-subagents-adapter.test.ts` | Updated expectations for unconditional worktrees and `cwd` routing. |

**Key scenarios**:

- One accepted issue: the verdict record, the stamp and `workgraph_accepted_tree` hold the same SHA.
- A re-claim of the same issue into the same checkout keeps the first base, so a file deleted in the first attempt still shows as deleted in `changedFiles`.
- Non-git workspace, default config, medium risk: no close, reason names git.

## Error Handling

| Error Scenario | Handling Strategy |
| --- | --- |
| Not a git repository, or any git command fails | `tree-binding: unknown`; enforce escalates with the reason, observe records a would-block and continues without a tree. |
| Workspace changes during review | Discard the verdict, re-snapshot, re-review, bounded by `MAX_REVIEW_RETRIES`. |
| Workspace changes after the verdict | Re-snapshot and return to review. |
| Stamp write fails | Escalate from `verifying`; no close. |
| Reported workspace path does not exist | Treat as a git failure: `tree-binding: unknown`. |

## Failure Modes

| Component | Failure Mode | Trigger | Impact | Mitigation |
| --- | --- | --- | --- | --- |
| `treeOf` | Real index modified | A bug in temp-index handling | The user's staged changes are altered | The feedback loop asserts `git status` and the staged list are unchanged; always set `GIT_INDEX_FILE`. |
| `treeOf` | Slow on a large repository | Many untracked files | Each snapshot takes seconds | Copying the index keeps the stat cache; accepted. |
| Snapshot commits | Ref accumulation | Many issues over time | `refs/workgraph/` grows | Accepted; document the namespace so it can be pruned by hand. |
| Review loop | Never settles | A human keeps editing the shared checkout during review | Repeated discarded verdicts | Bounded by `MAX_REVIEW_RETRIES`, then escalates with the reason. |
| Claim-wait rule | Starvation | A run parked in `judging` with no reviewer | In-session work stops | The skip log names the blocking issue; `workgraph_override` releases it. |
| Claim-wait rule | Second coordinator | Another Pi session in the same checkout | Its claims are not blocked | Named, not solved: the rule is per process. The tree comparisons still catch the resulting change. |
| Unconditional worktrees | Disk growth | Every bridged run now retains a worktree and branch | Worktrees accumulate | Existing behavior with finalization; README states it and how to remove them. |
| Recovery | Run from before the upgrade | No tree in its `run-completed` event | No recorded result tree | Snapshot at re-adoption and send through review. |

## Validation Commands

```bash
npm run typecheck
npm test -- test/proof-binding.test.ts
npm test -- test/workspace-claims.test.ts
npm test -- test/pi-subagents-adapter.test.ts
npm test
```

## Rollout Considerations

- **Breaking change**: under default policy, medium- and high-risk work in a directory that is not a git repository no longer closes. The README Requirements and the CHANGELOG say so and name `gates.tree-binding: "observe"`.
- **Behavior change**: the bridge retains a worktree and branch for every implementer run, and in-session work waits for the previous issue's review.
- **Rollback plan**: revert the phase commit. Refs under `refs/workgraph/` are inert and can be deleted with `git for-each-ref refs/workgraph --format='%(refname)' | xargs -n1 git update-ref -d`.

---

_This spec is ready for implementation. Follow the patterns and validate at each step._
