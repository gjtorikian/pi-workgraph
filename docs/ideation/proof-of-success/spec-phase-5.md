# Implementation Spec: Proof of Success - Phase 5

**Contract**: ./contract.md
**Estimated Effort**: XL

Phase title: **Diff guards**

## Technical Approach

A check and a review both judge the change against a bar. This phase stops the implementer from moving the bar. Three guards read the diff between the base tree and the result tree (both recorded in phase 2) and each maps to one gate:

- `weakened-tests`: a test file was deleted, or a skip marker was added.
- `unproven-tests`: new or changed tests pass on the base without the change, so they prove nothing about it.
- `scope`: a file changed that the approved plan's path targets do not cover.

The first and third are pure diff inspection. The second runs the check (phase 3) in a throwaway worktree of the base with only the test-file changes applied. That works with any test runner, because it never parses the command. It needs two supporting pieces: the base tree's own check result, cached per tree, so a red base reads as "unknown" instead of "proven", and an optional setup command, because a fresh worktree has no installed dependencies.

A detected violation is a code-authored blocking finding. It gets one revision round that does not count against the revision bound. If the same gate is still violated on the next tree, the issue parks for a human decision through the existing decision flow. A guard that cannot determine an answer records `unknown` and never blocks.

## Decisions Considered and Rejected

_Carried from the contract; consult before making gap decisions._

- **The scope guard reads the path-like targets of the plan approved at the plan gate** — rejected: new human-written touches and out-of-scope fields on every issue. No new authoring per issue; work without an approved plan, or with no path-like targets, records the guard as not applicable.
- **Unproven tests are detected by running the check on the base with only the test-file changes applied** — rejected: parsing the test runner out of the check command. It works with any runner; the parsing approach reported not run on most changes in the prior art reviewed.
- **The base tree's check result is cached per tree and ships with the diff guards** — rejected: leaving every base run in the Stretch tier. On a red base the unproven-tests guard would read every new test as proven.
- **A guard violation gets one revision round as a code-authored blocking finding, then parks for a human decision** — rejected: counting guard violations against the revision bound until escalation. A deliberate test change needs a human yes, not three more implementer runs.
- **A diff guard that cannot determine an answer records unknown and does not block** — rejected: blocking on every unknown. A red base branch or a missing setup command would otherwise hold work whose own check and review passed.
- **Every new gate enforces by default at medium and high risk** — rejected: a split where heuristic guards start in observe. The user chose strict defaults; every gate keeps observe and off as an escape.
- **The whole bar is frozen at claim** — rejected: freezing only the check command.

## Feedback Strategy

**Inner-loop command**: `npm test -- test/diff-guards.test.ts`

**Playground**: vitest on `makeScratchRepo()`, with the fake implementer's `onRequest` hook writing, deleting and editing files, and check commands that are small shell scripts.

**Why this approach**: the guards are functions of two git trees, so real trees built in a temp repository are the only faithful input.

## File Changes

### New Files

| File Path | Purpose |
| --- | --- |
| `src/guards.ts` | The three guards, test-file classification, skip-marker patterns, a small glob matcher, and the throwaway-worktree helper. |
| `test/diff-guards.test.ts` | Each guard's detection, the clean case, the round-then-park sequence, not-applicable and unknown results, setup command. |

### Modified Files

| File Path | Changes |
| --- | --- |
| `src/coordinator.ts` | Evaluate the three gates between the check and the review; guard rounds outside the revision bound; park for a decision on a repeat; report a failing check on a red base. |
| `src/check.ts` | `baseReceipt(run)`: the base tree's check result, cached per tree and command; run an optional setup command first. |
| `src/snapshot.ts` | `addedLines(path, baseTree, tree, files)` for skip-marker detection; `withWorktree(repo, commit, fn)` to create and always remove a detached worktree. |
| `src/plan.ts` | `planPathTargets(plan): string[]`. |
| `src/types.ts` | Metadata key constants for guard rounds and allowances; the `PlanStep.targets` description asks for repository-relative file paths. |
| `src/settings.ts` | `check.setup` and `check.testGlobs` under `"workgraph"`. |
| `src/tools.ts` | `workgraph_answer_decision`: the answer `allow` to a guard question records an allowance for that gate on the issue. |
| `src/adapters/in-session.ts` | Planner prompt (near line 163): list the repository-relative file paths each step expects to change. |
| `src/adapters/pi-subagents.ts` | Same sentence in the planner task. |
| `README.md` | The three guards, what each detects and exempts, the round and the decision, `setup` and `testGlobs`. |

## Implementation Details

### Classification and matching

**Overview**: decide which changed files are tests, and which added lines disable one.

```typescript
export const DEFAULT_TEST_GLOBS = [
  "**/*.test.*", "**/*.spec.*", "**/*_test.*", "**/test_*.py",
  "**/test/**", "**/tests/**", "**/__tests__/**",
];
export function globToRegExp(glob: string): RegExp;          // supports **, *, ?
export function isTestFile(path: string, globs: readonly string[]): boolean;
export const SKIP_MARKERS: readonly RegExp[];
```

**Key decisions**:

- A hand-written matcher of about twenty lines, not `path.matchesGlob`, which is still experimental on the minimum supported Node.
- A glob with no slash matches a file name at any depth.
- `SKIP_MARKERS` covers the common forms: `it.skip(`, `test.skip(`, `describe.skip(`, `.todo(`, `.only(`, `xit(`, `xdescribe(`, `@pytest.mark.skip`, `@unittest.skip`, `t.Skip(`, `#[ignore]`, `@Disabled`, `@Ignore`. Build these patterns so the source file does not contain a literal that the repository's own no-skipped-tests check would match in other files; `src/guards.ts` and `test/diff-guards.test.ts` are the two files that check excludes.

**Feedback loop**:

- **Playground**: a `describe("classification")` block.
- **Experiment**: `src/a.test.ts`, `pkg/tests/x.py`, `foo_test.go`, `src/testing.ts` (not a test), `README.md`; each marker in a line of plausible code, and a line that merely mentions "skip" in prose.
- **Check command**: `npm test -- test/diff-guards.test.ts`

### `weakened-tests`

```typescript
export interface GuardFinding {
  result: GateResult;                 // pass | violation | not-applicable | unknown
  files: string[];
  reason?: string;
}
export function weakenedTests(repo: string, baseTree: string, tree: string, globs: readonly string[]): GuardFinding;
```

**Key decisions**:

- Violation when a test file has status `D` (a rename with status `R` is not a deletion), or when a line added to a test file matches a skip marker.
- Added lines come from `git diff -U0 <baseTree> <tree> -- <files>`, reading lines that start with a single `+`.
- No changed test files: `pass`.

**Feedback loop**:

- **Playground**: `test/diff-guards.test.ts`; build each tree by having the implementer hook edit files.
- **Experiment**: delete a test file; rename one; add a skip marker to an existing test; add a new test file with no marker; change only non-test files.
- **Check command**: `npm test -- test/diff-guards.test.ts`

### `scope`

**Pattern to follow**: `latestPlan` and `planApprovedOf` (in `src/plan.ts` and `src/lifecycle.ts`)

```typescript
export function planPathTargets(plan: PlanT): string[];
export function scopeGuard(changed: string[], targets: string[], globs: readonly string[], manifestChanged: boolean): GuardFinding;
```

**Key decisions**:

- A target is path-like when it has no whitespace or parenthesis and contains a `/` or ends in a file extension. Symbol names are ignored.
- A target with no extension that names a directory covers everything under it; a target containing `*` is matched as a glob.
- `not-applicable` when the issue has no approved plan, or the plan has no path-like target.
- Never out of scope: test files; lockfiles (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lockb`, `Cargo.lock`, `go.sum`, `Gemfile.lock`, `poetry.lock`, `uv.lock`) when a manifest in the same directory changed; anything under `.workgraph/`.
- The planner prompts change so plans carry paths. The existing cap of twenty targets per step stays.

**Feedback loop**:

- **Playground**: a `describe("scope")` block for the pure function, plus one integration case with a planned issue whose approved plan lists `src/a.ts`.
- **Experiment**: change `src/a.ts` only; `src/a.ts` and `src/b.ts`; `src/a.ts` and `src/a.test.ts`; `package.json` and `package-lock.json` with a plan targeting `package.json`; a plan whose only targets are symbol names; a reviewed issue with no plan.
- **Check command**: `npm test -- test/diff-guards.test.ts`

### Base receipt and setup

**Pattern to follow**: `ensureReceipt` (phase 3)

**Overview**: the check's result on the base tree, computed once per tree and command.

```typescript
/** Runs fn in a detached worktree of commit; always removes it. */
export function withWorktree<T>(repo: string, commit: string, fn: (path: string) => Promise<T>): Promise<T>;
export function baseReceipt(run: CoordinatorRun): Promise<CheckReceipt | { unknown: string }>;
```

**Key decisions**:

- The worktree is created with `git worktree add --detach <tmp dir> <base commit>` and removed with `git worktree remove --force` in `finally`. The base commit is the phase 2 snapshot commit, so a dirty base is reproduced exactly.
- `check.setup`, when configured, runs with the phase 3 runner before the first check in each fresh worktree. A failed setup yields `{ unknown: "setup failed: <reason>" }`.
- The result is cached in memory by base tree and command digest, and written as a receipt comment on the issue.
- Use in the check gate (phase 3 code): when the change's own check fails, compute the base receipt. If the base fails too, escalate with `the check already fails on the base tree: <reason>` instead of starting a revision. If it cannot be determined, proceed as phase 3 does.

**Feedback loop**:

- **Playground**: integration cases whose check command reads a marker file, so the test controls pass or fail per tree.
- **Experiment**: base passes, change fails (revision as before); base fails, change fails (escalated, reason names the base, no revision request); setup command writes a file the check requires (check passes only when setup ran); setup command exits 1 (result unknown).
- **Check command**: `npm test -- test/diff-guards.test.ts`

### `unproven-tests`

```typescript
export function unprovenTests(run: CoordinatorRun, changedTestFiles: string[]): Promise<GuardFinding>;
```

**Key decisions**:

- `not-applicable` when no test file was added or modified, or the bar has no check.
- `unknown` when the base receipt failed or could not be determined. This never blocks.
- Otherwise, in one worktree of the base commit (after setup): `git checkout <result commit> -- <added and modified test files>`, then run the check. A pass is a `violation` (`new or changed tests pass without the change: <files>`). A failure is a `pass`.
- It runs only after the change's own check passed, so a failure there means the tests depend on the change.

**Feedback loop**:

- **Playground**: a check command that runs a one-line shell test file added by the implementer.
- **Experiment**: a new test that asserts something already true on the base (violation); a new test that needs the implementation file (pass); only non-test files changed (not applicable); a red base (unknown, issue still closes).
- **Check command**: `npm test -- test/diff-guards.test.ts`

### Round, then decision

**Pattern to follow**: the blocking branch of `judgeInner`; `requestDecision` (near line 1961) and `workgraph_answer_decision` (`src/tools.ts` near line 611)

**Overview**: one chance for the implementer, then a human.

Metadata: `workgraph_guard_rounds` and `workgraph_guard_allowed`, each a comma-joined list of gate names.

**Implementation steps**:

1. In each `judgeInner` iteration, after the check gate passes and before the reviewer is selected: evaluate `weakened-tests` and `scope`, then `unproven-tests`. Record each gate result. Skip a gate whose mode is `off`, and record `pass` with the reason `allowed by <actor>` for a gate listed in `workgraph_guard_allowed`.
2. A `violation` under enforce for a gate not yet in `workgraph_guard_rounds`: add the gate to that key, build a code-authored blocking finding (`criterion: <gate name>`, `note: <reason>`, `evidence: <files>`), and send it down the revise path. Guard rounds do not count against `maxRevisions`: compare `attempt - 1 - <number of guard rounds>` with the bound.
3. A `violation` under enforce for a gate already in `workgraph_guard_rounds`: park for a decision. Add a core-authored variant of `requestDecision` that takes a question string, sets the same decision metadata, and releases the lease as that function does. The question names the gate, the files, and ends with `Reply "allow" to accept these changes, or describe what to change.`
4. `workgraph_answer_decision`: when the pending question is a guard question and the trimmed, lower-cased answer is `allow`, add the gate to `workgraph_guard_allowed`. Any other answer is carried to the next run as the decision text, as today.
5. Under observe, record the would-block and continue.
6. An override release clears both keys.

**Feedback loop**:

- **Playground**: `test/diff-guards.test.ts`, with an implementer hook that adds a skip marker on the first run and leaves it on the revision.
- **Experiment**: first tree violates (one revision requested whose prior findings hold the code-authored finding; `workgraph_attempt` advanced but the bound not consumed); second tree still violates (phase `escalated`, decision pending, question names the file); answer `allow`, approve again (closes, gate record says allowed). Separately: the revision removes the marker (closes with no decision). And: a change that violates nothing closes with three `pass` or `not-applicable` records.
- **Check command**: `npm test -- test/diff-guards.test.ts`

## Testing Requirements

### Unit Tests

| Test File | Coverage |
| --- | --- |
| `test/diff-guards.test.ts` | `globToRegExp`, `isTestFile`, skip markers, `scopeGuard`, `planPathTargets`. |

### Integration Tests

| Test File | Coverage |
| --- | --- |
| `test/diff-guards.test.ts` | Each guard end to end under default config; round then decision; clean change; not applicable; unknown; base receipt; setup. |

**Key scenarios**:

- All four detections: added skip marker, deleted test file, new test passing on the base, file outside the plan's targets.
- A change with none of the four records no violation and closes.
- A red base: `unproven-tests` is `unknown` and does not block; a failing check on the change is escalated as already failing on the base.

## Error Handling

| Error Scenario | Handling Strategy |
| --- | --- |
| Git diff or worktree command fails | The guard returns `unknown` with the git error; no block. |
| Setup command fails | `unknown`, reason `setup failed`. |
| Worktree removal fails | Log; continue. The directory is under the OS temp dir. |
| No approved plan or no path targets | `scope: not-applicable`. |

## Failure Modes

| Component | Failure Mode | Trigger | Impact | Mitigation |
| --- | --- | --- | --- | --- |
| `weakened-tests` | False positive | A legitimately removed obsolete test | One revision round, then a human decision | By design; `allow` clears it for the issue. |
| `weakened-tests` | Missed weakening | An assertion loosened without a marker | Not detected | Named; the reviewer and `unproven-tests` are the other lines of defense. |
| `scope` | Noisy plans | A plan whose targets were written as hints | Frequent out-of-scope findings on planned work | Planner prompts now ask for paths; exemptions cover tests and lockfiles; `scope: "observe"` is the escape. |
| `unproven-tests` | Never fires | The check needs dependencies and no setup command is set | Base run fails, result `unknown` | Recorded and shown in `workgraph_gates`, so the gap is visible; README explains `check.setup`. |
| `unproven-tests` | Slow | Setup plus two check runs per issue with test changes | Minutes added | Base receipt is cached per tree; the guard runs only when test files changed. |
| Worktree helper | Leaked worktree | Process killed mid-run | A stale entry in `git worktree list` | `git worktree prune` clears it; README says so. |
| Decision flow | Allowance too broad | `allow` covers the gate for the whole issue | A later, different weakening in the same issue passes | Named, accepted; the gate record still lists the files each time. |

## Validation Commands

```bash
npm run typecheck
npm test -- test/diff-guards.test.ts
npm test -- test/proof-check.test.ts
npm test
```

## Rollout Considerations

- **Breaking change**: at medium and high risk, a change that weakens tests, adds unproven tests, or leaves the approved plan's paths now takes a revision round and then waits on a human.
- **Monitoring**: `workgraph_gates` lists blocks, would-blocks and unknowns per guard, which shows whether a guard is noisy or blind in a given repository.
- **Rollback plan**: revert the phase commit; each guard has `off` as a no-code escape.

---

_This spec is ready for implementation. Follow the patterns and validate at each step._
