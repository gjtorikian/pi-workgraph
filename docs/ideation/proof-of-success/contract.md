# Proof of Success Contract

**Created**: 2026-11-19
**Readiness**: All 5 gates ready
**Status**: Approved
**Approval**: Express — single consolidated confirmation, no per-artifact review
**Supersedes**: None

## Problem Statement

In pi-workgraph an issue closes when an independent model lists no blocking findings. No code executes anything along the way: the verifying phase is a pass-through unless caller-defined finalization is configured (src/coordinator.ts:2901), and a one-shot issue closes on the child's exit code 0 while the audit trail says "one-shot verification passed" (src/coordinator.ts:846).

The verdict records complaints only. A verdict of {findings: []} closes an issue, no acceptance criterion is ever marked met with evidence, and criteria are one optional free-text string. The verdict names no commit or tree: every request sends baseRevision "" (src/coordinator.ts:2660), artifacts are path strings, and artifactDigest hashes those strings rather than content (src/verdict.ts:113). The verdict comment is written fire-and-forget (src/verdict.ts:187), so an issue can close with no persisted verdict.

Nothing detects an implementer lowering its own bar (deleted or skipped tests, new tests that pass without the change, files outside the plan, a gate switched off in a settings file inside the checkout), and nothing after close feeds back, so the false-accept rate is unknown. A wrong blocking finding is costly in the other direction: nothing asks the reviewer to back a blocker with the code before it sends work back for another implementer run and another review.

This affects the maintainer and every user of the open source package who relies on closed to unblock dependent issues: dependents start on work no code checked, and a wrong accept is invisible until someone trips over it.

## Goals

1. No issue at any risk tier closes when its check command fails, times out or is killed. At medium and high risk an issue cannot be approved without a check command or a recorded human waiver, so none closes there without a core-written receipt for the accepted tree or a waiver on its stamp. Today zero checks run.
2. No issue closes on a verdict that leaves any acceptance criterion unanswered or marked met without evidence. An empty verdict on an issue that has criteria never closes it.
3. Every verdict, check receipt and close stamp names the git tree it applies to. A workspace change during review discards the verdict, a change between the verdict and the stamp sends the issue back through check and review, and a tree changed by finalization is recorded on the stamp and re-checked.
4. Code detects a change that deletes or skips tests, adds tests that pass without the change, or touches files outside the approved plan's path targets. A detected violation gets one revision round, then parks for a human decision. A guard that cannot determine an answer records unknown and does not block.
5. Every gate-closed issue can carry an outcome record (clean, needed fixes with a round count, abandoned, or unknown), written through one tool. A caller-configured outcome step is launched in the background after close, holding neither a lease nor the foreground executor slot, and a scorecard reports how many accepted issues needed nothing. The core's source names no skill or hosting service.
6. A reviewer's blocking finding starts a revision only when it cites a file and line that exist in the reviewed tree and survives one recheck by the reviewer. Findings written by code (a failed check, a guard violation) are exempt from both steps.
7. Every review's provenance records the context it ran in, and the verdict record shows it.
8. An issue cannot close unless its verdict record was durably written. This rule has no mode.
9. Seven gates (review, tree-binding, check, criteria-evidence, weakened-tests, unproven-tests, scope) each have an off, observe or enforce mode per risk tier. By default check enforces at every tier and the other six enforce at medium and high and observe at low. An invalid gate name or mode stops dispatch with an error that names it. Observe records what the gate would have blocked, and a report lists blocks and would-blocks per gate.
10. The bar a run is judged against (check command, criteria, gate modes, risk tier) is frozen at claim. A later change is recorded and applies only to the next claim.

## Success Criteria

- [ ] With no gate configuration, check resolves to enforce at every tier and the other six gates resolve to enforce at medium and high and observe at low; an unknown gate name, an unknown mode, or the removed gateMode key is rejected with a message naming it; under observe the review gate records a would-block and the issue closes, and under off it records nothing; a gate set to enforce at high and off at low blocks only the high-risk issue; the gate report lists one block and one would-block under the gate that produced them; README.md contains every gate key exported by the gate list. — check: `npm test -- test/gate-modes.test.ts` → exits 0
- [ ] When the verdict comment cannot be written, the issue does not close under any gate mode, and the write failure is recorded as the reason. — check: `npm test -- test/verdict-durability.test.ts` → exits 0
- [ ] The verdict, the check receipt and the close stamp of one accepted issue carry the same tree SHA; a workspace edit made during review discards that verdict; an edit between the verdict and the stamp sends the issue back through check and review; a tree changed by finalization is recorded on the stamp and re-checked; the repeat-failure fingerprint changes when file content changes and stays the same when it does not; in a workspace that is not a git repository, under default configuration, a medium-risk issue does not close and the recorded reason names git. — check: `npm test -- test/proof-binding.test.ts` → exits 0
- [ ] While an issue is in judging, a second issue is not claimed into the same non-isolated workspace; after a coordinator restart in the middle of judging, the run still binds to the tree it recorded; the base recorded at an issue's first claim survives a re-claim; a bridged reviewer run for an in-session implementation is accepted and runs in the workspace the implementer reported. — check: `npm test -- test/workspace-claims.test.ts` → exits 0
- [ ] On a git-backed scratch with no gate configuration, a medium-risk reviewed issue and a planned issue whose check exits non-zero, times out, or is killed by a signal do not close, each with a recorded reason; a low-risk one-shot whose check fails does not close; a low-risk one-shot with no check closes with a stamp saying no check ran; a check that exits 0 writes a receipt holding the command digest, exit code, log sha256 and tree; a tree with a passing receipt is not checked a second time in verifying. — check: `npm test -- test/proof-check.test.ts` → exits 0
- [ ] Approving, or splitting into, medium- or high-risk work with no check command and no repository default is refused unless a waiver reason is given; waived work closes with a stamp that says waived and appears in the gate report; a legacy issue dispatched without approval and without a check does not close, and the reason names the waiver; a check command or gate mode changed after claim does not change what runs: the receipt's command digest equals the digest frozen at claim, the frozen modes apply, and the change is recorded. — check: `npm test -- test/check-waiver.test.ts` → exits 0
- [ ] Under default configuration, on a medium-risk issue with two criteria, a verdict of {findings: []} does not close it, a verdict that answers only one criterion does not close it, a criterion marked met with no evidence does not close it, and a verdict marking both met with evidence closes it. — check: `npm test -- test/criteria-evidence.test.ts` → exits 0
- [ ] A blocker citing an existing file and line that the reviewer confirms on recheck starts a revision; a blocker citing a file absent from the reviewed tree, or a line past the end of an existing file, drops to advisory and starts no revision; a blocker the reviewer downgrades on recheck starts no revision; a recheck that errors leaves the blocker standing; a finding written by code skips both steps and starts its revision. — check: `npm test -- test/blocker-recheck.test.ts` → exits 0
- [ ] A bridged review's provenance reports the context it ran in, and the persisted verdict record carries it. — check: `npm test -- test/review-context.test.ts` → exits 0
- [ ] An added skip marker, a deleted test file, a new test that passes on the base without the change, and a changed file outside the approved plan's path targets are each detected; each gets one revision round and then parks for a human decision; a change with none of the four records no violation and closes; with no approved plan, or a plan with no path-like targets, the scope guard records not applicable; when the base itself fails the check, unproven-tests records unknown and does not block, and a failing check on the change is reported as already failing on the base; a configured setup command runs before the check in a fresh worktree. — check: `npm test -- test/diff-guards.test.ts` → exits 0
- [ ] With an outcome step configured, a gate close launches it in the background with the caller's instructions verbatim, the close stamp and the finalization result, holding no lease and not delaying the next foreground run; the step's report through the outcome tool is recorded on the closed issue; the tool records an outcome with no executor at all; a step that ends or times out without reporting records unknown, including after a restart; with no outcome step configured none is launched; the scorecard counts clean, needed fixes, abandoned and unknown, and shows counts instead of a percentage under ten issues. — check: `npm test -- test/outcome.test.ts` → exits 0
- [ ] The core's source names no skill and no hosting service. — check: `bash -c 'test -d src && ! grep -rniE "babysit|github|gitlab|bitbucket" src'` → exits 0 (src exists and has no match)
- [ ] No suite is skipped, marked todo, or narrowed to a single test. — check: `bash -c 'test -d test && ! grep -rnE "\.(skip|todo|only)\(" test src --exclude=diff-guards.test.ts --exclude=guards.ts'` → exits 0 (no match; the two excluded files hold skip markers as guard fixtures)
- [ ] The full suite passes, with the existing suites reading their gate settings from the shared test config. — check: `npm test` → exits 0
- [ ] The project typechecks, including the new suites. — check: `npm run typecheck` → exits 0
- [ ] What the README says about each gate, the close stamp, the waiver and the outcome step matches the shipped behavior. — judgment call: The maintainer reads the README's proof sections against a real run's workgraph_status output.

## Scope Boundaries

### In Scope

- Seven named gates with off, observe or enforce per risk tier, validated whenever configuration is resolved; the existing gateMode key becomes the review gate's mode; a proof-record trail, a gate report, and a shared test config the existing suites switch to — Every other gate needs a mode and a place to record its result, and enforce defaults need an escape that is checked for typos.
- Verdict record must be durably written before close, with no mode — A proof that may not exist is not a proof.
- Tree binding: the implementer's completion reports its workspace and later roles run there; the core records the base once per issue and snapshots results as git trees under a private ref; verdict, receipt and stamp name the tree; new claims wait on a shared non-isolated workspace under review; the stamp is written before finalization; recovery persists all of it — The check, the evidence citations and the diff guards all need to know exactly which content they describe.
- Core-run check: a check command on create, approve and split, a repository default, a waiver recorded at approval, a runner that spawns its own process, one receipt per tree, and the bar frozen at claim — This is the only proof that does not depend on a model's word.
- Verdict answers every numbered acceptance criterion with met, unmet or unanswered plus evidence — Turns a pass from the absence of complaints into the presence of evidence.
- Blocking findings need a code-checked citation and survive one reviewer recheck; code-authored findings are exempt — A wrong blocker costs an implementer run and another review.
- Review context recorded in provenance and shown on the verdict record — Makes visible whether a review started without the author's context, at the cost of one field.
- Diff guards: weakened tests, unproven tests with a cached base-tree check result and an optional setup command, and files outside the approved plan's path targets; planner prompts ask for file paths — Stops the implementer from lowering the bar it is judged against.
- Outcome record, outcome tool, scorecard, and a caller-defined outcome step launched in the background after close under the existing finalizer role — Without a post-close signal the judge is never graded, and a step that waits on a pull request must not hold the foreground slot.
- Flaky-check handling: a failed check is rerun once, and a pass on the rerun is recorded as flaky — Useful once receipts exist, but nothing in the goals depends on it.
- A policy axis that rejects a review whose provenance does not attest a fresh context — The only reviewer-capable adapter launches every review fresh, so the axis has a single value today.

### Out of Scope

- Screenshots or video of visible changes — Needs a browser engine; not a control-plane concern.
- Running the changed application through a verify skill — That is model work; a caller can already do it in finalization.
- Opening, merging or watching pull requests in the core — Stays caller-defined through finalization and outcome instructions so the core names no hosting service.
- Scoped authorization for provenance, and protecting the store file from an executor with shell access — An executor can still misreport its model or rewrite records directly; the README's acknowledged trust boundary stays as it is.
- SQL schema migrations — The store has no migration mechanism; all new state goes in scalar metadata keys and comments.
- Naming any skill, including babysit, in source or defaults — Open source users bring their own; only user configuration names a skill.
- Mutation testing of changed lines — Cost and runner coupling are out of proportion to the unproven-tests guard that covers the common case.
- Running several foreground subagents at once in the bridge — Only the outcome step needs background mode; the bridge's serial foreground queue is unchanged.

### Future Considerations

- A reliability checklist whose items are triggered by patterns in the diff
- Feeding outcome records back into default risk tiers
- Re-verifying an accepted change after it is deployed

## Decisions Considered and Rejected

- **The babysit-style step runs after close as a caller-defined outcome step, alongside an outcome record and a tool to report one.** — rejected: Running it inside finalization, before close.. That would hold the lease until the pull request is green and make dependent issues wait that long.
- **The outcome step is launched in the executor's background mode and reports through the outcome tool.** — rejected: Running it in the bridge's foreground queue.. A step waiting on a pull request would hold the single foreground slot and queue other issues' reviews behind it; upstream pi-subagents 0.89.1 documents an async launch with a completion event.
- **The automatic outcome step stays in the Full tier.** — rejected: Shipping only the record, the tool and a context nudge, with the step deferred to Stretch, as two critics recommended.. The user wants the step to start by itself after close, and background launch removes the capacity cost that motivated deferring it.
- **The outcome step reuses the existing finalizer role with a background flag.** — rejected: A new outcome role.. Role lists are repeated in about ten places and silently drop a role they do not know; the cost is that the finalizer's model and skills settings apply to both steps.
- **The core itself runs the check command and writes the receipt.** — rejected: A verifier executor runs the command and reports the receipt.. A self-reported receipt is the same trust gap the project has today.
- **Every new gate enforces by default at medium and high risk.** — rejected: A split where proof-record rules enforce and heuristic guards start in observe.. The user chose strict defaults and accepted the breaking change; the README marks the protocol experimental until 1.0, and every gate keeps observe and off as an escape.
- **Check enforces at every tier, and the other six gates observe at low risk.** — rejected: Leaving the low tier unstated, as the first draft did.. One-shot work is always low risk, so without a stated default the one-shot close the problem cites could stay unchecked while every criterion passed.
- **Medium- or high-risk work with no check can be approved only with an explicit waiver reason, and closes stamped waived.** — rejected: Always refusing approval without a check.. Refusing outright pushes people to label work low risk to get unstuck, which hides the missing check instead of recording it.
- **The scope guard reads the path-like targets of the plan approved at the plan gate.** — rejected: New human-written touches and out-of-scope fields on every issue.. No new authoring per issue; work without an approved plan, or with no path-like targets, records the guard as not applicable.
- **A blocking finding needs a code-checked file and line citation and then one reviewer recheck.** — rejected: The citation check alone.. A citation check cannot tell a real blocker from a wrong one that happens to cite a real line.
- **The check command, waiver and all new state live in scalar metadata keys and comments; acceptance criteria stay one stored string that code splits into numbered lines.** — rejected: New columns or a structured criteria table.. The store has no migration mechanism and metadata holds only scalars.
- **The check runner spawns its own process and treats a signal or timeout as a failure with a reason.** — rejected: Using pi.exec.. pi.exec reports exit code 0 for a child killed by a signal.
- **Uncommitted work is snapshotted as a git tree by the core under a private ref, without touching the user's index or branches.** — rejected: Requiring executors to commit their work.. Nothing commits today, in-session work happens in the user's own checkout, and an unreferenced tree would be pruned by git gc.
- **Unproven tests are detected by running the check on the base with only the test-file changes applied.** — rejected: Parsing the test runner out of the check command and running the changed test files on the base.. It works with any runner; the parsing approach reported not run on most changes in the prior art reviewed.
- **The base tree's check result is cached per tree and ships with the diff guards.** — rejected: Leaving every base run in the Stretch tier, as the first draft did.. On a red base the unproven-tests guard would read every new test as proven.
- **A guard violation gets one revision round as a code-authored blocking finding, then parks for a human decision.** — rejected: Counting guard violations against the revision bound until escalation.. A deliberate test change needs a human yes, not three more implementer runs.
- **A diff guard that cannot determine an answer records unknown and does not block; the review, tree-binding, check and criteria-evidence gates block on unknown under enforce.** — rejected: Blocking on every unknown.. A red base branch or a missing setup command would otherwise hold work whose own check and review passed.
- **Later roles run in the workspace the implementer's completion reported, and the bridge creates a workgraph-owned worktree for its own implementers whether or not finalization is configured.** — rejected: Keeping upstream-owned worktrees when finalization is not configured.. The core cannot run a check or snapshot a tree in a workspace whose path it never learns, and a bridged reviewer must be able to review an in-session implementation.
- **While an issue is in judging or verifying, no new issue is claimed into the same non-isolated workspace.** — rejected: Having the reviewer read a detached worktree of the snapshot so the live checkout can move on.. Simpler, and the close can still compare against the live checkout; the cost is that in-session work goes through review one issue at a time.
- **The close stamp is written before finalization; a tree changed by finalization is recorded on the stamp and re-checked.** — rejected: Blocking the close whenever the tree differs after finalization.. Finalization's external effects have already happened by then, so a block would strand them.
- **The whole bar is frozen at claim: check command, criteria, gate modes and risk tier.** — rejected: Freezing only the check command, as the first draft did.. Settings are re-read from a file inside the checkout on every lookup, so an implementer could switch a gate off mid-run.
- **The gateMode key is removed and becomes the review gate's mode.** — rejected: Keeping gateMode beside the new per-gate modes.. Two mode vocabularies on one policy object; an old configuration gets an error naming the replacement.
- **Verdict durability is an unconditional rule with no mode.** — rejected: A mode-controlled durability gate.. Observe would have to record a would-block at the moment a record write had just failed.
- **Existing suites move to a new shared test config that sets every gate explicitly.** — rejected: The first draft's assumption that a shared test config already existed.. Fourteen suites declare their own config at the default medium tier, so enforce-by-default would break every existing close-path test.
- **Criteria include cases that run with no gate configuration on a git-backed scratch.** — rejected: Criteria whose suites all set their gates explicitly.. Every command could exit 0 while the shipped default was off.
- **Fresh-context independence ships as recorded provenance; the policy axis that rejects a review moves to Stretch.** — rejected: Shipping the rejecting policy axis in Full.. The only reviewer-capable adapter launches every review fresh, so the axis has one value today; the repository's own decision log deferred it for that reason (src/policy.ts:8-12).

## Execution Plan

_Added during Phase 5 handoff. Pick up this contract cold and know exactly how to execute._

### Dependency Graph

```
Gate modes and durable proof records
  └── Tree binding  (blocked by Gate modes and durable proof records)
        ├── Core-run check and waiver  (blocked by Tree binding)
              ├── Diff guards  (blocked by Core-run check and waiver, Reviewer verdict hardening)
              └── Outcome step and scorecard  (blocked by Core-run check and waiver)
        └── Reviewer verdict hardening  (blocked by Tree binding)
```

### Execution Steps

**Run the project** (recommended) — autopilot reads this contract, plans dependency waves, runs independent phases in parallel, and gates on failure:

```bash
/ideation:autopilot docs/ideation/proof-of-success/contract.md
```

**Or run it unattended** — a `/goal` is a durability wrapper around the same autopilot run: Claude re-checks the condition before it is allowed to stop, so failures get repaired and re-run. Generated by `contract-gen --print-goal`; this is the only copy of that string:

```
/goal Drive the Proof of Success contract (proof-of-success) to completion with /ideation:autopilot.

1. Run `/ideation:autopilot docs/ideation/proof-of-success/contract.md`. All commits belong on branch ideation/proof-of-success — switch to it before any run.
2. It dispatches a BACKGROUND workflow. Wait for the completion notification — never start a second autopilot run while one is in flight.
3. Then run the ideation plugin's `scripts/verify.mjs` against `docs/ideation/proof-of-success/contract-data.json` and leave its VERIFY line in the conversation. Resolve the plugin's install directory first — `${CLAUDE_PLUGIN_ROOT}/scripts/verify.mjs` is a placeholder, not a shell variable, and bash will not expand it. That line is the only evidence this goal is judged on.
4. If anything failed, fix the spec or the implementation and go back to step 1. Autopilot skips phases that already have commits.

Done when the most recent VERIFY line reads fail=0 and commits=6/6 — or when two consecutive VERIFY lines are identical and still failing, in which case name the failing checks and stop, because a contract whose checks have rotted must not trap the run.
```

**Or run phases manually** in dependency order:

**Strategy**: Sequential

1. **Phase 1** — Gate modes and durable proof records _(blocking)_

   ```bash
   /ideation:execute-spec docs/ideation/proof-of-success/spec-phase-1.md
   ```

2. **Phase 2** — Tree binding _(blocking)_

   ```bash
   /ideation:execute-spec docs/ideation/proof-of-success/spec-phase-2.md
   ```

3. **Phase 3** — Core-run check and waiver _(blocking)_

   ```bash
   /ideation:execute-spec docs/ideation/proof-of-success/spec-phase-3.md
   ```

4. **Phase 4** — Reviewer verdict hardening _(blocking)_

   ```bash
   /ideation:execute-spec docs/ideation/proof-of-success/spec-phase-4.md
   ```

5. **Phase 5** — Diff guards _(blocked by Core-run check and waiver, Reviewer verdict hardening)_

   ```bash
   /ideation:execute-spec docs/ideation/proof-of-success/spec-phase-5.md
   ```

6. **Phase 6** — Outcome step and scorecard _(blocked by Core-run check and waiver)_

   ```bash
   /ideation:execute-spec docs/ideation/proof-of-success/spec-phase-6.md
   ```

---

_This contract was generated from brain dump input. Review and approve before proceeding to specification._
