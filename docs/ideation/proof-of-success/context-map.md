# Context Map: proof-of-success

**Phase**: 6
**Gates**: 5/5 ready
**Verdict**: GO

**Start here**: write `Outcome`, `recordOutcome`, `latestOutcome` and `scorecard` in `/Users/gjtorikian/Developer/pi-workgraph/src/outcome.ts`, with the `describe("record")` and `describe("scorecard")` blocks in `/Users/gjtorikian/Developer/pi-workgraph/test/outcome.test.ts`. Then run `npm test -- test/outcome.test.ts`. They need only the store. Before any bridge code, do the spec's verification step: it decides whether the bridge offers background launch at all. Baseline: `tsc --noEmit` exits 0 at `0ade818`, and the hosting-name grep over `src` exits 0 (both run by this scout). `npm test` was not run.

Five things to know before writing code:

1. The bridge ties the `finalizer` role to `config.finalization` in three places: the offer, a rejection and the timeout. With only `WORKGRAPH_OUTCOME` set, nothing offers `finalizer` and a request is rejected as `finalization is disabled`. The spec does not mention it (first item under Risks).
2. A background run kept in the bridge's `runs` map takes one of its four slots, and `launchNext` can submit it a second time. Four pending steps would stop all dispatch.
3. The close is in `acceptAndClose` (`src/coordinator.ts` 4669-4764), not in `judgeInner`'s tail. `finishOneshot` runs inside the `completing` latch, so an awaited launch there drops the next run's completion.
4. A fake executor completes inside the request emit. Tracking written "on acceptance", as the spec orders it, loses that completion and then writes `pending` over a report the step already made.
5. Upstream shapes were confirmed by reading a cached copy of pi-subagents 0.41.0 only. 0.34.8 (the bridge's verified line) and 0.89.1 (the line the contract cites) are not on this machine. The spec also leaves ten behaviors open; each has a recommended reading under Risks.

This map extends the phase 5 map. The phase 1 to 5 sections are retained under each heading, unchanged. Paths in the phase 6 sections are relative to `/Users/gjtorikian/Developer/pi-workgraph/` unless written in full.

## Gates

| Gate                 | Status | Evidence |
| -------------------- | ------ | -------- |
| Scope clarity        | ready  | The spec names 2 new and 12 modified files with a concrete change each. Four more files may change, each named with its change under Dependencies: `src/executor-registry.ts`, `src/lifecycle.ts`, `test/finalization-config.test.ts`, `test/pi-subagents-plan-critic.test.ts`. The bridge change has two specified results (offer background launch, or do not), chosen by the verification step. |
| Pattern familiarity  | ready  | All five "Pattern to follow" references were read at their current locations: `src/finalization.ts` (5-24) and `recordVerdict` (`src/verdict.ts:536-564`); `workgraph_answer_decision` (`src/tools.ts:749-838`); `launchNext` (`src/adapters/pi-subagents.ts:682-696`) and the response handler (1110-1217); `finalize` (`src/coordinator.ts:4443-4648`). Analogues read: `acceptAndClose`, `finishOneshot`, `onCompleted`, the selection check in `obtainCritique`, `finalizationValue`, `latestStamp`, `latestVerdictRecord`, both fakes. |
| Dependency awareness | ready  | Consumers are mapped for every changed symbol: `ExecutorOffer`, `RunRequest`, `WorkgraphConfig`, `LeaseEvent`, the tool registry, `StoreOp`, `onCompleted`, both close paths, `reconcile`, `launchNext`, the bridge offer, both fakes. No existing suite sets `outcome`, so the launch reaches none of them. The upstream contract was read for 0.41.0 only (Key Patterns, "Upstream as read"). |
| Edge case coverage   | ready  | Forty concrete edge cases in eight groups under Edge Cases, including a completion that arrives before its tracking exists, a background run that `launchNext` would submit twice, a gate close that writes no stamp, and a second close that reads as already graded. |
| Test strategy        | ready  | Commands confirmed against `package.json`: `npm run typecheck` (`tsc --noEmit`, exit 0 at `0ade818`), `npm test -- test/outcome.test.ts`, `npm test -- test/pi-subagents-adapter.test.ts`, the hosting-name grep (exit 0 at baseline), `npm test` (`vitest run --no-file-parallelism`), plus regressions `npm test -- src/tools.test.ts`, `test/pi-subagents-plan-critic.test.ts`, `test/recovery.test.ts`, `test/judgment.test.ts`. Every experiment has a seam: `CoordinatorDeps.now` for the deadline, `installFakeSubagents({ singleForeground: true })` for the bridge, the restart pattern for recovery. git 2.55.0 and Node v26.13.0 are installed. |

## Key Patterns

### Phase 6

Spec line references, corrected, part 1 (core):

| Spec says | Now |
| --- | --- |
| `src/finalization.ts` (schema) and `recordVerdict` | `FinalizationResult` and `parseFinalizationResult`, `src/finalization.ts` 5-24. `recordVerdict` `src/verdict.ts` 536-564; `latestVerdictRecord` 601-619. `Stamp` `src/proof.ts` 336-362; `recordStamp` 385-420; `latestStamp` 521-553 |
| `workgraph_answer_decision` (`src/tools.ts` near 611) | 749-838. `prepare` 246-252; `workgraph_override` 666-747 (close 706-713, key clearing 723-728); `workgraph_status` 840-981 (`Last verdict:` 919, `Gates:` 933, `Lease:` 956-965, details 966-980); `workgraph_gates` 983-1008 |
| `finalizationValue`, `FLAGS` | `src/config.ts`: `WorkgraphConfig.finalization` 89-90; `FLAGS` 212-303 (finalization entry 267-271); `stringValue` 317-326; `finalizationValue` 535-562; `resolveConfig` 590-597; `resolveConfigWithoutPolicy` 608-690 (finalization at 618) |
| `finalize` (`src/coordinator.ts` 2341-2551) | 4443-4648. Selection 4452-4468; request literal 4500-4520; `awaitCompletion` 4565-4569 |
| the close in `judgeInner`'s tail | `acceptAndClose` 4669-4764: `close` 4735-4740, `untrackLease` 4741, `dropJudgedRun` 4763. Called at 5070 (review off) and 5596 (gate passed) |
| `finishOneshot` | 2421-2625: `close` 2595-2600, `untrackLease` 2601, `dropJudgedRun` 2603. Called at 2813, inside the `completing` latch (2676-2866) |
| the discard branch in `onCompleted` (906-919) | `onCompleted` 2627-2880: seen check 2638; inbox route 2644-2649; unknown-run branch 2651-2659; latch 2674-2676; continuations outside the latch 2867-2879 |
| each tick, and reconcile | `tick` 5612-5624; `tickInner` 5626 (early returns 5634-5658); `reconcile` 6312; `teardown` 6144; `heldRuns` 2137-2139; `inFlightCounts` 2324-2339; `CoordinatorState` 699-733; `CoordinatorDeps.now` 365-366 |

Spec line references, corrected, part 2 (protocol, store, bridge):

| Spec says | Now |
| --- | --- |
| `ExecutorOffer`, `RunRequest` | `src/protocol.ts` 123-142 and 153-223; `RunCompleted` 283-329; the version-gate comment and constants 424-451 |
| `src/types.ts` | key constants 94-190 (`WORKGRAPH_GUARD_KEYS` 185-190); `LeaseEvent` 260-337; `AnswerDecisionParams` 613-620 |
| `src/store.ts` | `StoreOp` 80-97; `closeSync` 666-679; `listInProgressUpdatedBeforeSync` 793-804; `listCommentsByPrefixSync` 868-883; `listIssuesSync` 1008-1019; `sync` 1021-1064; `listIssues` 1190-1192; `findWorkspaceRoot` 250-268 |
| `src/recovery.ts` | `ReconcileReport` 63-78; `listRunHeldInProgress` 105-113 |
| `launchNext` and the response handler (525-542, 930-1040) | `src/adapters/pi-subagents.ts`: `launchNext` 682-696; request handler 889-1040 (run literal 991-1030, params 1005-1029); `started` 1043-1053; response handler 1110-1217 |
| `details.asyncId` near 955-965 | 1132-1147. It warns and keeps the run pending |
| `cancelDetached` near 1077 | 1256-1264; the cancel handler 1220-1254; `foregroundComplete` 1265-1291 |
| the `UPSTREAM_EVENTS` comment | 78-100. `ROLE_MAP` 113-122; `PI_SUBAGENTS_ROLES` 124-130; `BridgedRun` 240-267; `buildSubagentTask` 405-557; `emitCompleted` 721-856; the offer 867-883 |

Patterns to copy, in the core:

- `/Users/gjtorikian/Developer/pi-workgraph/src/verdict.ts` lines 601-619 (`latestVerdictRecord`) — the newest-first read-back under a marker that ends in a space, skipping a comment that does not parse. Use it for `latestOutcome`, and take `at` from the comment's `created_at`.
- `/Users/gjtorikian/Developer/pi-workgraph/src/tools.ts` lines 766-824 — the tool body: `await prepare(ctx)`, `defaultLeaseActor()`, `show`, throw on a failed guard, audit first, `setMetadata`, `textResult`.
- `/Users/gjtorikian/Developer/pi-workgraph/src/coordinator.ts` lines 4452-4468 and 3350-3361 — discovery, `selectExecutor` with `pinFor("finalizer")` and `inFlightCounts()`, the `ExecutorSelectionError` catch, and the check that the selected executor really offers the role (a pin skips every filter).
- Same file, lines 2867-2879 — a continuation started outside the `completing` latch (`startJudgment`). The one-shot launch needs the same.
- `/Users/gjtorikian/Developer/pi-workgraph/src/config.ts` lines 535-562 — the parser that throws on bad input. It returns `instructions` untrimmed, which is what "verbatim" needs.

Patterns to copy, in the bridge and the tests:

- `/Users/gjtorikian/Developer/pi-workgraph/src/adapters/pi-subagents.ts` lines 342-353 (`requestedCriteria`) — reading a tolerated extra request field with its own shape check. Use it for `outcomeReport`.
- Same file, lines 1118-1131 and 1265-1291 — a run that stays owned after its first response and is released by a later upstream event matched by run id. A background run has the same shape, with `asyncId` and `subagent:async-complete`.
- `/Users/gjtorikian/Developer/pi-workgraph/test/pi-subagents-adapter.test.ts` lines 66-79 and 113-133 — `makeBridgeHarness` and `makeRunRequest`. Both are local to that suite; copy them. Lines 791-860 are the `singleForeground` queue assertions.
- `/Users/gjtorikian/Developer/pi-workgraph/test/proof-check.test.ts` lines 370-470 — the `shippedConfig` harness, `drive`, `approve`, `isolatedIn`. `/Users/gjtorikian/Developer/pi-workgraph/test/recovery.test.ts` lines 534-601 — the restart on one directory.
- `/Users/gjtorikian/Developer/pi-workgraph/test/judgment.test.ts` lines 1076-1128 — tools registered on the coordinator's mock (`registerWorkgraphTools`), for calling `workgraph_record_outcome` while a step is pending.

Upstream as read. Source: pi-subagents 0.41.0, a cached copy at `/Users/gjtorikian/.bun/install/cache/pi-subagents@0.41.0@@@1`, read and never executed:

- Receipt (spec check a): `src/runs/background/async-execution.ts:1549` returns `details: { mode: "single", runId, results: [], asyncId, asyncDir, ... }` through `subagent:slash:response`. `started` is emitted first (`src/slash/slash-bridge.ts:130`).
- Completion (check b): `src/runs/background/result-watcher.ts` (about line 280) emits `subagent:async-complete` with the result file plus `runId`. Fields seen: `id`, `runId`, `success`, `state`, and `results[]` with `success`, `status`, `interrupted`, `timedOut`, `stopped`. It is emitted only in the session that launched the run (`ownsSession`).
- Lock (check c): `src/runs/foreground/subagent-executor.ts:5199-5208` skips the `subagentInProgress` latch when the call is async.
- A `worktree` parameter of any value is rejected before `started` (`src/slash/slash-bridge.ts:81-95`). An async launch honors `timeoutMs` (the receipt carries `deadlineAt`).
- The local checkout `/Users/gjtorikian/Developer/pi-subagents` is 0.32.0 at `3fc6b6b`. It has the same receipt shape (`src/runs/background/async-execution.ts:817`) and event name; its lock was not traced. Neither copy has `docs/extension-api.md` or `docs/observability.md`.

### Phase 5 (retained)

Note: these entries cite line numbers from before the phase 5 commit (`0ade818`). Current locations are in the phase 6 table above.

Spec line references, corrected:

| Spec says | Now |
| --- | --- |
| `latestPlan` and `planApprovedOf` | `src/plan.ts` 306-328; `src/lifecycle.ts` 236-239. The claim uses both at `src/coordinator.ts` 5041-5044 and keeps only the rendered text (`run.plan`, 5196) |
| `ensureReceipt` (phase 3), with `baseReceipt` in `src/check.ts` | `src/coordinator.ts` 1277-1316, a closure. `receiptKey` 1233-1235; `runCheckOnce` 1238-1261; `checkResultTree` 1324-1365; `evaluateCheck` 1385-1482; `stillHeld` 1211-1216; `checksInFlight` 1219-1228 |
| `src/check.ts` | `runCheck` 127-338; `CheckSettings` 369-377; `CHECK_SETTINGS_KEYS` 387; `validateCheckSettings` 404-442; `Bar` 546-553; `buildBar` 556-575; `barDifferences` 603-630; `parseBar` 638-706 |
| the blocking branch of `judgeInner` | `judgeInner` is 4153-4914. Check gate and its violation branch 4250-4282; review-off branch 4368-4388; reviewer selection 4390-4426; blocking branch 4851-4871. `reviseAfterBlock` 3346-3426 (the bound, 3374); `runRevision` 3437-3641 |
| `requestDecision` (near line 1961) | `src/coordinator.ts` 3161-3206; `escalateRun` 3209-3266 |
| `workgraph_answer_decision` (`src/tools.ts` near line 611) | 728-781. Approve's pending-decision refusal 534-540; approve clears plan approval 574; override release and its key clearing 697-707; status decision line 881-884; `gateReportLine` 177-190 |
| Planner prompt (near line 163) | `src/adapters/in-session.ts` 141-170, the sentence is still line 163. Bridge planner task: `src/adapters/pi-subagents.ts` 495-507 |
| `src/snapshot.ts` | `git()` 123-136; `treeOf` 152-168; `changedFiles` 226-270; `fileAt` 278-299 |
| `PlanStep.targets` description | `src/types.ts` 397-405. It is a JSDoc comment; the schema has no `description`. Key constants 94-161; `LeaseEvent` ends at 308 |
| `check.setup` and `check.testGlobs` in `src/settings.ts` | `src/settings.ts` only passes the block through raw (144-147; doc 61-62). Validation is `src/check.ts` 404-442; the config reader is `src/config.ts` 378-392 (doc 136-143) |

Patterns to copy, in the core:

- `/Users/gjtorikian/Developer/pi-workgraph/src/coordinator.ts` lines 1385-1482 (`evaluateCheck`) — the gate helper shape: compute the result, `decideGate`, `noteGate` (775-781), `recordGate`, return what the caller should do. Lines 1466-1479 build the code-authored finding (`criterion`, `severity`, `author: "code"`, `note`, `evidence`).
- Same file, lines 4186-4189 and 4250-4282 — one evaluation per result tree (`checkRecordedFor` against `resultKey()`), a violation wrapped in a one-finding verdict and handed to `reviseAfterBlock`, and the key cleared after a revision (4273, 4869) so an unchanged tree is found violating again.
- Same file, lines 3180-3205 — the decision metadata (`workgraph_decision_pending`, `_id`, `_question`, `_requested_at`, `workgraph_workspace_run_id`, `workgraph_halt_unconfirmed`) passed as `escalateRun` fields, then the `decision-needed` audit. The core-authored variant reuses both and skips the cancel and the fencing check on a completion it does not have.
- `/Users/gjtorikian/Developer/pi-workgraph/src/snapshot.ts` lines 233-245 — a git call that must not be trimmed: `execFileSync` with `-z`, `gitEnv()`, `maxBuffer: MAX_FILE_BYTES`. Use it for `addedLines`. Lines 152-168 (`treeOf`) are the `mkdtempSync` plus `finally { rmSync }` shape for `withWorktree`.
- `/Users/gjtorikian/Developer/pi-workgraph/src/lifecycle.ts` lines 248-306 — one reader per metadata key, `""` reads as unset. `/Users/gjtorikian/Developer/pi-workgraph/src/tools.ts` lines 702-707 — the one place keys are unset, by a constant list (`WORKGRAPH_TREE_BINDING_KEYS`, `src/types.ts` 140-148).

Patterns to copy, in the tests:

- `/Users/gjtorikian/Developer/pi-workgraph/test/proof-check.test.ts` lines 370-470 — `makeHarness` on `shippedConfig` with a `config` override, `drive`, `approve` with a check, `isolatedIn`, `write`, and `outside()` (475-483) for marks a check leaves outside the tree.
- `/Users/gjtorikian/Developer/pi-workgraph/test/proof-binding.test.ts` lines 231-245 (`commitAll`) — how to give the base real files: commit them, then report the new HEAD as `baseRevision`. `repo.head` is the empty seed commit.
- `/Users/gjtorikian/Developer/pi-workgraph/test/judgment.test.ts` lines 1076-1128 — the whole answer flow on one mock: `registerWorkgraphTools`, a parked decision, `workgraph_answer_decision`, `workgraph_approve`, a second claim that carries the answer.
- `/Users/gjtorikian/Developer/pi-workgraph/test/plan-gate.test.ts` lines 168-176 — a plan parked by a planner fake, approved through `workgraph_approve_plan`, then implemented by a new claim.
- `/Users/gjtorikian/Developer/pi-workgraph/test/blocker-recheck.test.ts` lines 462-507 and 884-886 — a `revision` script whose `onRequest` edits a file through `request.workspace.path`.

### Phase 4 (retained)

Note: these entries cite line numbers from before the phase 4 commit (`987ce3c`). Current locations are in the phase 5 table above.

Spec line references, corrected:

| Spec says | Now |
| --- | --- |
| `Verdict` and `Finding` in `src/types.ts` near line 255 | `src/types.ts` 306-334; `Finding` 313-328; `Verdict` 330-334; `LeaseEvent` 231-304 |
| `parseVerdict` in `src/verdict.ts` | 78-86; `withoutAuthors` 96-115 |
| `blockingFindings` and `canonicalFindings` | `src/verdict.ts` 118-120 and 146-154; `capFinding` 127-139; `failureFingerprint` 182-199; `verdictSummary` 205-213; `recordVerdict` 224-250 |
| reviewer request and `awaitCompletion` in `judgeInner` (2634-2737) | `judgeInner` is `src/coordinator.ts` 3929-4424; request literal 4144-4172; `requestRun` and the not-accepted branch 4178-4216; `awaitCompletion` and fencing 4218-4226; question and failed completion 4228-4239 |
| after independence passes and the verdict is persisted | independence 4315-4340; `recordVerdict` 4346-4369; `summary` 4370 |
| the blocking branch | review gate 4376-4395; `reviseAfterBlock` call 4396-4412 (function 3290-3370; `runRevision` 3381-3585); pass tail 4415-4422 |
| `fileAt(workspace, tree, path)` | `src/snapshot.ts` 270-289 |
| `buildSubagentTask` reviewer branch | `src/adapters/pi-subagents.ts` 313-419; reviewer branch 337-357; `feedback`, planner only, 359-365 |
| bridge completion builder near 640-680 | `emitCompleted` 583-705; structured output to `verdict` 650-653; provenance literal 691-695 |
| the `context` value, line 846 | line 875, inside `run.params` (853-879); request handler 739-890; `BridgedRun` 240-263 |
| `workgraph_status` beside the last verdict | `src/tools.ts` 782-900; `Last verdict:` 860-861; `Gates:` 866-869 |
| `recordVerdict` already stores `reviewerProvenance` | `src/coordinator.ts` 4356 passes `completion.provenance` whole, and `recordVerdict` spreads `details` into the payload (`src/verdict.ts` 233-238) |

Patterns to copy, in the core:

- `/Users/gjtorikian/Developer/pi-workgraph/src/coordinator.ts` lines 2705-2875 (`obtainCritique`) — the closest analogue for the recheck, closer than the review sequence the spec names. It is one sub-run that degrades instead of escalating: rejected 2800-2805, accept timeout with `publishCancel` 2806-2812, a bounded `awaitCompletion` 2815-2831, fencing 2836-2838, a question or a failed completion 2843-2857, an invalid payload 2858-2874. The review sequence drops or escalates the run on the same events.
- Same file, lines 1329-1426 (`evaluateCheck`) and 967-994 (`evaluateBinding`) — the gate helper shape: compute the result, `decideGate`, `noteGate` (719-725), `recordGate`, return what the caller should do. Lines 1343-1349 are the precedent for recording `not-applicable` with a reason.
- Same file, lines 4241-4273 — the bounded review retry to reuse for unanswered criteria (`reviewRetries`, an audit, escalation past `MAX_REVIEW_RETRIES`, `continue`). Lines 4280-4313 are the discard-on-workspace-change rule the recheck completion must also pass.
- `/Users/gjtorikian/Developer/pi-workgraph/src/verdict.ts` lines 96-115 (`withoutAuthors`) — a pass over a reported verdict before the schema check. Lines 127-139 (`capFinding`) rebuild a finding field by field, so `citation` is dropped until it is added there. Lines 240-249 are the durable write.
- `/Users/gjtorikian/Developer/pi-workgraph/src/proof.ts` line 496 (`latestStamp`) and `/Users/gjtorikian/Developer/pi-workgraph/src/plan.ts` lines 306-328 (`latestPlan`) — the newest-first read-back. `workgraph_status` needs one for the verdict record; none exists.

Patterns to copy, in the bridge and the tests:

- `/Users/gjtorikian/Developer/pi-workgraph/src/adapters/pi-subagents.ts` lines 345-350 — a reviewer sentence added only when the request carries what it names. Lines 351-356 guard a tolerated extra field with `Array.isArray`. Lines 650-664 route structured output by role.
- `/Users/gjtorikian/Developer/pi-workgraph/test/check-waiver.test.ts` lines 663-719 — a `shippedConfig` harness whose `approve` helper sets criteria through `--acceptance`. Use it for `test/criteria-evidence.test.ts`.
- `/Users/gjtorikian/Developer/pi-workgraph/test/gate-modes.test.ts` lines 720-771 — an enforced block with no `revision` role offered: the run parks in `revising`, and `captureErrors()` absorbs the expected log line.
- `/Users/gjtorikian/Developer/pi-workgraph/test/proof-binding.test.ts` lines 209-216 (`isolatedIn`, `write`) and 486-497 — an implementer `onRequest` that writes a file into the result tree. Use it for the ten-line file.
- `/Users/gjtorikian/Developer/pi-workgraph/test/workspace-claims.test.ts` lines 585-670 — the coordinator with the real bridge, `installFakeSubagents`, and an in-session-style fake implementer. Use it for `test/review-context.test.ts`.

### Phase 3 (retained)

Note: these entries cite line numbers from before the phase 3 commit (`accaf34`). Current locations are in the phase 4 table above.

Spec line references, corrected (all in `/Users/gjtorikian/Developer/pi-workgraph/src/coordinator.ts` unless a file is named):

| Spec says | Now |
| --- | --- |
| `src/tools.ts` create near 865 | `src/tools.ts` 922-976; `createIssue` call 940-954; audit 955-970 |
| `src/tools.ts` approve near 501-521 | `src/tools.ts` 470-570; guards 489-502; tier and class 505-512; `approvalFields` 513-518; criteria write 541-548; audit 549-561 |
| `src/tools.ts` split near 381-395 | `src/tools.ts` 394-468; child `createIssue` loop 414-445 |
| `workgraph_status` | `src/tools.ts` 708-815; `Acceptance:` 735-737; plan block 742-762; `Gates:` 780-783 |
| `workgraph_override` wording | `src/tools.ts` 573-583 |
| `judgeInner` 2566-2968 | 3289-3802; loop head 3319-3329; tree-binding gate 3334-3356; review-off branch 3392-3413; reviewer selection 3415-3451; review gate 3683-3706 |
| revise path near 2818 | 3707-3789 |
| before `recordStamp` | `acceptAndClose` 3188-3274; `stampAcceptance` 955-999; `beforeAcceptance` 3366-3386 |
| `finishOneshot` 773-886 | 1341-1479; failure branch 1348-1388; `implementing -> verifying` 1390-1396; gate and stamp 1410-1426; finalization 1427-1437 |
| `onCompleted` | 1481-1734; `bindResult` call 1590-1603; one-shot branch 1666-1667 |
| `runRevision` | 2751-2955 |
| `finalize` | 2963-3168 |
| lease in `tickInner` | 3826-4233; `acquireLease` 4030-4051; run literal 4069-4082; claim transition 4094-4108; request 4144-4168 |
| compat path near 3030-3040 | filter 3865-3876; claim transition 4094-4108 (`expect` is `undefined` for a legacy issue) |
| `startHeartbeat` | 1186-1189; `beat` 4236-4291 |
| recovery | `reconcile` 4481-4825; `makeRun` 4600-4616; `src/recovery.ts` 233-300 and 334-397 |

Patterns to copy, for the gate and its records:

- `/Users/gjtorikian/Developer/pi-workgraph/src/coordinator.ts` lines 919-946 (`evaluateBinding`) — the shape for the check gate: compute the result, `decideGate`, `noteGate` (670-676), `recordGate`, return the escalation reason only when blocked.
- Same file, lines 3317 and 3347-3355 (`bindingRecordedFor`) — one gate record per result tree, not one per review round.
- Same file, lines 856-911 (`recheckWorkspace`) — compares the live workspace with the bound tree, anchors the new tree, writes the result keys and a `workspace-changed` audit. It fits spec step 3 as `recheckWorkspace(run, attempt, "during the check")`.
- `/Users/gjtorikian/Developer/pi-workgraph/src/proof.ts` lines 301-350 (`StampWriteError`, `recordStamp`) and 443-475 (`latestStamp`, with `jsonObject` at 378-387) — the durable write and the newest-first read-back for receipts. Markers (53-59) end in a space so one never matches another.
- `/Users/gjtorikian/Developer/pi-workgraph/src/lifecycle.ts` lines 245-283 (`bindingValue` and its readers) — one reader per metadata key, `""` reads as unset.

Patterns to copy, for the runner, the tools and config:

- `/Users/gjtorikian/Developer/pi-workgraph/node_modules/@earendil-works/pi-coding-agent/dist/utils/child-process.js` lines 23-103 (`waitForChildProcess`) — resolves on `exit` plus a 100 ms grace for stdio, so a descendant holding the pipes cannot hang the wait. It discards the signal; `dist/core/exec.js:63` then reports `code ?? 0`. Copy the wait, keep the signal.
- `/Users/gjtorikian/Developer/pi-workgraph/src/snapshot.ts` lines 90-94 (`gitEnv`) and 283-291 (`refComponent`) — the env scrub and the one-path-component sanitizer.
- `/Users/gjtorikian/Developer/pi-workgraph/src/tools.ts` — how `acceptanceCriteria` travels: create passes it into `createIssue` (947); approve writes it after the guarded transition (541-548) and audits it (557); split passes it per child (423).
- `/Users/gjtorikian/Developer/pi-workgraph/src/settings.ts` lines 134-138 and 255-258 with `/Users/gjtorikian/Developer/pi-workgraph/src/config.ts` lines 330-356 (`policyValue`) — settings carries a block through raw, config validates it and names the source.
- `/Users/gjtorikian/Developer/pi-workgraph/src/tools.ts` lines 575-583 — the wording to reuse for the waiver: "only on explicit human instruction, with the human's reason".

Patterns to copy, for tests:

- `/Users/gjtorikian/Developer/pi-workgraph/test/proof-binding.test.ts` lines 102-216 — `makeHarness` on `shippedConfig`, `drive`, `approve`, `payloads`, `audits`, `isolatedIn`, `write`. Lines 458-555 are a full default-config pass case to extend with a receipt.
- `/Users/gjtorikian/Developer/pi-workgraph/test/gate-modes.test.ts` lines 420-437 and 249-255 — settings files in tests: `noteSessionCwd(dir)`, write `<dir>/.pi/settings.json`, reset with `noteSessionCwd(undefined)` in `afterEach`.
- `/Users/gjtorikian/Developer/pi-workgraph/test/helpers/fake-executor.ts` lines 66-75 (`workspace`, `onRequest`) and 398-411 (`complete()` after `accept-stall`) — how a fake edits files, and how a test acts between the claim and the completion.
- `/Users/gjtorikian/Developer/pi-workgraph/test/gate-modes.test.ts` lines 1289-1296 — a `getConfig` closure whose answer changes between settles.
- `/Users/gjtorikian/Developer/pi-workgraph/test/workspace-claims.test.ts` lines 307-362 — the restart pattern on a git-backed scratch.

### Phase 2 (retained)

Note: these entries cite line numbers from before the phase 2 commit (`865ae83`). Current locations are in the phase 3 table above.

Spec line references, corrected (all in `/Users/gjtorikian/Developer/pi-workgraph/src/coordinator.ts` unless a file is named):

| Spec says | Now |
| --- | --- |
| `dispatchImplementation` near 1347 | 1392-1515; the request literal is 1447-1474 |
| `onCompleted` implementer path near 992-1096 | 934-1159; `run-completed` audit 1040-1056; one-shot branch 1092-1093; judging transition 1095-1141 |
| end of `runRevision` | 2182-2378; `run-completed` audit 2318-2336; `revising -> judging` 2351-2367 |
| gate tail of `judgeInner` near 2899-2968 | moved to `acceptAndClose`, 2610-2683; called from 2749 (review off) and 3089 (gate passed) |
| `tickInner` near 2993 | 3116-3501; selection 3228-3281; claim 3301-3322; run object 3340-3353; request 3407-3436 |
| `finishOneshot` 773-886 | 818-932 |
| reconcile and `makeRun` | 3749-4074; `makeRun` 3868-3884; judging 3984-4018; revising and verifying 4019-4056 |
| `test/pi-subagents-adapter.test.ts` near 104, 276, 327, 351 | default request 81-99 (no `repoPath`, line 96); implementer `worktree: true` at 319 and 343; planner 268 and reviewer 476 assert `worktree: false` and stay valid |

Patterns to copy:

- `/Users/gjtorikian/Developer/pi-workgraph/src/adapters/workspace.ts` lines 19-27 — the `git()` helper: `execFileSync("git", args, { cwd, encoding: "utf8", timeout: 20_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }, stdio: ["ignore", "pipe", "pipe"] }).trim()`. Lines 40-41 resolve a possibly relative `rev-parse` path (`isAbsolute(raw) ? raw : resolve(root, raw)`); use the same for `--git-path index`. Lines 42-45 hash a workflow run id to a 20-hex key; use it for `<runKey>`. Lines 78-80 write through a `${file}.${process.pid}.tmp` and rename.
- `/Users/gjtorikian/Developer/pi-workgraph/src/verdict.ts` lines 186-212 (`recordVerdict`) and 60-71 (`VerdictWriteError`) — the durable-write shape for `recordStamp`: build the text, `await addComment`, on failure `console.error("[pi-workgraph] ... WRITE FAILED (...)")` and throw a named error that sets `this.name`. The caller pattern is `src/coordinator.ts:2960-2982` (catch the named error, `escalateRun`, return).
- `/Users/gjtorikian/Developer/pi-workgraph/src/plan.ts` lines 306-328 (`latestPlan`) — the read-back shape for `latestStamp`: walk comments newest first, `startsWith(marker)`, `JSON.parse` in try/catch.
- `/Users/gjtorikian/Developer/pi-workgraph/src/proof.ts` — `PROOF_PREFIX` (39), `GATE_MARKER = "workgraph-proof gate "` (42), `GateRecord.tree` already exists (75-76, "unset until tree binding exists"), `recordGate` (113-143), `decideGate` (85-97; `tree-binding` is in `PROOF_GATES`, so `unknown` blocks under enforce). The review gate call to copy is `src/coordinator.ts:2989-3006`.
- `/Users/gjtorikian/Developer/pi-workgraph/src/lifecycle.ts` lines 152-235 — metadata readers: one function per key, normalize `""` to `undefined`. Write readers for the seven new keys the same way. Key constants live in `/Users/gjtorikian/Developer/pi-workgraph/src/types.ts` lines 94-116.
- `/Users/gjtorikian/Developer/pi-workgraph/src/coordinator.ts` lines 219-224 (`planCritiqueWaitMs`) — the only precedent for a test seam: an optional `CoordinatorDeps` field documented as `TEST SEAM`.
- `/Users/gjtorikian/Developer/pi-workgraph/test/workspace.test.ts` lines 16-57 — real git in a temp dir: `git init -q`, then `git -c user.name=Test -c user.email=test@example.com commit --allow-empty -qm ...`, `rmSync` in `finally`. `makeScratchRepo()` should wrap `makeScratchGraph` (`test/helpers/scratch.ts:252-297`) and also return the HEAD SHA, because isolated fakes need a `baseRevision` to report.
- `/Users/gjtorikian/Developer/pi-workgraph/test/recovery.test.ts` lines 534-601 — the restart pattern: drive a first harness to `judging`, `fakeA.uninstall()`, `resetLeasesForTest()`, build a second harness on the same directory, call `second.coordinator.reconcile(ctx)`. Both coordinators are torn down only in `finally`.

### Phase 1 (retained)

- `/Users/gjtorikian/Developer/pi-workgraph/src/policy.ts` — pure functions, no imports. `DEFAULT_POLICY` (lines 52-71) is a `Record<RiskTier, GatePolicy>` literal; `resolvePolicy` (83-98) falls back to `DEFAULT_RISK_TIER` (medium) for an unknown tier, returns the shared `base` object when there is no override (line 90), and merges knob by knob with `??`. The new `gates` merge must follow the same per-key shape. `checkIndependence` (135-170) reads only `policy.requireAuthorIndependence`, so it is unaffected.
- `/Users/gjtorikian/Developer/pi-workgraph/src/config.ts` lines 459-486 (`finalizationValue`) — the throw-on-bad-input pattern: bare `JSON.parse` (throws on bad JSON), then `throw new Error("workgraph-finalization ...")` naming the flag. Its test precedent is `/Users/gjtorikian/Developer/pi-workgraph/test/finalization-config.test.ts:53-65`. `policyValue` (295-320) today returns `undefined` silently at lines 309 and 318 and casts unvalidated at 313.
- `/Users/gjtorikian/Developer/pi-workgraph/src/config.ts` line 327 (`subagentsValue`) and line 593 (`planApprovalValue`) — the settings-fallback pattern: `stringValue(pi, flag, env) ?? settingsX()`. Use it for the `workgraph.policy` key.
- `/Users/gjtorikian/Developer/pi-workgraph/src/settings.ts` lines 115-120 — `subagentsExecutor` is carried through as a raw string (`JSON.stringify` of an object) for `config.ts` to parse. This is the pattern for `policy`: settings stays non-throwing, `config.ts` validates.
- `/Users/gjtorikian/Developer/pi-workgraph/src/audit.ts` lines 39-63 — one comment per event, `${PREFIX} ${kind} ${JSON.stringify(payload)}`, `addComment` wrapped in try/catch that logs `[pi-workgraph] AUDIT WRITE FAILED (...)` and resolves. `recordGate` copies this exactly (text: `workgraph-proof gate {json}`).
- `/Users/gjtorikian/Developer/pi-workgraph/src/verdict.ts` lines 167-192 — `recordVerdict` builds a capped payload, then catch-and-log at 185-191. `VerdictError` (45-53) is the error-class shape to copy for `VerdictWriteError` and `PolicyConfigError` (sets `this.name`). `truncate` (74-77) and `MAX_EVIDENCE_CHARS = 400` (36) match the spec's 400-char `reason` cap.
- `/Users/gjtorikian/Developer/pi-workgraph/src/plan.ts` lines 306-328 (`latestPlan`) — read-back pattern for prefixed comments: `startsWith(marker)`, `JSON.parse` inside try/catch, skip unparseable entries. `listGateRecords` should follow it.
- `/Users/gjtorikian/Developer/pi-workgraph/src/coordinator.ts` lines 2590-2968 (`judgeInner` loop) — order per iteration: `getConfig` (2592), `show` (2593), `resolvePolicy` (2594), reviewer selection (2596-2632), `attempt` (2636), review request (2637-2716), verdict parse (2740-2771), independence (2774-2798), `recordVerdict` (2801-2813), `summary` (2814), gate branch (2817-2897), pass tail (2899-2967).
- `/Users/gjtorikian/Developer/pi-workgraph/src/tools.ts` lines 662-758 (`workgraph_status`) and 958-1024 (`workgraph_tiers`) — every tool calls `await prepare(ctx)` first, builds a `lines` array, returns `textResult(lines.join("\n"), details)`, declares `executionMode: "sequential"`, `promptSnippet`, and `promptGuidelines`. Errors are thrown, never returned as content (header, lines 1-15).
- `/Users/gjtorikian/Developer/pi-workgraph/test/judgment.test.ts` lines 106-181 and 472-511 — the harness to copy: `makeHarness(overrides)`, `approve(graph, id, { riskTier })`, `installFakeExecutor(mock.events, { roles, roleScripts })`, `settle(mock, ectx.ctx)` then `mock.flushEvents()`, assertions through `graph.showIssue`, `metadataOf`, `auditCount`, `verdictCount`, and `fake.requests`; cleanup in `finally` with `fake.uninstall()`, `coordinator.teardown(ectx.ctx)`, `graph.cleanup()`.

Note: the phase 1 entries cite line numbers from before the phase 1 commit. `judgeInner` is now `src/coordinator.ts:2698-3092`, and the pass tail is `acceptAndClose` (2610-2683).

## Dependencies

### Phase 6

Do now: files the spec's table omits.

1. `/Users/gjtorikian/Developer/pi-workgraph/src/executor-registry.ts` lines 83-99 and 150-159 — only if `supportsBackground` becomes a selection requirement (an optional field on `ExecutorRequirements`). Filtering the offers before the call leaves the file alone. Either way the pin branch (140-148) skips every filter.
2. `/Users/gjtorikian/Developer/pi-workgraph/src/lifecycle.ts` lines 294-345 — readers for the four outcome keys, one per key, `""` as unset.
3. `/Users/gjtorikian/Developer/pi-workgraph/test/finalization-config.test.ts` lines 21-65 — the home for `workgraph-outcome` parse cases (a round trip, the four invalid inputs), unless they go in `test/outcome.test.ts`.
4. `/Users/gjtorikian/Developer/pi-workgraph/test/pi-subagents-plan-critic.test.ts` lines 173-181 — pins `finalizer` as the last offered role. With finalization and outcome both set it must appear once.
5. `/Users/gjtorikian/Developer/pi-workgraph/test/pi-subagents-adapter.test.ts` — no edit expected. It is the regression for the bridge: the offer (182-192), the serial queue (791-860), receipts (1400-1451), detached children (from 1466).

Listed files, changes the spec does not state:

- `src/adapters/pi-subagents.ts` — beyond the launch path: the offered roles (872-874), the `finalization is disabled` rejection (917-920), the `timeoutMs` parameter (1019-1024), capacity (881 and 933-936), queued acceptance (1034-1037), `BridgedRun` (240-267) for a background mark and the async id, a task builder of its own (`buildSubagentTask` 405-557 adds a header and three sentences), `teardown` (1296-1300).
- `src/coordinator.ts` — `CoordinatorState` (699-733) gains `outcomes`; `teardown` (6144) clears it; the one-shot launch starts from `onCompleted`'s tail (2867-2879); the header invariants and the `inFlightCounts` doc (2305-2311) gain the outcome step.
- `src/tools.ts` — the override release's key list (723-728) if the outcome keys are cleared there; the `workgraph_status` description (843-846) and details object (966-980).
- `src/config.ts` — the key goes in `resolveConfigWithoutPolicy` (618), not `resolveConfig`: the bridge reads config through it (`src/index.ts:102-104`). The module doc (7-12) lists the parsers that throw.
- `README.md` — "Fifteen typed tools" (417) and "all fifteen except" (533); the tool table (421-437); the flag table (467); the fencing rule (1204-1209); audit events (1273-1326); the metadata table (1346-1385); the bridge section (1549-1660, with "queues their foreground calls" at 1617-1618 and the version line at 1656); finalization (1714-1765).

Consumers of changed code, part 1 (core):

- `src/protocol.ts:123-142` (`ExecutorOffer`) — consumed by → `discoverExecutors` and `selectExecutor` (`src/executor-registry.ts:53-166`), the offer literals in both adapters (`src/adapters/pi-subagents.ts:867-883`, `src/adapters/in-session.ts`), `test/helpers/fake-executor.ts:271-285`, `reconcile` (`src/coordinator.ts:6365`). An optional field is additive; `test/pi-subagents-adapter.test.ts:182-192` uses `toMatchObject`.
- `src/protocol.ts:153-223` (`RunRequest`) — consumed by → both adapters, the fake executor, `test/protocol.test.ts`, the 39 `makeRunRequest` call sites. Optional, but validated once declared: a `background` that is not a boolean fails `parseMessage` and the adapter drops the request without a word (`src/adapters/pi-subagents.ts:891-896`).
- `src/config.ts:89-90` (`WorkgraphConfig`) and `608-690` — consumed by → every suite through `shippedConfig` or `preProofConfig` (an optional key is additive), `DEFAULT_CONFIG`, the adapters, `test/finalization-config.test.ts`. A parser that throws reaches every `resolveConfigWithoutPolicy` caller, as `finalizationValue` already does.
- `src/tools.ts` (tool registry) — consumed by → `src/tools.test.ts:35-51` (`TOOL_NAMES`), `91-92` (exact set, title says "fifteen"), `94-101` (every tool sequential, with a prompt snippet and guidelines).
- `src/store.ts:80-97` (`StoreOp`) and `1021-1064` (`sync`) — a closed union and a typed surface; a new op name needs both. Op-log assertions filter by op. `test/reclaim.test.ts:268-272` lists read ops for the sweep controller only.

Consumers of changed code, part 2 (coordinator, bridge, helpers):

- `src/coordinator.ts:2627` (`onCompleted`) — consumed by → every coordinator suite. The new route must match only an outcome launch it registered, or it swallows a supervised run's completion.
- `src/coordinator.ts:4669` (`acceptAndClose`, called at 5070 and 5596) and `2421` (`finishOneshot`, called at 2813) — every close-path suite. The launch is conditional on `config.outcome`, which no existing suite sets.
- `src/coordinator.ts:6312` (`reconcile`) — 20 call sites in tests. `test/recovery.test.ts:666-671` compares the whole `ReconcileReport` with `toEqual`: do not add a field to it. A store read per tick adds an op; no test counts a coordinator tick's ops.
- `src/adapters/pi-subagents.ts:682` (`launchNext`), `1110` (response handler), `867` (offer) — pinned by → `test/pi-subagents-adapter.test.ts`, `test/pi-subagents-plan-critic.test.ts`, `test/workspace-claims.test.ts:585-670`, `test/judgment.test.ts:857-907`, `test/review-context.test.ts`. A foreground run that receives an async receipt must stay pending (`test/pi-subagents-adapter.test.ts:1428-1451`).
- `test/helpers/fake-executor.ts` (23 importing files) and `test/helpers/fake-subagents.ts` (5 suites) — both changes are additive if the defaults keep today's behavior. In the fake upstream, a request with no `async` parameter already takes the async branch (170), which is what the interrupt request in the detached test gets.

### Phase 5 (retained)

Do now, part 1: source files the spec's table omits.

1. `/Users/gjtorikian/Developer/pi-workgraph/src/proof.ts` — the base receipt needs a record of its own (Risks, open decision 3): `recordReceipt` and `parseReceipt` (559-639) copy named fields only, and `receiptFor` (669-688) is scoped to one run on purpose. `GateSummary` and `summarizeGates` (241-287) have no `unknown` count, and the spec says `workgraph_gates` shows unknowns per guard.
2. `/Users/gjtorikian/Developer/pi-workgraph/src/lifecycle.ts` — readers for `workgraph_guard_rounds` and `workgraph_guard_allowed`, beside `checkOf` (289-306).
3. `/Users/gjtorikian/Developer/pi-workgraph/src/config.ts` lines 136-143 — the `check` doc says `setup` "is accepted for a later release". No code change unless `testGlobs` gets a type there; `CheckSettings` is imported from `src/check.ts`.
4. `/Users/gjtorikian/Developer/pi-workgraph/src/policy.ts` lines 11-19 — "Four have an evaluation today ... The other three are declared". Comment only.

Do now, part 2: suites that flip under the base-receipt rule (12 cases; see Risks, "Fix first").

5. `/Users/gjtorikian/Developer/pi-workgraph/test/proof-check.test.ts` — nine cases: the six at 520-597 (`echo boom; exit 1`, `sleep 30`, `kill -9 $$`, each reviewed and planned), 679 (`test -f fixed.txt`), 763 (`echo ran >> ...; exit 1`), 1072 (`exit 1`, review off).
6. `/Users/gjtorikian/Developer/pi-workgraph/test/check-waiver.test.ts` — two cases: 905 and 1036 (`exit 1`, both expect `revising`).
7. `/Users/gjtorikian/Developer/pi-workgraph/test/blocker-recheck.test.ts` — one case: 880 (`check: "test -f fixed.txt"`), which is contract criterion 41's "a finding written by code ... starts its revision".

Do now, part 3: exact assertions that gain three guard entries, and two pins.

8. `/Users/gjtorikian/Developer/pi-workgraph/test/proof-binding.test.ts` — stamp gates 564-569 and 715-720 (no tree there, so three `unknown`), record lists 578-583 and 861-864, and 1105 (review off) if the guards run before the review-off branch.
9. `/Users/gjtorikian/Developer/pi-workgraph/test/proof-check.test.ts` 1058-1062 and 1265-1269; `/Users/gjtorikian/Developer/pi-workgraph/test/check-waiver.test.ts` 777-782; `/Users/gjtorikian/Developer/pi-workgraph/test/criteria-evidence.test.ts` 668-673; `/Users/gjtorikian/Developer/pi-workgraph/test/verdict-durability.test.ts` 248-251 (guard records are written before the review).
10. `/Users/gjtorikian/Developer/pi-workgraph/test/gate-modes.test.ts` lines 1117-1119 — `weakened-tests: no records`, `unproven-tests: no records`, `scope: no records` become `0 blocked, 0 would block`.
11. `/Users/gjtorikian/Developer/pi-workgraph/test/pi-subagents-plan-critic.test.ts` lines 415-416 — `ROLE_SENTENCE.planner` pins the bridge planner task byte for byte (422-445). The new sentence changes it on purpose.
12. `/Users/gjtorikian/Developer/pi-workgraph/test/check-waiver.test.ts` line 598 — pins `(expected command, timeoutMs, setup)`. Adding `testGlobs` to `CHECK_SETTINGS_KEYS` changes the message.

Listed files, changes the spec does not state:

- `src/check.ts` — `testGlobs` goes in `CheckSettings`, `CHECK_SETTINGS_KEYS` (387) and the `switch` in `validateCheckSettings` (412-439), which rejects any key it does not know. The `setup` doc (374-376) says "nothing runs it yet". If the two settings are frozen, `Bar`, `buildBar`, `parseBar` and `barDifferences` change too.
- `src/settings.ts` — a doc edit only (19, 61-62). The block is already passed through raw.
- `src/tools.ts` — beyond the answer tool: the override release (702-707) is where spec step 6 lands; `gateReportLine` (177-190) for the unknown count; the answer tool's description and guideline (731-738); the `workgraph_gates` description (919-922).
- `src/coordinator.ts` — `reviseAfterBlock` (3346) needs the guard-round count and extra transition fields; the claim (5041-5044, 5187-5202) and `makeRun` (5783-5802) are where plan targets would be captured; the header invariants (48-84) gain the guards.
- `src/types.ts` — a `LeaseEvent` kind if the allowance is audited on its own; a marker key for guard questions (Risks, open decision 5); the comment at 391-394 and 400 says targets are never enforced.
- `src/plan.ts` lines 32-35 — the module comment says the core "does not enforce `targets`".

Consumers of changed code, part 1 (core):

- `src/coordinator.ts:3346` (`reviseAfterBlock`) — called at 4261 (check) and 4858 (review and criteria). Both must use the guard-adjusted bound, or a reviewer round after a guard round is charged for it.
- `src/coordinator.ts:3161` (`requestDecision`) — called at 2224, 3600, 3967 and 4523. A separate core-authored function leaves them alone; each should still clear any guard-question marker.
- `src/check.ts:369` (`CheckSettings`) and `404` (`validateCheckSettings`) — consumed by → `src/config.ts:378-392`, `src/check.ts:449-483` (`CheckConfig`, `resolveCheck`), `test/check-waiver.test.ts:584-613`.
- `src/check.ts:546-706` (`Bar`, `buildBar`, `barDifferences`, `parseBar`) — consumed by → `src/coordinator.ts:1187-1199` (`noteBarDrift`), 5184, 5749; `src/recovery.ts:444`; `test/proof-check.test.ts:1504-1551`; `test/check-waiver.test.ts:931-936` (`toMatchObject`, so an added optional field is safe).
- `src/proof.ts:645` (`listReceipts`) — consumed by → `runCheckOnce` (`src/coordinator.ts:1246`, which names the next log from the count) and about thirty length or equality assertions in `test/proof-check.test.ts`, `test/proof-binding.test.ts` and `test/check-waiver.test.ts`. A base receipt under the same marker changes every one of them.

Consumers of changed code, part 2 (schemas, tools, adapters):

- `src/types.ts:397-421` (`PlanStep`, `Plan`) — consumed by → `outputSchema: Plan` (`src/coordinator.ts:5296`), the in-session submit tool (`src/adapters/in-session.ts:243`), `parsePlan` (`src/plan.ts:92-104`), `latestPlan` (322). A schema `description` on `targets` is additive.
- `src/proof.ts:241-287` (`GateSummary`, `summarizeGates`) — consumed by → `src/tools.ts:932-933`. Report lines are pinned at `test/gate-modes.test.ts:1038,1110-1119,1124-1126`, `test/check-waiver.test.ts:800-805` and `README.md:543-546`.
- `src/tools.ts:728` (`workgraph_answer_decision`) — consumed by → `test/judgment.test.ts:1099-1105` (asserts the pending flag, the answer and one `decision-answered` audit; an extra key is additive) and `src/tools.test.ts:49` (the tool name list).
- `src/tools.ts:697-707` (override release) — pinned by → `src/tools.test.ts:504-558`, which checks the seven tree keys are gone and `workgraph_risk_tier` stays. Clearing two more keys is additive.
- `src/adapters/pi-subagents.ts:495-507` and `src/adapters/in-session.ts:141-170` (planner prompts) — the bridge text is pinned (item 11). The in-session prompt is only checked with `toContain("[workgraph planning]")` (`test/plan-gate.test.ts:306`). `test/pi-subagents-adapter.test.ts:307` needs `Do not modify product code` to stay.

### Phase 4 (retained)

Do now, part 1: files the spec's table omits, where `npm test` fails or a spec step has no home.

1. `/Users/gjtorikian/Developer/pi-workgraph/src/tools.ts` lines 860-861 — the spec's step "print it in `workgraph_status` beside the last verdict" lands here. The tool reads only the `workgraph_last_verdict` summary today, so it also needs a reader for the newest `workgraph-verdict verdict ` comment.
2. `/Users/gjtorikian/Developer/pi-workgraph/test/gate-modes.test.ts` — seven cases rest on a blocker with no citation: 733, 773, 898, 931, 959, 1041, 1086 (`blockingVerdict` 99-103, `blockingReview` 722-731, inline scripts 970-973, 1050-1053, 1095-1098). Reviewer-request counts at 790 and 918-919 gain the recheck. The report line `criteria-evidence: no records` (1067) changes once the gate records.
3. `/Users/gjtorikian/Developer/pi-workgraph/test/proof-binding.test.ts` — the two fingerprint cases (1443, 1453; helper from 1395; `BLOCKING_VERDICT` 87-91) expect one and two revisions and would get none. Exact assertions that gain a `criteria-evidence` entry: the whole stamp (540-553), the record list (559-563), `stamp.gates` (695-699), the gate list (840-842).
4. `/Users/gjtorikian/Developer/pi-workgraph/test/check-waiver.test.ts` — two cases put criteria on the frozen bar and close on `{ findings: [] }`: 969-1020 (`"the strict criteria"`) and 1128-1165 (criteria rewritten while down, bar frozen again at re-adoption). Both verdicts must answer C1 with evidence. `stamp.gates` at 769-773 gains an entry.
5. `/Users/gjtorikian/Developer/pi-workgraph/test/proof-check.test.ts` — `stamp.gates` at 663, 1053 and 1256 (reviewed closes) gains an entry. Line 882-885 has no review and stays.

Do now, part 2: files that change under one reading of an open decision.

6. `/Users/gjtorikian/Developer/pi-workgraph/test/judgment.test.ts` lines 1040-1044 — the exact role sequence `implementer, reviewer, revision` gains a second `reviewer` if the recheck runs when there is no tree (open decision 2).
7. `/Users/gjtorikian/Developer/pi-workgraph/test/pi-subagents-plan-critic.test.ts` lines 414-449 — pins the reviewer task text byte for byte. It changes only if a reviewer sentence is added for every request (see "Handle during this phase").

Listed files, changes the spec does not state:

- `src/types.ts` lines 231-304 — `LeaseEvent` needs a `recheck-failed` kind (the spec's Error Handling table records one, and `recordLeaseEvent` takes the union). The table's `provenance.context` entry has no home in this file: provenance is typed only in `src/protocol.ts` 299-304.
- `src/verdict.ts` lines 224-250 (`recordVerdict`) — the payload is `details`, `summary` and `findings`. `verdict.criteria` is not written, so the answers and their evidence would be on no record (open decision 5).
- `src/verdict.ts` lines 205-213 (`verdictSummary`) — takes only the verdict. `criteria=<met>/<total>` needs the criterion count as a second argument.
- `src/adapters/pi-subagents.ts` lines 240-263 (`BridgedRun`) — nothing marks a run as a recheck, and `emitCompleted` (650-653) sends a reviewer's structured output as `verdict`. Lines 359-365 render `feedback` for the planner only, with plan wording.
- `src/coordinator.ts` line 4144 — the request literal's type is `RunRequestT & { artifacts: string[] }`; it needs `criteria`. The feedback for a retry needs a variable that outlives the loop's `continue`.

Consumers of changed code, part 1 (verdict and types):

- `src/types.ts:313-328` (`Finding`) — consumed by → `src/verdict.ts:127-139,186-193`, `src/coordinator.ts:1415-1421` (the check's own finding) and `3435` (`priorFindings`), `src/adapters/pi-subagents.ts:386-391` (prints each prior finding as one JSON line), `test/proof-check.test.ts:714-722` (exact `toEqual` on a code-authored finding).
- `src/types.ts:330-334` (`Verdict`) — consumed by → `parseVerdict` (`src/coordinator.ts:4244`; `test/judgment.test.ts:440-462`; `test/proof-check.test.ts:1447-1454`) and `outputSchema: Verdict` (`src/coordinator.ts:4167`), which the bridge hands upstream as the JSON schema (`src/adapters/pi-subagents.ts:876-878`).
- `src/verdict.ts:205` (`verdictSummary`) — consumed by → `src/coordinator.ts:4031,4370`, `src/verdict.ts:235`. Exact strings pinned at `test/judgment.test.ts:458,462`, `test/proof-binding.test.ts:548`, `test/proof-check.test.ts:558`, `test/gate-modes.test.ts:764,1110,1118`, and `README.md:772`.
- `src/verdict.ts:146` (`canonicalFindings`) — consumed by → `recordVerdict` (231), `failureFingerprint` (186), `priorFindings` (`src/coordinator.ts:3435`), the unit block at `test/judgment.test.ts:407-427`.
- `src/verdict.ts:224` (`recordVerdict`) — consumed by → `src/coordinator.ts:4347` and `test/verdict-durability.test.ts:178,201` (four positional arguments, so a new optional parameter is additive).

Consumers of changed code, part 2 (protocol, bridge, helpers):

- `src/protocol.ts:299-304` (`RunCompleted.provenance`) — consumed by → both adapters (`src/adapters/pi-subagents.ts:691-695`, `src/adapters/in-session.ts:456-460`), `RunStatus.completion` (378), `ReportedProvenance` (`src/policy.ts:324-329`, structurally compatible), and `parseProvenance` (`src/recovery.ts:455-484`), which rebuilds AUTHOR provenance field by field and drops `context`. Reviewer provenance never passes through it. The object is written whole into `workgraph_author_provenance`, `workgraph_planner_provenance` and the `run-completed` audits. No test compares bridge provenance exactly (`toMatchObject` or one property: `test/pi-subagents-adapter.test.ts:408-419,451-452,544,1390-1393`, `test/pi-subagents-plan-critic.test.ts:468-475`, `test/planner.test.ts:334`).
- `src/adapters/pi-subagents.ts:313` (`buildSubagentTask`) — pinned by → `test/pi-subagents-plan-critic.test.ts:423-449` (reviewer, byte for byte; the request has `acceptanceCriteria` but no `criteria` field and no trees), `test/pi-subagents-adapter.test.ts:1332-1379` (the tree sentence is one whole line; an unbound request must not contain `Do not modify any file.`), `test/pi-subagents-adapter.test.ts:536-537`, `test/workspace-claims.test.ts:649-651`.
- `src/adapters/pi-subagents.ts:583` (`emitCompleted`) — pinned by → `test/pi-subagents-adapter.test.ts:539-544` (a reviewer's structured output is `verdict`) and `test/pi-subagents-plan-critic.test.ts:476-478`.
- `test/helpers/fake-executor.ts` — a `recheck` field on `RoleScript` (45-76), `CompleteOverrides` (133-143) and `buildCompletion` (192-233) is additive. The per-role cursor (181-190) is not neutral: a recheck request has role `reviewer`, so it consumes the next entry of a reviewer array.
- `judgeInner` — consumed by → every judgment suite. Reviewer blockers are scripted in `test/judgment.test.ts` (560, 601, 651-652, 1028), `test/recovery.test.ts` (1089-1100), `test/gate-modes.test.ts`, `test/proof-binding.test.ts` and `test/verdict-durability.test.ts` (213-214, which escalate at the verdict write and are unaffected).

### Phase 3 (retained)

Do now, part 1: suites on shipped defaults. Their `approve()` helpers write metadata directly, so medium and high issues carry no check. Once the gate evaluates, each gets `unknown`, which escalates under enforce before any review.

1. `/Users/gjtorikian/Developer/pi-workgraph/test/proof-binding.test.ts` — helper 144-163. Cases at 458, 609, 689, 752, 808, 887, 932, 996, 1049, 1113, 1148 and the fingerprint block from 1299. Exact assertions that gain a `check` entry: the whole stamp (503-514), gate record lists (519-522, 785, 1234, 1267), `stamp.gates` (650, 1028, 1228). Contract criterion 36 puts the receipt's tree SHA in this suite, so use a real passing check here, not a waiver.
2. `/Users/gjtorikian/Developer/pi-workgraph/test/gate-modes.test.ts` — helper 157-172. Cases at 729, 769, 806, 840, 862, 894, 927, 955, 998, 1037, 1081, 1159, 1229. The report lines at 1057-1066 (`check: no records`) change.
3. `/Users/gjtorikian/Developer/pi-workgraph/test/verdict-durability.test.ts` — helper 99-114; all seven integration rows (205-289).
4. `/Users/gjtorikian/Developer/pi-workgraph/test/workspace-claims.test.ts` — helper 103-122; approvals at 193-194, 319, 458, 592; stamps read at 388, 440, 567, 652.

Recommended fixture: have each helper also stamp `workgraph_check=true` (the shell builtin, stored as a string) or a `workgraph_check_waiver`. Do not set `gates.check` to `off` there: that is the alternative the decision log rejects.

Do now, part 2: suites that approve through the tools. Tools resolve config from flags (`src/tools.ts:203-209`), never from a harness's injected config, so the refusal applies at the default policy.

5. `/Users/gjtorikian/Developer/pi-workgraph/src/tools.test.ts` — 343-347 and 379-383 (high), 590 and 665 (default medium).
6. `/Users/gjtorikian/Developer/pi-workgraph/test/migration.test.ts` — 163, 296-301, 324 (default medium). `withoutWorkgraphKeys` (94-100) already filters the new keys.
7. `/Users/gjtorikian/Developer/pi-workgraph/test/plan-gate.test.ts` — 465-477 (`workgraph_create` with `approve: true`, high).
8. `/Users/gjtorikian/Developer/pi-workgraph/test/judgment.test.ts` — 1090 (re-approval of an escalated medium issue).

Do now, part 3: source files the table omits.

9. `/Users/gjtorikian/Developer/pi-workgraph/src/verdict.ts` — `capFinding` (97-108) and `failureFingerprint` (155-160) rebuild a finding field by field and drop `author`. `parseVerdict` (78-85) must stop a reviewer from sending `author: "code"` (edge case 28).
10. `/Users/gjtorikian/Developer/pi-workgraph/src/store.ts` — an exported helper for the proof log path (spec step 2 asks for it; the table does not list the file). No resolver for the store directory exists; `dirname(databasePathFor(findWorkspaceRoot(cwd)))` (232-238, 247-267) is the composition. The helper must also make `proof/` ignore itself (Risks, first item).
11. `/Users/gjtorikian/Developer/pi-workgraph/src/lifecycle.ts` — readers for `workgraph_check`, `workgraph_check_waiver`, `workgraph_bar_digest`.

Listed files, changes the spec does not state:

- `/Users/gjtorikian/Developer/pi-workgraph/src/proof.ts` lines 225-259 (`GateSummary`, `summarizeGates`) and `/Users/gjtorikian/Developer/pi-workgraph/src/tools.ts` lines 167-174 (`gateReportLine`) — contract criterion 39 wants waived work to appear in the gate report, and the report has only blocked and would-block columns today.
- `/Users/gjtorikian/Developer/pi-workgraph/src/tools.ts` line 909 — the `workgraph_init` guideline tells the model to create approved work with no check, which is now refused at the default tier.
- `/Users/gjtorikian/Developer/pi-workgraph/src/coordinator.ts` lines 1007-1039 (`amendAfterFinalization`) — returns nothing today; step 8 needs the finalized tree from it.
- Optional unit cases belong in `/Users/gjtorikian/Developer/pi-workgraph/src/settings.test.ts` and `/Users/gjtorikian/Developer/pi-workgraph/src/config.test.ts`, where the other settings keys are tested.

Consumers of changed code, part 1 (types and records):

- `/Users/gjtorikian/Developer/pi-workgraph/src/types.ts:292-301` (`Finding`) — consumed by → `src/verdict.ts:79,97-108,155-160`, `src/coordinator.ts:2805` (`priorFindings`), `src/adapters/pi-subagents.ts:386-390` (prints each prior finding as one JSON line), `test/judgment.test.ts:622-623` (tolerant `toMatchObject`).
- `/Users/gjtorikian/Developer/pi-workgraph/src/types.ts:218-283` (`LeaseEvent`) — consumed by → `recordLeaseEvent` only. No test enumerates the union. The exact audit-sequence assertions (`test/plan-critique-teardown.test.ts:221,256`, `test/plan-critique-failures.test.ts:526,698`) compare before and after a later step, so a `bar-frozen` comment written at claim does not disturb them.
- `/Users/gjtorikian/Developer/pi-workgraph/src/types.ts:411-467,515-550` (`SplitParams`, `ApproveParams`, `CreateParams`) — consumed by → `src/tools.ts`, `src/tools.test.ts:113-131` (`Value.Check`; optional parameters are additive).
- `/Users/gjtorikian/Developer/pi-workgraph/src/proof.ts:283-298` (`Stamp`) — consumed by → `stampAcceptance` (`src/coordinator.ts:955-999`), 12 call sites in `test/proof-binding.test.ts`, 4 in `test/workspace-claims.test.ts`. `recordStamp` (325-340) and `parseStamp` (389-435) copy named fields only: a new field is dropped on both sides unless added to both.
- `/Users/gjtorikian/Developer/pi-workgraph/src/proof.ts:241-259` (`summarizeGates`) — consumed by → `src/tools.ts:829-838`; its result is also the tool's `details.gates`.

Consumers of changed code, part 2 (config and coordinator):

- `/Users/gjtorikian/Developer/pi-workgraph/src/settings.ts:45-58` (`WorkgraphSettings`) — consumed by → `src/config.ts:21-29`, `src/settings.test.ts`, `src/config.test.ts`.
- `/Users/gjtorikian/Developer/pi-workgraph/src/config.ts:82-173` (`WorkgraphConfig`) — consumed by → every suite through `shippedConfig` or `preProofConfig` (an optional key is additive) and `DEFAULT_CONFIG` (186-194, `satisfies`). `resolveConfig` (549-554) feeds the coordinator (`src/index.ts:118-123`) and the tools (`src/tools.ts:204`). `resolveConfigWithoutPolicy` (565-647) feeds adapters and the sweep inside event handlers, where a throw is an unhandled rejection.
- `/Users/gjtorikian/Developer/pi-workgraph/src/coordinator.ts:321-407` (`CoordinatorRun`) — consumed by → `src/index.ts:149-158` (reads five fields; a new optional `bar` is safe). Built at 4069-4082 (claim) and 4600-4616 (`makeRun`).
- `/Users/gjtorikian/Developer/pi-workgraph/src/coordinator.ts:2751-2758` (`runRevision` signature) — one caller, 3777-3784. `amendAfterFinalization` — two callers, 1436 and 3222-3224.
- `/Users/gjtorikian/Developer/pi-workgraph/src/store.ts:322` (the `.gitignore` written at init) — pinned by → `src/store.test.ts:58-66` (`toContain("workgraph.db")`, so an added line is safe); described in `test/helpers/scratch.ts:262-266`.

### Phase 2 (retained)

Do now: files the spec's table omits. Each breaks `npm test` or leaves a spec rule unimplemented.

1. `/Users/gjtorikian/Developer/pi-workgraph/test/gate-modes.test.ts` — runs on shipped defaults (`shippedConfig`, lines 112-126 and 1249) on a non-git scratch with isolated fakes that report no workspace. Once `tree-binding` evaluates, medium and high work escalates instead of reaching `revising` or `closed`. Thirteen cases fail: 702, 742, 779, 813, 834, 865, 898, 926, 968, 1003, 1045, 1122 (close at 1161), 1191 (close at 1233). Needed: `makeScratchRepo()`; fakes that keep the default `isolation: "worktree"` and report `workspace: { path: repo.dir, baseRevision: repo.head }`; gate-record assertions filtered to `gate === "review"` (723, 762, 795, 857, 887-890, 912-918, 948, 988); the report line `tree-binding: no records` (1024); and `failCommentWrites(graph.dir, "workgraph-proof")` at 972 narrowed to `"workgraph-proof gate "`, because the stamp shares the prefix and its write now blocks.
2. `/Users/gjtorikian/Developer/pi-workgraph/test/verdict-durability.test.ts` — same cause. All seven integration rows fail (197-275): harness at 67-75, flow at 117-149. Line 232 (`listGateRecords(...)` equals `[]`) also needs the review filter, since a `tree-binding` record is written before the review.
3. `/Users/gjtorikian/Developer/pi-workgraph/test/judgment.test.ts` lines 857-907 — the one suite that drives the real bridge with the coordinator, on a non-git scratch (865). With unconditional worktrees the implementer request is rejected (`git rev-parse --show-toplevel` throws in `src/adapters/workspace.ts:39`). Needed: `makeScratchRepo()` on line 865.
4. `/Users/gjtorikian/Developer/pi-workgraph/test/coordinator.test.ts` lines 948-998 — two in-session issues are both expected to reach `judging`, with two wakes and two claims (970-993). The claim-wait rule stops the second claim, because the first run parks in `judging` with no reviewer offered. Needed: new expectations (first issue in `judging`, second still `open`), or see open decision 1 under Risks.
5. `/Users/gjtorikian/Developer/pi-workgraph/src/tools.ts` lines 618-628 — the override release. The spec says "an override release clears all of these keys"; this is the only place that can do it. `unsetMetadata` exists (`src/store.ts:1085-1087`). Tests: `/Users/gjtorikian/Developer/pi-workgraph/src/tools.test.ts:448-530`.

Listed in the spec but already done: `/Users/gjtorikian/Developer/pi-workgraph/src/adapters/workspace.ts`. `WorkflowWorkspace` is exported (12-17) and the bridge already puts the whole manifest, `baseRevision` included, on the completion when it has one (`src/adapters/pi-subagents.ts:649-655`, `686`). Likely no edit.

Consumers of changed code, part 1 (core):

- `/Users/gjtorikian/Developer/pi-workgraph/src/verdict.ts:147` (`failureFingerprint`) — consumed by → `src/coordinator.ts:3008-3010` and the unit block at `test/judgment.test.ts:407-427`, which calls it with two positional arguments (findings, digest string). Keep the two-argument signature and pass `run.resultTree ?? artifactDigest(...)`; then that block needs no edit.
- `/Users/gjtorikian/Developer/pi-workgraph/src/verdict.ts:186` (`recordVerdict`) — consumed by → `src/coordinator.ts:2961` and `test/verdict-durability.test.ts:166,189`. `details` is a free record, so adding `tree` is additive.
- `/Users/gjtorikian/Developer/pi-workgraph/src/recovery.ts:225` (`reconstructAuthorCompletion`) — consumed by → `src/coordinator.ts:3990` only. It already filters by `workflowRunId` (254) and reads the newest matching `run-completed` record.
- `/Users/gjtorikian/Developer/pi-workgraph/src/coordinator.ts:262-325` (`CoordinatorRun`) — consumed by → `src/index.ts:149-158` (reads `issue`, `workflowRunId`, `phase`, `attempt`, `evidence`). New optional fields are safe. `makeRun` (3868-3884) and the claim literal (3340-3353) both construct it.
- Six `workspace: { repoPath, ...sourceWorkspace(...), baseRevision: "", requiresIsolation: false }` literals in `src/coordinator.ts`: 1467-1472 (post-planning implementer), 1673-1678 (plan critic), 2234-2239 (revision), 2458-2463 (finalizer), 2813-2818 (reviewer), 3427-3432 (claim). One helper that builds this block from the run keeps them in step.

Consumers of changed code, part 2 (protocol, adapters, helpers):

- `/Users/gjtorikian/Developer/pi-workgraph/src/protocol.ts:153-209` (`RunRequest`) and `269-294` (`RunCompleted`) — consumed by → both adapters, `test/helpers/fake-executor.ts`, `test/protocol.test.ts`, and `RunStatus.completion` (353). New optional request fields are additive. The typed completion field is not purely additive; see edge case 11.
- `/Users/gjtorikian/Developer/pi-workgraph/src/adapters/pi-subagents.ts:306` (`buildSubagentTask`) — consumed by → `test/pi-subagents-plan-critic.test.ts:423-449`, which pins the reviewer task text byte for byte, and `test/pi-subagents-adapter.test.ts:1063-1100`.
- `/Users/gjtorikian/Developer/pi-workgraph/src/adapters/workspace.ts:33` (`workflowWorkspace`) — consumed by → `src/adapters/pi-subagents.ts:783-788` and `test/workspace.test.ts`. Two adapter tests depend on the manifest path staying as it is when `workspace.path` is absent: `test/pi-subagents-adapter.test.ts:1134-1192` and `1472-1541`.
- `/Users/gjtorikian/Developer/pi-workgraph/test/pi-subagents-adapter.test.ts:81-99` (`makeRunRequest`) — 39 call sites, default `workspace` has no `repoPath`. Every default implementer and revision request will be rejected (`src/adapters/pi-subagents.ts:781-782`). A suite-level temp repository with one commit in the default request fixes them together.
- `/Users/gjtorikian/Developer/pi-workgraph/test/helpers/scratch.ts` (27 importing files) and `/Users/gjtorikian/Developer/pi-workgraph/test/helpers/fake-executor.ts` — both changes are additive. In the fake, `onRequest` must run before the completion is emitted (293-300), because the coordinator snapshots inside its completion handler.

### Phase 1 (retained)

- `/Users/gjtorikian/Developer/pi-workgraph/src/policy.ts:23,33` (`GateMode`, `gateMode`) — consumed by → `src/coordinator.ts:2818` (only production reader), `test/judgment.test.ts:334,335,340,341,345` (assertions that become `.gates.review`). No test passes `gateMode` as an override today.
- `/Users/gjtorikian/Developer/pi-workgraph/src/policy.ts:83` (`resolvePolicy`) — consumed by → `src/coordinator.ts:2594`, `test/judgment.test.ts:333-353`, `test/finalization-config.test.ts:82-92`. `PolicyOverrides` is consumed by `src/config.ts:8,115,299`. `DEFAULT_RISK_TIER` by `src/tools.ts:73`.
- `/Users/gjtorikian/Developer/pi-workgraph/src/verdict.ts:167` (`recordVerdict`) — consumed by → `src/coordinator.ts:2801` only. `src/plan.ts:261` cites its never-reject behavior in a comment that goes stale.
- `/Users/gjtorikian/Developer/pi-workgraph/src/config.ts:508` (`resolveConfig`, which will now throw `PolicyConfigError`) — consumed by:
  - Guarded: `src/coordinator.ts:2994` (`tickInner`, caught by `tick` 2979-2991), `2592` (`judgeInner`, caught by `judge` 2554-2564), `2144` and `2345` when reached through `judgeInner`, `3633` (`reconcile`, caught at 3936-3938); `src/sweep.ts:373` (caught by `tick` 350-362).
  - Unguarded in the coordinator: `3385` (`beat`, fired as `void beat(ctx)` from `setInterval` at line 620), `3467` (`teardown`, before any lease is released), `3952` (`session_start`, before the poll timer is set), and `836`, `1192`, `1254`, `1348`, `1971` reached through `onCompleted` (889-1114, try/finally with no catch; registered at 2973).
  - Unguarded elsewhere: `src/index.ts:47,50,83,148,179`; `src/sweep.ts:405`; `src/tools.ts:168` (`prepare`, so every tool throws) and `1006`; `src/compaction.ts:123`; `src/adapters/in-session.ts:187`; `src/adapters/pi-subagents.ts:428,705,750,776,843`; `src/dispatch.ts:224,294,369` (deprecated).
- `/Users/gjtorikian/Developer/pi-workgraph/src/store.ts` — the additions are additive. `StoreOp` (78-94) is a closed union that `recordOp` requires, and the `sync` surface (953-994) has an explicit type; a new op name needs both. Op-log assertions in tests filter by op (`claim`, `claimNext`, `ready`, `overwriteAssignee`), except `src/store.test.ts:264-272`, which does not touch comments.
- `/Users/gjtorikian/Developer/pi-workgraph/src/tools.ts` (tool registry) — consumed by → `src/tools.test.ts:35-50` (`TOOL_NAMES`), `90-92` (exact set, title says "fourteen"), `94-101` (every tool must be sequential with a prompt snippet and guidelines). No tool-name allowlist exists elsewhere in `src`.
- `/Users/gjtorikian/Developer/pi-workgraph/src/settings.ts:38-49` (`WorkgraphSettings`) — consumed by → `src/config.ts:10-17`, `src/settings.test.ts`, `src/config.test.ts:101-180`.
- Suites with a local `WorkgraphConfig = {` literal (15 files, not 14): `test/coordinator.test.ts:71` (derived 778, 958, 1015), `test/dispatch.test.ts:42`, `test/invariants.test.ts:45`, `test/judgment.test.ts:73`, `test/migration.test.ts:53`, `test/pi-subagents-adapter.test.ts:56` (derived 928), `test/pi-subagents-plan-critic.test.ts:52` (derived 689), `test/plan-critique.test.ts:38`, `test/plan-critique-authority.test.ts:36`, `test/plan-critique-failures.test.ts:43`, `test/plan-critique-teardown.test.ts:38`, `test/plan-gate.test.ts:37` (derived 302, 342, 395), `test/planner.test.ts:60`, `test/recovery.test.ts:56` (derived 954; uses `leaseTtlMs: TTL`), and `src/dispatch.test.ts:48`. All paths are under `/Users/gjtorikian/Developer/pi-workgraph/`.
- One inline literal the spec's grep misses: `/Users/gjtorikian/Developer/pi-workgraph/test/reclaim.test.ts:251-259` (sweep config; policy-irrelevant).
- The seven keys every literal repeats, which is `BASE_TEST_CONFIG`: `leaseTtlMs: 300_000`, `heartbeatMs: 600_000`, `pollMs: 600_000`, `sweepIntervalMs: 600_000`, `discoveryTimeoutMs: 40`, `acceptTimeoutMs: 150`, `compatInSessionExecutor: false`. `workerIdOverride` is a per-suite `WORKER` constant and stays local.

## Conventions

### Phase 6 additions

- **Naming**: `OUTCOME_PREFIX` is `workgraph-outcome`; the comment marker is `workgraph-outcome outcome ` and ends in a space, like every marker. Four key constants go beside `src/types.ts:157-190`: `WORKGRAPH_OUTCOME_KEY`, `WORKGRAPH_OUTCOME_STATUS_KEY`, `WORKGRAPH_OUTCOME_EXECUTION_ID_KEY`, `WORKGRAPH_OUTCOME_DEADLINE_KEY`, with a `WORKGRAPH_OUTCOME_KEYS` list like `WORKGRAPH_GUARD_KEYS`. Schemas pair as `Outcome` and `OutcomeT`, `RecordOutcomeParams` and `RecordOutcomeParamsT`. The two audit kinds join `LeaseEvent` with a doc comment each. `src/outcome.ts` opens with a doc comment stating its invariants, like every module.
- **Imports**: `src/outcome.ts` imports the store and `latestStamp` from `./proof.ts`. `src/proof.ts` imports `./verdict.ts` at runtime, so neither may import `./outcome.ts`. Only `src/tools.ts`, `src/coordinator.ts` and `src/recovery.ts` import it.
- **Config readers**: `outcome` comes from the flag or the environment only (no settings key), parsed in `resolveConfigWithoutPolicy` beside `finalization`. In the coordinator the launch, the settle and the sweep read through `heldConfig()`: none of them judges work, and a broken policy must not stop them.
- **Testing**: `test/outcome.test.ts` uses `shippedConfig` on `makeScratchRepo()`, so a close is stamped. A medium issue needs `workgraph_check=true` and fakes that report `workspace: { path: repo.dir, baseRevision: repo.head }`; the one-shot fixture to copy is `test/proof-binding.test.ts` 1325-1342. The clock is `registerCoordinator(pi, { getConfig, now: () => clock })`. Tool fixtures can be built by hand: `graph.op(["close", id, "--reason", ...])` plus `recordStamp(dir, id, {...})` for a gate close, a bare close for an override. The restart needs no crash pattern here, since a closed issue holds no lease: tear the first harness down, build a second with a later clock, call `reconcile`. Real processes, no fake timers, 60 s per test, cleanup in `finally`.
- **Docs and release**: `CHANGELOG.md` stays untouched. The commit is `feat(outcome):` with no `!`: with `WORKGRAPH_OUTCOME` unset nothing existing changes. Contract hygiene: no hosting-service name and no skill name in `src`, comments included; the README example uses a placeholder skill. No `.skip(`, `.todo(` or `.only(` in `test` or `src`.

### Phase 5 additions (retained)

- **Naming**: `WORKGRAPH_GUARD_ROUNDS_KEY` (`workgraph_guard_rounds`) and `WORKGRAPH_GUARD_ALLOWED_KEY` (`workgraph_guard_allowed`) go beside `src/types.ts:157-161`, with a `WORKGRAPH_GUARD_KEYS` list for the override release, like `WORKGRAPH_TREE_BINDING_KEYS` (140-148). Both values are comma-joined gate names; `""` is unset. `src/guards.ts` opens with a doc comment stating its invariants, like every module. Gate names come from `GateName` (`src/policy.ts:46-55`); `GateResult` from `src/proof.ts:80`.
- **Imports**: `src/check.ts` already imports `./snapshot.ts` at runtime (48), so `src/snapshot.ts` must not import `./check.ts`. `src/proof.ts` imports `./check.ts` for a type only (55). `src/guards.ts` takes `CoordinatorRun` with `import type` if it needs it at all; nothing imports the coordinator at runtime.
- **Config readers**: every decision in the judgment loop reads `run.bar` (`src/coordinator.ts:4210-4217`). `currentConfig()` at the loop head (4204) is for timers and the invalid-policy stop. `run.issue` is the claim-time issue and is never reassigned; the issue read each round (4205) is the live one.
- **Testing**: the new suite uses `shippedConfig` on `makeScratchRepo()`. Coordinator suites inject `check: { setup, testGlobs }` through the config; no settings file is needed. A medium issue needs a check (`workgraph_check=...`) and fakes that report `workspace: { path: repo.dir, baseRevision }`. Seams that already exist for each experiment: `onRequest` on the implementer and on the `revision` script to write, delete and edit files; `commitAll` for a base that holds test files; a planner fake plus `workgraph_approve_plan` for an approved plan; `registerWorkgraphTools` on the same mock for `workgraph_answer_decision` and `workgraph_approve` (re-approval at medium is satisfied by the stored check); `policy: { medium: { maxRevisions: 0 } }` to show a guard round does not consume the bound. For "setup ran": commit a `.gitignore` naming a marker file, write the marker in the live checkout, and let `setup` create it in the worktree. Real processes, no fake timers, 60 s per test, cleanup in `finally`.
- **Docs and release**: `CHANGELOG.md` stays untouched; the commit is a `feat(guards)!:` subject with a `BREAKING CHANGE:` footer naming the round, the decision and `gates.<guard>: "observe"`. README edits: the gate paragraph "evaluated in this release" (486-489), the review-off paragraph (521-525), the sample report (543-546), `setup` "reserved for a later release" (691-692), the frozen-bar list (943-948), the audit kinds (1191-1202), the metadata table and its "seven tree keys and the three check keys" line (1245-1273), "The core never interprets steps or enforces `targets`" (1405-1406), and a new section for the three guards. Contract hygiene: the skip check greps `\.(skip|todo|only)\(` over `test` and `src` and excludes only the basenames `diff-guards.test.ts` and `guards.ts`.

### Phase 4 additions (retained)

- **Naming**: `CriterionAnswer` and `BlockerRecheck` go beside `Finding` in `src/types.ts`, each with a paired `CriterionAnswerT` and `BlockerRecheckT`. `Criterion`, `MAX_CRITERIA`, `parseCriteria` and `evaluateCriteria` live in the new `src/criteria.ts`, which opens with a doc comment stating its invariants like every module. The audit kind `recheck-failed` joins `LeaseEvent` with a doc comment. The second verdict-trail comment is `workgraph-verdict recheck {json}`, with a marker that ends in a space. Every suite that counts verdict comments filters on `"workgraph-verdict verdict "`, so the new comment does not disturb them.
- **Imports**: `src/criteria.ts` takes `GateResult` with `import type` from `./proof.ts`. `src/proof.ts` imports `TRUNCATION_MARKER` from `./verdict.ts` at runtime (line 57), so `src/verdict.ts` must not import `./proof.ts` at runtime. `checkCitations` receives its file reader as an argument: keep git out of `src/verdict.ts` and pass `fileAt` from the coordinator.
- **Schemas**: `Type.Integer({ minimum: 1 })` has a precedent at `src/protocol.ts:237`. A tolerated extra request field is not declared in `RunRequest` (the `artifacts` precedent, `src/coordinator.ts:4168-4170`). `parseMessage` returns the object it was given (`src/protocol.ts:466-477`), so `criteria` and `recheck` reach the adapter and `fake.requests` intact and unvalidated.
- **Config readers**: the judgment loop takes gate modes and criteria from `run.bar` (`src/coordinator.ts:3978-3981`, `4155-4157`). `currentConfig()` at the loop head stays, for timers and for the invalid-policy stop.
- **Testing**: new suites use `shippedConfig` on `makeScratchRepo()`. A medium issue needs `workgraph_check=true` or a waiver, and fakes that report `workspace: { path: repo.dir, baseRevision: repo.head }`, or the run escalates before any review. Criteria go in through `--acceptance` in the scratch `update` op. Read a tolerated field off a recorded request with a cast. A single reviewer script may carry both `verdict` and `recheck`: the fake attaches every scripted field to every completion (192-233) and a non-array script repeats (182-185), so the review reads one and the recheck reads the other. Timeouts are 60 s per test; cleanup is in `finally`.
- **Docs and release**: `CHANGELOG.md` stays untouched. The spec says the CHANGELOG names the `criteria` field; by this project's convention that is a `feat(verdict)!:` subject with a `BREAKING CHANGE:` footer naming the field and `gates.criteria-evidence: "observe"`. README edits: the criteria examples (132-134, one criterion per line), the gate table and "evaluated in this release" (471-484), the verdict record (553-556), the blocking path (765-776), the trails paragraph and audit kinds (1060-1066), reported provenance (1332-1334), the status row (431). Contract hygiene is unchanged: no hosting-service name in `src`, no `.skip(`, `.todo(` or `.only(`.

### Phase 3 additions (retained)

- **Naming**: three new key constants beside `src/types.ts:94-148`: `WORKGRAPH_CHECK_KEY` (`workgraph_check`), `WORKGRAPH_CHECK_WAIVER_KEY` (`workgraph_check_waiver`), `WORKGRAPH_BAR_DIGEST_KEY` (`workgraph_bar_digest`). The receipt comment is `workgraph-proof receipt {json}`, with a marker constant that ends in a space beside `src/proof.ts:53-59`. The two audit kinds join `LeaseEvent` with a doc comment each. The bar is an object, so it lives in the `bar-frozen` comment and only its digest goes in metadata.
- **Config readers**: put `check` in `resolveConfig` (`src/config.ts:549-554`), beside `policy`. Only the coordinator and the tools read it, and that reader is the one allowed to throw. There is no flag or environment variable for it: the spec names the settings key only.
- **Storing through create**: `CreateIssueInput.metadata` (`src/store.ts:852-853`) already carries extra keys into the single creation write, and lifecycle keys win over it (884-898).
- **Testing**: coordinator suites pass `check: { command, timeoutMs }` on the injected config; tool suites need a settings file plus `noteSessionCwd(dir)`. Seams that already exist for each experiment: `accept-stall` then `graph.op(["update", id, "--set-metadata", "workgraph_check=exit 0"])` then `fake.complete()` for "changed after the claim"; a mutable `getConfig` closure for "gate switched off after the claim"; a `revision` role script whose `onRequest` writes the file the check tests for; `shippedConfig({ compatLegacyIssues: true })` with an unapproved issue for the legacy case (`test/migration.test.ts:217-269` shows the flow on `preProofConfig`). Real processes, no fake timers, a 60 s per-test timeout as in the gate suites.
- **Docs and release**: `CHANGELOG.md` stays untouched; the commit needs a `feat!:` subject and a `BREAKING CHANGE:` footer naming the approval refusal, the settings default and `gates.check: "off"`. README edits: Quickstart (92-94), Requirements (65-71), the tool table (401-417), the gate table and "evaluated in this release" (456-469), the sample report (524-527), the stamp paragraph (600-609), the audit kinds (853-862), the metadata table and its "seven tree keys" line (900-926), and one settings example (187, 264-266 or 337). Contract hygiene: no hosting-service name in `src`, comments included, and no `.skip(`, `.todo(` or `.only(` in `test` or `src`.

### Phase 2 additions (retained)

- **Naming**: new metadata keys go in `/Users/gjtorikian/Developer/pi-workgraph/src/types.ts` (94-116) as `WORKGRAPH_<NAME>_KEY` constants. An existing key, `workgraph_workspace_run_id` (written at `src/coordinator.ts:2034`, read at `src/issue-control.ts:51-58`), names the run whose retained worktree a follow-up reuses. It is not the new `workgraph_workspace_path`; keep both.
- **Config readers**: the coordinator has two (`src/coordinator.ts:495-531`). `currentConfig()` throws on an invalid policy and is for paths that start or judge work. `heldConfig()` never throws and is documented as never reading the policy. Adapters receive a config with no policy at all (`src/index.ts:84-104`), so the bridge cannot see a gate mode.
- **Clearing metadata**: existing code clears by writing `""` (`src/coordinator.ts:2142-2143`, `src/sweep.ts:270`) and readers treat `""` as unset. `unsetMetadata` also exists. The comments saying the store cannot unset (`src/lifecycle.ts:217-219`, `src/sweep.ts:205`) are stale.
- **Testing**: suites that predate the gates use `preProofConfig`, which sets `tree-binding` to `off` (`test/helpers/config.ts:52-66`). New suites use `shippedConfig`. No `vi.mock` anywhere; a store failure is injected with `failCommentWrites` (`test/helpers/scratch.ts:52-65`). Git in tests is real git in a temp dir with identity passed by `-c`.
- **Docs and release**: `CHANGELOG.md` is written by release commits only. The phase commit needs a `feat!:` subject and a `BREAKING CHANGE:` footer naming the non-git behavior and `gates.tree-binding: "observe"`. README edits needed: Requirements (60-64), the sentence "Only `review` is evaluated in this release" (457-459), the lifecycle metadata table (780-803), and the worktree paragraph that says "With finalization enabled" (1117-1122). A README test requires every gate name in backticks (`test/gate-modes.test.ts:1359-1374`).

### Phase 1 (retained)

- **Naming**: kebab-case files; `camelCase` functions; `SCREAMING_SNAKE` constants; comment-trail prefixes are `workgraph-<noun>` (`workgraph-lease`, `workgraph-verdict`); metadata keys are `workgraph_<snake>` constants in `src/types.ts:94-116`; TypeBox schemas are `XParams` with a paired `XParamsT = Static<typeof XParams>`.
- **Imports**: relative, with the `.ts` extension (`allowImportingTsExtensions`); `import type` for type-only imports (`isolatedModules`); named exports only, no barrels. `StringEnum` comes from `@earendil-works/pi-ai`, `Type`/`Static` from `typebox`.
- **Error handling**: named `Error` subclasses that set `this.name` (`VerdictError`, `StoreError`, `LifecycleError`); trail writes catch and `console.error("[pi-workgraph] <THING> WRITE FAILED (...)")`; coordinator paths report through `logSkipOnce` (prints `[pi-workgraph] coordinator skipping: <reason>`, deduped on the last reason); tools throw.
- **Types**: `interface` for object shapes, `type` for unions; `strict` plus `noUncheckedIndexedAccess` (indexing a `Record<string, ...>` yields `T | undefined`, so validation code must narrow). Every module opens with a long doc comment stating its invariants; update those when behavior changes (`src/verdict.ts:12-17`, `src/policy.ts:1-19,51,77-82`, `src/config.ts:108-115,207-211`).
- **Testing**: vitest 4, `describe`/`it`/`expect`, real SQLite scratch graphs (`/Users/gjtorikian/Developer/pi-workgraph/test/helpers/scratch.ts`, whose header forbids mocked store shapes), no fake timers, per-test timeouts as the third `it` argument, cleanup in `finally`. Unit suites live in `src/*.test.ts`, integration suites in `test/*.test.ts`. `test/setup.ts` points `PI_CODING_AGENT_DIR` at an empty temp dir, so no settings file is read unless a test writes one. `vi.spyOn(console, "error")` is used (`src/config.test.ts:42`); `vi.mock` is used nowhere.
- **Docs and release**: American English. `CHANGELOG.md` is written only by release-please commits (`[skip test] release vX`); commits are conventional (`feat(scope):`, `feat!:` for breaking).

## Edge Cases

### Phase 6

A. The outcome record (`/Users/gjtorikian/Developer/pi-workgraph/src/outcome.ts`):

1. Read newest first, check each payload against `Outcome`, and skip one that does not parse or validate. A malformed newest comment must fall back to the valid one before it.
2. `fixRounds` on an outcome other than `needed_fixes`, and `needed_fixes` with `fixRounds: 0`, are unspecified. The compact value is `needed_fixes:2`, or `needed_fixes` alone when no count was given.
3. `summary` and `data` are unbounded and supplied by a child. Cap the summary (400 characters is the house cap, `src/verdict.ts:73`). The tool has no `data` parameter, so only the core can write one.
4. Two writes, the comment and then the metadata. If the second fails, the status stays `pending` over a recorded comment, and the deadline writes `unknown` on top. The settle and the sweep should look at the trail, not only at the status key.
5. An issue closed twice (override release, re-approval, second gate close) keeps the first close's outcome comment and keys. Without a tie to the close, the second close reads as already graded.

B. The tool (`workgraph_record_outcome`):

6. Guard order: unknown id (`show` throws), then not `closed` (name the status), then no stamp (name the stamp). An issue escalated from `verifying` after its stamp and then closed by override is closed and stamped. Its `close_reason` starts with `override: ` (`src/tools.ts:707`); a gate close writes `accepted by the judgment gate` or `accepted by the one-shot workflow` (`src/coordinator.ts` 4738, 2598).
7. A gate close with `tree-binding` and `check` both `off` writes no stamp (`src/coordinator.ts` 4677-4678, 2546). Every `preProofConfig` close is ungradable, and a step launched there reports into a refusal.
8. The `Outcome` schema admits `unknown`; the sentence sent to the step offers three values. Decide whether a caller may write `unknown`.
9. Pi validates parameters before `execute`, and tests call `execute` directly. Assert the `weird` case with `Value.Check` on the schema (`src/tools.test.ts` 113-131).
10. `executionId` on the record: the child does not know its own. Read `workgraph_outcome_execution_id` while the status is `pending`.

C. The scorecard:

11. `StampCheck` has four values and can be absent (`src/proof.ts:362`); `byCheck` has three keys. `failed` (a failing check under observe) and a stamp with no `check` need a home.
12. Boundaries: zero rows (no division), exactly ten rows (a percentage), a missing or unparseable `closed_at`, a close exactly `windowDays` old, `windowDays` of 0.
13. "Majority", for printing the `none` count first: more than half of `total`.
14. `worst`: `needed_fixes` with no count sorts as 1; ties need a second key (the issue id); cap the list; `clean` and `none` never appear in it.
15. An issue is one row whatever its history: its latest stamp, and the outcome that belongs to that close.

D. Starting the step:

16. A fake in `accept-complete` emits `run:completed` inside the request emit, before `requestRun` resolves. If tracking is added on acceptance, that completion reaches the unknown-run branch (2651-2659) and is lost. If the script also reported through the store, `pending` is then written over `recorded`, and the deadline later writes `unknown` over a real report. Register the launch before emitting, and never turn `recorded` back into `pending`.
17. The inbox: a completion is routed by `workflowRunId` into an open judgment inbox before anything else (2644-2649). A request that reuses `run.workflowRunId` and is sent before `dropJudgedRun` (4763, 2603) has its completion pushed into that inbox and thrown away with it. Launch after `dropJudgedRun`, or route outcomes above the inbox check.
18. The latch: `finishOneshot` runs with `state.completing` set (2676-2866). An awaited launch there (discovery plus the accept wait, 12 s at the defaults) keeps it set, and a completion of the next claim that arrives meanwhile is dropped at 2675. Start the launch from the handler's tail, as `startJudgment` does.
19. Pins: `selectExecutor` returns a pinned executor whatever it offers and throws `ExecutorSelectionError` when it did not offer (`src/executor-registry.ts` 140-148). Check `roles.includes("finalizer")` and `supportsBackground === true` on the result, and catch the error; both end in `unknown`.
20. The launch must not throw into the close path: `heldConfig()`, one try/catch around all of it, and an `unknown` write that cannot reject.

E. The request:

21. The stamp for `outcomeReport`: `stampAcceptance` builds it and keeps nothing (1136-1195). Read `latestStamp(run.cwd, id)` after the close, which also folds in `finalizedTree`. The finalization result is in `workgraph_finalization_result` as a JSON string.
22. `outcomeReport` is not in `RunRequest`, so it arrives unvalidated. The bridge must check its shape and render nothing when it is wrong.
23. No `outputSchema` on the request: the bridge adds a structured-output contract sentence whenever one is present (`src/adapters/pi-subagents.ts` 543-548).
24. The step runs in `workspace.path`. For work done in the chat session that is the user's checkout, and after the close the claim-wait rule no longer covers it: the next claim's base snapshot and result tree can include the step's edits.
25. An accept timeout does not mean nothing launched. The spec records `unknown` and never retries; nothing cancels the launch. A later report through the tool still wins, since the latest record counts.

F. Completion, deadline, restart:

26. The sweep's place: `tickInner` throws on an invalid policy (5629) and returns early with an active run (5634-5638), a busy agent (5640), no workspace (5641-5646) and an empty pool (5655-5658). The sweep has to run before those returns, and needs a workspace.
27. The clock: use `nowFn()` for the deadline written and the deadline compared. `awaitCompletion` uses `Date.now()` and is not a model. An unparseable `workgraph_outcome_deadline` should read as passed.
28. Settle once: a completion and the deadline can both fire, and two coordinators on one workspace both sweep. Check the status before writing; an outcome record is not fenced.
29. A completion with a failed outcome or an `executionError`, after the child reported: leave the record. Read the status first, then decide.
30. An issue released by override while its outcome is `pending` leaves the closed-only query, and returns to it at the next close with an old deadline: it is swept to `unknown` at once. Teardown leaves pending executions running by design and should clear only the in-memory tracking.

G. The bridge:

31. `finalizer` follows `config.finalization`: offered only with it (872-874), rejected as `finalization is disabled` without it (917-920), and timed by `finalization?.timeoutMs ?? 3_600_000` (1019-1024). A background request needs `outcome` in all three.
32. Capacity: `runs.size >= 4` rejects a request as `at-capacity` (933-936) and sets `available: false` on the offer (881). A background run kept in `runs` holds a slot for up to two hours.
33. `launchNext` (682-696): `some(run.submitted)` reads a launched background run as the foreground run, and `runs.values().next().value` takes the first map entry. A pending background run at the head of the map would be submitted again. Also, `runs.size > 1` accepts a request as `queued` (1034-1037); a background run is never queued.
34. Acceptance: `started` accepts a run today (1043-1053), and the spec says the receipt is the acceptance. An error response before acceptance is a rejection (1186-1207). A launch that fails after acceptance must still end in a `run:completed`, or the core waits for the deadline.
35. Completion: `emitCompleted` takes the outcome from `results[0].exitCode` (725-732) and sets `executionError` when there is no child result (828-835). The async event carries `success` and `state` instead. An event for an id the bridge does not track (the user's own background runs), and a repeat for a run already removed, are ignored. The receipt branch (1132-1147) must still keep a foreground run pending.

H. The bridge, continued, and the fakes:

36. Cancel: `cancelDetached` needs `run.detached.runId` (1256-1264); a background run has an async id, and none until the receipt arrives. The acknowledgment is the completion event, and an interrupted async run can report `paused`.
37. With no `workspace.path` and no finalization, the parameters carry `worktree: false` (1014-1016), which upstream 0.41.0 rejects before `started`. The launch is rejected and the outcome is `unknown`.
38. Task text: `buildSubagentTask` adds a header line, `Workflow instructions:`, a finalizer sentence about structured output (531-536), two helper-tooling lines and `Do not close or release the issue yourself` (549-555). "Verbatim, then a separate block" needs a builder of its own. Skills still come from `options.finalizer.skills` (1018) and the model from `tierFor("finalizer")` (976-990).
39. The fake executor: an outcome request has role `finalizer`, so it takes the next entry of a finalizer script (192-200); with finalization also configured the array needs both. `complete()` finishes only the last accepted run (182-186, 411-424), which is no longer the outcome step once a second issue is claimed. `onRequest` is synchronous (84, 253-255), so a script cannot await the tool.
40. The fake upstream: its async branch answers with the constant `asyncId: "background-id"` (167-187), so two background launches collide. It consumes a script entry before the async check (166). Nothing emits a completion event yet.

### Phase 5 (retained)

A. Classification and matching (`/Users/gjtorikian/Developer/pi-workgraph/src/guards.ts`):

1. `**/` must match zero directories: `foo_test.go` and `a.test.ts` at the repository root are tests under `**/*_test.*` and `**/*.test.*`. `*` and `?` never cross `/`. Escape every other regex character. `contest/a.ts` must not match `**/test/**`.
2. `xit(` needs a word boundary, or it matches `process.exit(`. `@Ignore` without one matches `@IgnoreProperties`. `t.Skip(` does not cover `t.Skipf(` or `t.SkipNow()`.
3. The marker literals may appear in exactly two files. A unit suite at `src/guards.test.ts` is not excluded (the exclusion is by basename `guards.ts`), and neither is a question string or comment in `src/coordinator.ts` or `src/tools.ts`.
4. `testGlobs` is unspecified on three points: whether it replaces or extends the defaults, what an empty array means, and its validation. Recommended: it replaces them, an empty array is an error, and each entry is a non-empty string.
5. Everything under `test/` is a test file by the default globs, helpers and fixtures included. Deleting `test/helpers/old.ts` is a `weakened-tests` violation.

B. Reading the diff (`changedFiles`, `addedLines`):

6. An added line whose own text starts with `++` prints as `+++...`. Reading "lines that start with a single `+`" drops it as a header. Parse by hunk: file headers appear only before a file's first `@@`.
7. User git config changes the output: `color.diff=always`, `diff.external`, a textconv filter. Pass `--no-color --no-ext-diff --no-textconv`. A binary file has no added lines.
8. Paths are pathspecs unless told otherwise. `app/[id]/page.test.tsx` is read as a character class, so `git diff -- <file>` returns nothing (a missed marker) and `git checkout <commit> -- <file>` fails. Use `git --literal-pathspecs` for both.
9. Size: a change touching thousands of test files can exceed the argument limit, and the output can exceed `MAX_FILE_BYTES` (16 MiB, `src/snapshot.ts:66`). Both must end in `unknown`, not a throw.
10. Renames: `R` is not a deletion, but a rename to a path that is no longer a test removes one, and `-M` can pair a deleted test with an unrelated new file. A copy reports as `A` (`src/snapshot.ts:255-259`), so every line is "added" and markers that were already there are flagged.

C. `scope`:

11. A symbol such as `RetryPolicy.backoff` has no whitespace or parenthesis and "ends in a file extension", so it reads as a path. If a plan's only targets are such names, the guard applies and every changed file is out of scope. `Makefile` and `Dockerfile` (no slash, no extension) are not path-like at all.
12. Targets arrive as a model wrote them: `./src/a.ts`, `src/a.ts:42`, a trailing comma or backtick, `src/lib/`, an absolute path. Normalize before matching; `pathInTree` (`src/snapshot.ts:316-337`) handles `./` and absolute paths.
13. `scopeGuard(changed, targets, globs, manifestChanged: boolean)` cannot express "a manifest in the same directory" in a monorepo, and the spec lists lockfiles but no manifests. Compute it from `changed` with a map (`package.json`, `Cargo.toml`, `go.mod`, `Gemfile`, `pyproject.toml`).
14. The recorded plan is capped: 20 targets per step, each cut at 400 characters with a marker, 50 steps (`src/plan.ts:46-52,111-125`). A file named only in the dropped tail reads as out of scope.
15. With an isolated executor whose base is HEAD, every untracked file in the checkout is part of the diff. `.workgraph/` is exempt; a `.pi/settings.json` a test wrote is not. Check both paths of a rename, and count deleted files.

D. The worktree and the base receipt:

16. Create the worktree inside a fresh `mkdtempSync` parent and remove it with `git worktree remove --force`, then `rmSync`, in `finally`. `git worktree add` runs the repository's `post-checkout` hook; pass `-c core.hooksPath=/dev/null`. Each git call is synchronous and bounded at 20 s (`src/snapshot.ts:63`), so a large checkout ends in `unknown`.
17. Log names collide. `runCheckOnce` names a log `<receipt count + 1>.log` (`src/coordinator.ts:1246-1247`) and `runCheck` deletes whatever is at the path first (`src/check.ts:174-176`). Setup, base and test-file runs need names of their own, or one overwrites a log whose hash is in a receipt.
18. Base tree equal to result tree (an implementer that changed nothing in a shared checkout): a base receipt under the receipt marker has the same tree, command and run as the result's, so `receiptFor` returns one for the other. The two ran in different directories.
19. Every awaited run (setup, base check, test-file check) must register in `checksInFlight` and re-check `stillHeld` (1211-1228) before writing. Teardown, a fencing loss and a halt abort a check today (1637, 5395, 5465); `test/proof-check.test.ts:1338-1380` is the contract.
20. The cache key needs the setup command's digest as well as the tree and the check's. Do not cache `unknown`. The timeout for setup is unspecified; `check.timeoutMs` is the only bound there is.

E. `unproven-tests`:

21. Only a non-zero exit means "the tests fail without the change". A timeout, a signal or a command that could not start is `unknown`; an aborted run stops the round.
22. The spec's inference needs the change's own check to have passed. With `check` at `observe` and a failing check, or `check` at `off`, or a waiver, nothing established that. Record `not-applicable` or `unknown`, never `pass`.
23. A renamed test file: `git checkout <result> -- <new path>` leaves the old path in the base worktree, so the tests exist twice and pass. Skip a rename whose content is unchanged, and remove `oldPath` for one that changed.
24. Any edit to a test that does not make it fail on the base is a violation: formatting, a comment, a refactor that keeps behavior. The spec's failure table does not name this. Say it in the README.
25. The spec's cost line is "setup plus two check runs". That holds only if the base check and the test-file run share one worktree; `baseReceipt` and `unprovenTests` as two `withWorktree` calls run setup twice.

F. Rounds and the bound:

26. Evaluate the guards once per result tree, with a key like `checkRecordedFor` (4186), cleared after every revision. Otherwise each discarded review round runs the worktree check again and writes three more records.
27. Two gates can violate on one tree. Recommended: one revision carrying both findings, with both gates added to `workgraph_guard_rounds`. If any violating gate already had its round, park.
28. The bound: compare `attempt - 1 - <guard rounds>` with the count including the round being started, at all three `reviseAfterBlock` callers. Clamp at zero: a new claim resets `workgraph_attempt` to 1 (5224) while `workgraph_guard_rounds` persists.
29. Write `workgraph_guard_rounds` in the `judging -> revising` transition's fields (3395-3402), not before. A transition that loses its race would otherwise spend the round with no revision.
30. With no revision-capable executor the round is spent and the run parks in `revising` (3465-3470). With `review` at `off`, guards placed after line 4368 never run for that work; the check gate sits before it on purpose (4247-4249).

G. The decision and the allowance:

31. A guard question must be recognized by a key the core wrote, not by its text. An executor's `decisionQuestion` can read exactly like one, and a human answering `allow` would then switch a guard off for the issue. Executor questions must clear the key (3184-3191 writes none today).
32. `allow` is matched after trim and lower-case only. `"allow"` in quotes, as the question prints it, and `Allow.` do not match and are carried as text, after which the next violation parks again. Have the tool's reply say which of the two happened.
33. `allowed by <actor>`: both keys hold gate names only, so the actor has no home. The `decision-answered` audit carries it (`src/tools.ts:754-765`) but that write can be lost.
34. A re-approved planned issue plans afresh: `workgraph_approve` writes `workgraph_plan_approved: false` (`src/tools.ts:574`). After a guard decision, planned work goes answer, approve, plan, approve plan, implement, and `scope` is then measured against the new plan.
35. The question is stored in metadata and shown by `workgraph_status` (881-884). Cap the file list. There is no execution id for `workgraph_decision_id` (3186); a core-authored value is needed.

### Phase 4 (retained)

A. `parseCriteria` (`/Users/gjtorikian/Developer/pi-workgraph/src/criteria.ts`):

1. `undefined`, `""` and whitespace-only text all give `[]`. Strip `\r`, or a criteria string with Windows line endings keeps one on every item.
2. Strip first, then drop blanks: a line that is only a marker (`-`, `1.`, `[ ]`) is empty after stripping. Markers stack (`- [ ] text`, `1. [x] text`), and `[X]` is a checked box too.
3. Require whitespace after a marker, or content is eaten: `-1 is returned on error`, `1.5 s timeout`, `*args are forwarded`.
4. Past 30 lines the rest folds into C30. The spec does not say how the folded lines are joined; 40 lines must give exactly 30 items.
5. Ids are positional, so they are stable only because the source is the frozen string. `buildBar` stores `issue.acceptance_criteria` as it is (`src/check.ts:556-575`), and a restart rebuilds the same string from the `bar-frozen` event.

B. `evaluateCriteria` and the gate:

6. Precedence: any `unmet` is a `violation` even when other criteria are unanswered. `met` with whitespace-only evidence counts as unanswered. An answer for an id that does not exist is ignored.
7. Two answers for one id (C1 `met` and C1 `unmet`) are unspecified. Fail closed: the worst status wins.
8. Gate modes cross. The blocking branch is entered on `decideGate("review", ...)` alone (`src/coordinator.ts:4379`, `4396`). With `criteria-evidence` at `enforce` and `review` at `observe`, an unmet criterion would be recorded as blocked and then close. Enter the branch when either gate blocks.
9. A verdict with a reviewer blocker and an unanswered criterion matches two rows of the spec's table. Recommended: take the blocking path; the review after the revision answers the criteria. Retry the review only when no blocker remains.
10. Review `off` never produces a verdict, so the gate is never evaluated and an issue with criteria closes unanswered (`src/coordinator.ts:4082-4102`). See open decision 6.

C. The review retry:

11. The request literal is rebuilt every round (`src/coordinator.ts:4144-4172`), so the `feedback` naming the unanswered ids has to live in a variable declared beside `reviewRetries` (3951).
12. Every discarded round has already written its verdict comment and its gate record. Three rounds leave three verdict comments and three `criteria-evidence` records with `blocked: true`; `summarizeGates` still counts the issue once.
13. `<n>` in `criteria unanswered after <n> reviews`: the counter is shared with unparseable verdicts and workspace changes, so it counts discarded rounds of any kind. It is 3 in the plain case.
14. `verdictSummary` takes its label from the blocker count (209), so a verdict with no blocker and an unanswered criterion reads `pass ... criteria=1/2` while the review is not a pass.
15. A restart during judgment starts `judgeInner` again with `reviewRetries` at 0 and no feedback. A recheck in flight at the crash is simply requested again after a new review.

D. The citation check:

16. Line count: a ten-line file that ends in a newline splits into eleven parts. Line 11 must not resolve, which is the spec's own experiment. An empty file has no line 1.
17. `fileAt` runs `git show <tree>:<file>` (`src/snapshot.ts:270-289`). It returns a listing for a directory, so a citation of a directory would resolve. It returns `undefined` for an absolute path and for a `./` prefix. Normalize `./` and a path under the workspace root; treat anything else that fails as unresolved.
18. The `path:line` pattern in `evidence` must not match `http://host:8080`, `12:30`, or the column in `file.ts:12:5`. `a.ts:0` is not a line.
19. A malformed `citation` (`line: 0`, a string line) fails the whole verdict schema, which is a `verdict-invalid` round against the shared retry bound, not a downgrade.
20. The downgrade suffix is appended to `note`, and `capFinding` truncates `note` at 400 characters (129-133), so a long note loses the suffix. Leave room for it.

E. The recheck:

21. Number the surviving reviewer blockers once and use the same enumeration in the request and in `applyRecheck`. Two answers for one `n`: keep wins. An `n` out of range is ignored. Cap the list (`MAX_FINDINGS` is 50).
22. Set `run.executionId` and `run.reviewInFlight` for the recheck as the review does (`src/coordinator.ts:4173-4183`, `4220`). Otherwise teardown releases a run that has a live execution (5035-5044) and `inFlightCounts` under-counts the executor (1708-1723).
23. Accept timeout: the review path drops the whole run when the executor cannot be canceled (4189-4197). The recheck must not. The spec's experiment wants the blocker to stand and the revision to start; `publishCancel` and move on, as the critique does (2806-2812).
24. An accepted recheck that never completes waits forever: `awaitCompletion` has no bound unless given one (1615-1638). The spec gives none; `obtainCritique` passes one (2815-2831).
25. A recheck completion with a `decisionQuestion`, a non-success outcome or an `executionError` is a failed recheck: blockers stand. It is not `requestDecision` and not `escalateRun`. A fencing failure still drops the run (4221-4226).

F. The bridge and provenance:

26. A bridged recheck is a new launch with `context: "fresh"` (`src/adapters/pi-subagents.ts:875`). It remembers nothing of the review, so the task must carry each blocker's text and citation and the tree sentence.
27. Mark the run as a recheck in the request handler (840-880) and route its structured output to `recheck` in `emitCompleted` (650-653). Without that, every bridged recheck arrives as `verdict`, counts as an invalid payload, and no blocker is ever downgraded. Nothing fails.
28. The bridge rejects at capacity (`at-capacity`, 782-785), and the recheck goes to the reviewer without a new `selectExecutor`. A rejected recheck leaves blockers standing. Each blocking verdict also costs one more launch in the serial foreground queue.
29. A typed `provenance.context` is validated. A completion whose `context` is not a string fails `parseMessage` and is dropped whole (the phase 2 `workspace` case). In the bridge, report `run.params.context` so the field cannot drift from what was launched.
30. `msg.criteria` and `msg.recheck` arrive unvalidated in the bridge. Guard each as `artifacts` is guarded (351), and render nothing when the shape is wrong.

### Phase 3 (retained)

A. The runner (`/Users/gjtorikian/Developer/pi-workgraph/src/check.ts`):

1. Resolving only on `close` contradicts the spec's own experiment. A command that leaves a background child with inherited stdio (`sleep 30 &`) exits at once, but `close` waits for the pipes, so the run would sit until the timeout and report a timeout instead of a pass. Record the code and signal on `exit`, wait a short bounded time for `close`, then destroy the streams.
2. Settle exactly once across `error`, `exit`, `close` and the timeout. Under `shell: true` a command that does not exist is exit 127 (`exited 127`), not `could not start`. `could not start` needs a spawn failure, such as a working directory that does not exist.
3. The log-cap command (`yes` piped into `head -c 20000000`) exits 0, so `passed` is true. The spec's "true only for the first and the last" is wrong for it. Assert the 10 MB cap, the cut note and the sha256. Hash exactly the bytes written, note included.
4. On a timeout the exit also reports `SIGTERM`: the reason must be `timed out after Ns`, not `killed by SIGTERM`. `process.kill(-pid, ...)` throws `ESRCH` when the group is already gone. Clear the 5 s `SIGKILL` timer on settle, or each timeout case holds vitest open.
5. A detached child outlives Pi. Nothing stops a running check on `teardown` (4316), after a fencing loss in `beat` (4259-4285), or at process exit, and the timeout timer dies with the parent. `runCheck(spec, cwd, logPath)` has no cancel handle; give it an optional `AbortSignal` and abort from those sites.

B. Logs and the snapshot:

6. The issue id becomes a path component, and `workgraph_init` accepts any prefix, lowercased only (`src/store.ts:325`). Sanitize it the way `refComponent` does.
7. Compute the store directory from `run.cwd`, never from the workspace path: a bridge worktree has no `.workgraph/`. In central mode the directory is outside the repository, so nothing there can enter a snapshot.
8. A check that writes files git does not ignore (coverage, snapshots, caches) changes the tree. Stable output settles on the first retry, and the new tree, artifacts included, becomes the result the reviewer sees. Output that differs per run ends in `workspace keeps changing during the check`. `recheckWorkspace` returns `same` when the run has no bound tree.
9. `<n>` in `<store dir>/proof/<issue id>/<n>.log` is undefined. Recommended: the count of receipts already recorded for the issue plus one; the "remove anything at that path, then open with `wx`" rule covers a leftover file.
10. The check runs in `run.workspacePath ?? run.cwd`. Scrub the git redirect variables from its environment as `gitEnv` does (`src/snapshot.ts:67-94`), or a Pi started from a git hook points the check's own git calls at the wrong repository.

C. The gate in the judgment loop:

11. Place it after the tree-binding gate (3334-3356) and before the review-off branch (3392), so `review: off` work is still checked and no reviewer is selected for a failing tree. Record once per tree; the receipt cache must survive the loop's `continue`, or "exactly one receipt comment" fails.
12. "A tier that requires one" should mean medium or high, whatever the mode. Then observe at medium with no check records `unknown` with a would-block and continues, which keeps observe a mirror of enforce (`src/proof.ts:21-22`).
13. After `await ensureReceipt(...)`, re-check `box.closed` before writing anything. `teardown` releases a judging run that has no in-flight execution (4391-4399), so the check can finish on an issue this process no longer holds.
14. The revise path (3707-3789) is inline and built around a reviewer verdict: `summary`, `blocking`, `completion.executionId`. Extract it into one helper that both gates call, and hand `runRevision` a synthetic verdict holding the code-authored finding. No verdict record exists for that round, so `workgraph_last_verdict` reads `reject blocking=1 advisory=0: check`.
15. Two parks to expect. The same tree failing twice reuses the cached receipt, so the finding and the fingerprint repeat: reviewed work is promoted to planned (3712-3720) and planned work escalates. With only the in-session executor, a failed check moves to `revising` and parks there, because nothing offers the `revision` role (2779-2784), and it holds the checkout under the claim-wait rule (3999-4009).

D. One-shot, finalization, recovery:

16. In `finishOneshot` the check must run before `implementing -> verifying` (1390), so the failure branch (1348-1388) still leaves from `implementing`. That branch must also write the binding fields the transition would have written. The whole function runs with `state.active` set, so no new issue is claimed until the check ends (3834-3838).
17. `amendAfterFinalization` returns nothing and swallows git failures (1021-1026). Make it return the finalized tree, and run the re-check before `verifying -> accepted` (1438, 3225). `recheckWorkspace` compares against the result tree, so it does not fit this site.
18. Recovery needs the bar at all four `makeRun` sites (4670, 4687, 4728, 4772), including the terminal-during-downtime path that feeds `onCompleted` at 4692. `bar-frozen` goes through `recordLeaseEvent`, which never rejects (`src/audit.ts:54-62`): if that write was lost, re-adoption freezes a new bar from a store and config the implementer may have edited. Compare the rebuilt digest with `workgraph_bar_digest` and record `bar-changed` on a mismatch.
19. After a restart `ensureReceipt` must read the comment trail before running anything. A receipt for the same tree and command digest is reused whether it passed or failed.
20. Spec step 10, verified: one `setInterval` renews every run in `state.judged` and `state.active` (1186-1189, 4236-4291). `runCheck` is asynchronous, so the timer fires during a check and no timeout cap relative to `leaseTtlMs` is needed. A run is in one of those two lists at every site where a check runs. Only the synchronous git calls (20 s bound each) stall the loop.

E. The frozen bar:

21. Freeze the effective check (the issue's, else the repository default) with its resolved timeout, so a settings edit shows as a change. No canonical-JSON helper exists (`canonicalFindings` is findings only): the digest needs sorted keys and omitted `undefined`.
22. Record one `bar-changed` per distinct current digest. The loop runs once per review round, so a change that persists would otherwise write one event per round. One-shot work compares once, in `finishOneshot`.
23. Live reads to replace: `bindingModeOf` (644-648; used at 713, 1410, 1601, 4758), the loop head (3324-3329), independence (3627-3635), `maxRevisions` (3729-3741), criteria (3466-3467, 3782) and `effectiveRiskTier(issue)` (3462). `attemptOf` and `effectiveWorkflowClass(issue)` (3713, 3730) stay live: they are promotion state, not the bar.
24. A planned issue that parks for approval is released, so the approved-plan claim is a new claim with a new bar. Under `planApproval: "auto"` one bar covers planning through close.

F. Tools and records:

25. Guard order in approve: decision pending (489-495), then phase (496-502), then the check rule, then writes. Tests pin the first two messages (`test/judgment.test.ts:1078`, `test/migration.test.ts:333-335`, `src/tools.test.ts:405-407`).
26. On re-approval a stored `workgraph_check` satisfies the rule without a new parameter. A new `check` should clear a stored waiver and a new `checkWaiver` a stored check, by writing `""` in `approvalFields` (513-518) so both ride the guarded write.
27. Split creates children one at a time (414-445). Validate every approved child first, or a refusal on the third child leaves two created. An approved child with no `riskTier` stores none (`src/store.ts:885`) and is medium by policy, so it needs a check or a waiver.
28. A reviewer can forge `author: "code"`. Once the schema allows the field, `parseVerdict` returns the reviewer's object as sent (`src/verdict.ts:79`). Strip or overwrite `author` on every reviewer verdict: phase 4 exempts code-authored findings from the citation check and the recheck.
29. Trim the command and the waiver; whitespace-only is unset. Give both parameters `minLength: 1`. `true` is a valid command and must stay a string through the store (`MetadataValue` also admits booleans, `src/store.ts:704`).

### Phase 2 (retained)

A. Snapshot plumbing (`/Users/gjtorikian/Developer/pi-workgraph/src/snapshot.ts`):

1. `git rev-parse --git-path index` is relative to the cwd in a main checkout and absolute in a linked worktree. A repository with no commits and nothing staged has no index file, so skip the copy. Point `GIT_INDEX_FILE` at an absolute path.
2. What the tree contains. In repo mode `.workgraph/.gitignore` ignores only the database files (`src/store.ts:322`), so that `.gitignore` is itself an untracked file in every non-isolated tree. It is stable, so it appears in base and result alike. Submodules and nested repositories are recorded as one gitlink, so edits inside them never change the tree.
3. `changedFiles`: `--name-status -M` prints renames as `R087<TAB>old<TAB>new` (strip the score), can print `T` for a type change, which is outside the declared `A | M | D | R` union, and quotes non-ASCII paths unless `-z` or `-c core.quotePath=false` is used.
4. `fileAt` must not reuse the helper's `.trim()` (it changes file content). `execFileSync` has a 1 MiB default `maxBuffer`, so a large file throws and reads as `undefined`.
5. `proofRef`: workflow run ids contain a slash (`workgraph-run/<uuid>`, `src/types.ts:81-86`) and the spec never defines `<runKey>`. Reject or replace `..`, a leading `.`, a trailing `.lock`, `@{`, and whitespace. Do not create a ref that is also a directory prefix of another ref (`.../base` and `.../base/x` cannot coexist).

B. Snapshot environment:

6. The helper spreads `process.env`. If the suite or Pi runs under a git hook, inherited `GIT_DIR`, `GIT_WORK_TREE` or `GIT_INDEX_FILE` redirect every call away from `cwd`. Remove them from the child env.
7. The fixed author and committer identity must not contain a hosting-service name. The contract runs `grep -rniE "babysit|github|gitlab|bitbucket" src` (no match today); a `noreply` address at such a host fails it. Set both author and committer name and email, or `commit-tree` fails on a machine with no git identity.
8. A path of `""` makes `execFileSync` run in the process cwd, which snapshots the wrong repository. Give the schema `minLength: 1` (precedent: `sourceWorkflowRunId`, `src/protocol.ts:181`) and treat a non-absolute path as a git failure.
9. `execFileSync` blocks the event loop for up to 20 s per call, and one review iteration can call `treeOf` four times. No heartbeat fires while it runs. The spec accepts this; keep the calls out of retry loops.
10. A completion names the directory the core then writes objects and `refs/workgraph/*` into, and launches later roles in. An executor can name any repository on disk. This sits inside the README's acknowledged trust boundary; no validation exists today.

C. Protocol and adapters:

11. A typed `workspace` on `RunCompleted` turns a tolerated extra field into a validated one. A completion whose `workspace` has no string `path` now fails `parseMessage`, and the handler drops the whole message (`src/coordinator.ts:936-941`); the run then sits in `implementing` until its lease expires. The bridge's current shape (`repoPath`, `path`, `branch`, `baseRevision`) validates.
12. A bridged implementer in a directory that is not a git repository, or in a repository with no commits, is rejected by the adapter (`src/adapters/workspace.ts:39`, `75`), at every `tree-binding` mode including `off`. The claim is released and re-claimed on the next tick, so `executor-rejected` audit comments accumulate.
13. Keep `msg.workspace.sourceWorkflowRunId ?? msg.workflowRunId` (`src/adapters/pi-subagents.ts:785`) in the unconditional path. The follow-up test (`test/pi-subagents-adapter.test.ts:1472-1541`) reuses the original worktree through it.
14. A reviewer, revision or finalizer launched through `msg.workspace.path` has no manifest, so `run.workspace` is unset: its completion loses the `workspace` field and the path artifact (`src/adapters/pi-subagents.ts:611-612`, `686`). Decide whether a revision echoes `{ path }` back. When passing `cwd`, omit the `worktree` parameter entirely (comment at 833-834; asserted at `test/pi-subagents-adapter.test.ts:1179-1181`).
15. Add the reviewer sentence to `buildSubagentTask` only when `path`, `baseTree` and `tree` are all present. An unconditional line breaks the byte-for-byte pin at `test/pi-subagents-plan-critic.test.ts:423-449`.

D. Coordinator sequencing:

16. The spec puts the base snapshot in `dispatchImplementation` only. That function runs after a planner completes. Reviewed, one-shot and approved-plan claims send their implementer request from `tickInner` (`src/coordinator.ts:3407-3443`) and never call it. Both sites need the snapshot, or every in-session reviewed issue has no base. A failed snapshot must not abort the claim.
17. Which reader supplies the mode. The completion handler and `dispatchImplementation` use `heldConfig()`. Snapshot there, but decide, record and escalate the gate inside `judgeInner` after `currentConfig()` (2727). That keeps a broken policy parking the run in `judging`, which `test/gate-modes.test.ts:1243-1307` asserts, and matches where phase 3 evaluates its gate.
18. A `review-rejected` for "workspace changed during review" must not add the reviewer to `excluded` (the independence path does, at 2940). With one reviewer the run would escalate with "no independent reviewer-capable executor remained" (2772-2780) instead of reviewing again.
19. The second comparison (before the stamp) has no stated bound. Share the `reviewRetries` counter (2717, 2903, 2918) or the loop can spin. The tail is a separate function now, so the comparison and its `continue` belong in `judgeInner` before each `acceptAndClose` call (2749, 3089), and the stamp belongs inside `acceptAndClose` between 2632 and 2633. That function catches only `LifecycleError` (2645-2652).
20. The `run-completed` audit (1040-1056) is written before the handler branches on planner, decision question, execution error and one-shot. Take the result snapshot before it, for the implementer role only, so the event can carry `workspacePath` and `tree`.

E. One-shot, recovery and claims:

21. `finishOneshot` goes `implementing -> verifying` (866) with no `judging` phase, and has an inbox only when finalization is configured (881-889). "Escalates from judging" has no equivalent there; the escalation must expect `verifying`. One-shot work is low tier (observe by default), but a policy can set enforce at low.
22. Recovery step 2 ("send the run back through review") is implementable for `judging` runs only. `LEGAL` has no `verifying -> judging` edge (`src/lifecycle.ts:83`), `src/lifecycle.ts` is not in scope, and recovered `revising` and `verifying` runs are parked (4019-4056). The README says interrupted verification is never repeated (1126-1128).
23. Prefer the `tree` on the run's own `run-completed` event over `workgraph_result_tree`. The metadata key survives a re-claim, so after a crash it can hold the previous run's tree.
24. `state.judged` also holds one-shot runs during finalization (883) and recovered runs. A recovered run needs `workspacePath` from `workgraph_workspace_path`, or the claim-wait rule cannot see it. The post-planning dispatch (1392) selects an implementer with the lease already held, so there is no claim to skip there.
25. Workspace paths are compared as strings. On macOS a temp dir is `/var/...` while `git rev-parse --show-toplevel` returns `/private/var/...`. The in-session adapter reports `ctx.cwd`, which equals `run.cwd`; a path from another reporter may not.

F. Records:

26. The spec's `Stamp` requires `tree`, `baseTree` and `commit`, but none exists under `off` or under observe with an `unknown` result. See open decision 3.
27. Comments are append-only. "The stamp carries `finalizedTree`" can only be true if `latestStamp` folds later `stamp-amended` records into the stamp it returns.
28. `Stamp.gates` is "latest result per evaluated gate". Gate records are written fire-and-forget, so reading them back can miss one. Track results on the run in memory.
29. Pass `tree: run.resultTree` on the review gate record as well as on the verdict; the field is already there (`src/proof.ts:75-76`).
30. `src/proof.ts` already imports from `src/verdict.ts` (36). Define the stamp's write error in `src/proof.ts`; an import in the other direction is a cycle.

### Phase 1 (retained)

Gate and coordinator:

1. `review: off` cannot simply fall through: the pass tail uses `completion.executionId` (`src/coordinator.ts:2960`), `attempt` is computed after reviewer selection (2636), and `summary` comes from the verdict (2814). Hoist `attempt`, use `author.executionId`, and set the summary to `review off`.
2. `review: off` must skip the "no reviewer-capable executor, park in judging" exit (2614-2632); otherwise an `off` tier still parks when nothing offers the reviewer role.
3. Under `observe` with blocking findings the issue closes and `workgraph_last_verdict` still reads `reject blocking=N ...`; exactly one gate record with `wouldBlock: true`.
4. A revision loop writes one gate record per iteration (violation, then pass). "Latest record per gate" needs the last one; the report must decide whether an issue blocked in round 1 and passed in round 2 counts as blocked. The spec does not say.
5. Verdict write failure: `escalateRun` (2009-2066) also writes through `addComment` (`recordLeaseEvent`), so failure injection must match only the `workgraph-verdict` prefix or the escalation audit disappears too. `escalateRun` can itself return `false` (lifecycle or fencing loss).

Policy and config:

6. Inputs that must stay valid: `{}`, `{ medium: {} }`, `{ high: { maxRevisions: 1 } }` (`test/judgment.test.ts:642`), `{ medium: { requireAuthorIndependence: { model: true, provider: true } } }` (`test/finalization-config.test.ts:88-92`).
7. Inputs that must throw with the offending name: `null`, an array, a string, an unknown tier, an unknown knob, `gates` that is not an object, an unknown gate, an unknown mode, `gateMode` (own message), unparseable JSON. Value-type checks on `maxRevisions`, `requireAuthorIndependence`, and `escalate` are unspecified.
8. Unknown or missing risk tier resolves to medium for both the gate and the `Gates:` status line (legacy issues have no tier).
9. Settings carry `policy` as a JSON object, flags as a string; project-over-global precedence is unspecified (`settingsPlanApproval` uses `project ?? global`; `settingsExecutors` merges per key).
10. `decideGate`: `off` never blocks or would-blocks; `pass` and `not-applicable` never block; under `observe`, `wouldBlock` must mirror enforce exactly, so `("scope", "observe", "unknown")` is `false`.

Proof, store, tools, tests:

11. SQLite `LIKE` treats `_` and `%` in the prefix as wildcards and is ASCII case-insensitive; re-check with `startsWith` in JS. A matching comment with malformed JSON must be skipped, not thrown.
12. Status-output tests index lines relative to the plan-review header (`test/plan-critique.test.ts:460-478`, `test/pi-subagents-plan-critic.test.ts:736-748`); do not insert gate lines between `Plan awaiting your review` and the plan body.
13. Tools read policy through `resolveConfig(pi)` (flag, env, settings), not the coordinator harness's injected config; a test that wants non-default modes in the `Gates:` line must call `mock.setFlag("workgraph-policy", ...)`.
14. The invalid-policy tick test bypasses validation unless its `getConfig` calls `resolveConfig(asExtensionAPI(mock))`; then `coordinator.teardown()` in the test's `finally` throws at `src/coordinator.ts:3467` unless that site is guarded.
15. `makeHarness` merges shallowly (`{ ...CONFIG, ...overrides }`, e.g. `test/judgment.test.ts:114`), so a `policy` override replaces `PRE_PROOF_POLICY` wholesale; `test/judgment.test.ts:641-643` is the live case. It needs a per-tier, per-`gates` merge.

## Risks

### Phase 6

Fix first:

- **The `finalizer` role is welded to finalization in the bridge.** The role is offered only when `config.finalization` is set (`src/adapters/pi-subagents.ts` 872-874). A finalizer request without it is rejected as `finalization is disabled` (917-920). Its `timeoutMs` parameter is `finalization?.timeoutMs ?? 3_600_000` (1019-1024). A user who sets only `WORKGRAPH_OUTCOME` gets `unknown` on every close, with the reason `no executor can run a background outcome step`, and nothing looks broken. Fix: offer `finalizer` when either key is set, once; accept a request when the key for its kind is set (`outcome` for a background request, `finalization` otherwise); take the timeout from the same key. The coordinator's `finalize` already returns early without `config.finalization` (4447-4449), so the wider offer starts no finalization.
- **A background run in `runs` breaks the queue two ways.** It counts toward the four accepted runs (881, 933-936), so four pending steps reject every new request for up to two hours each. And `launchNext` (682-696) both reads it as the submitted foreground run and takes the first map entry to submit, which can be that same run. Fix: keep background runs in a map of their own, or exclude them at all four sites and pick the first run that is neither submitted nor background.

Open decisions, decide before coding (a recommended reading for each):

1. **How does the bridge decide `supportsBackground`?** By default it bridges any installed version (585-604), and the probe in tests returns `0.34.8`. Recommended: a constant list of verified `major.minor` lines beside `SUBAGENTS_SUPPORTED_VERSION_RANGE` (`src/protocol.ts` 442-443), matched against the probed version, and the offer sets the flag only on a match. From the read here, 0.41 qualifies on all three checks; the builder still has to do the spec's step for 0.34.8 and for the installed line.
2. **When is the launch tracked, and when is `pending` written?** The spec says on acceptance (edge case 16 is what that costs). Recommended: add the launch to `state.outcomes` before the request is emitted, keyed so a completion can be matched before the execution id is known; write `pending`, the deadline and the execution id on acceptance only when no outcome was recorded since the launch began.
3. **Where is the launch called from?** Recommended: at the end of `acceptAndClose`, after `dropJudgedRun` (4763), awaited (that chain already runs outside the latch); and for one-shot work from `onCompleted`'s tail behind a flag, not inside `finishOneshot` (edge cases 17 and 18).
4. **What makes an issue "gate-closed", and what about a close with no stamp?** The spec uses the stamp alone. Recommended: closed, with a stamp, and a `close_reason` that does not start with `override: `. With no stamp (both feeding gates `off`) launch nothing, and say in the README that an outcome needs `tree-binding` or `check` evaluated.
5. **Is an outcome tied to one close?** Recommended: yes. Store the stamp's `workflowRunId` on the record, have `latestOutcome` return only a record for the latest stamp's run, and add the four keys to the override release's list (`src/tools.ts` 723-728). Then a second close starts at `none`.

Open decisions, decide when you reach them:

6. **Where do `failed` and a missing `check` go in `byCheck`?** Recommended: a fourth key `failed`, and a stamp with no `check` counted under `none`.
7. **May a caller report `unknown`?** Recommended: no. The tool's schema takes the three values the report sentence names, and only the core writes `unknown`.
8. **What are `workgraph_scorecard`'s parameters, and what is a `ScorecardRow`?** The spec defines neither. Recommended: one optional `windowDays` (integer, minimum 1, default 7); a row is `{ issueId, title, closedAt, check, outcome?, fixRounds? }`.
9. **Which query feeds the scorecard?** The spec asks for "closed issues by a metadata key and value". Recommended: one store op that takes a key and a value over `status = 'closed'`; the pending sweep passes `workgraph_outcome_status` and `pending`, the scorecard passes `workgraph_phase` and `accepted`, then filters by `closed_at` and by `latestStamp`.
10. **Is a run accepted on `started` or on the receipt, and is anything canceled at the deadline?** Recommended: the receipt, as the spec says, with an error before it mapped to a rejection; at the deadline publish one `run:cancel` for the recorded execution as a courtesy and record `unknown` whatever the answer.

Handle during this phase:

- **The step can work in the user's checkout.** For work implemented in the chat session, `workspace.path` is the session's checkout (edge case 24). Nothing holds a claim there after the close. Name it in the README beside the role-sharing caveat.
- **Role sharing costs more than the model and skills.** The executor pin `executorByRole.finalizer`, the route `routes.<class>.finalizer` and the fake's `finalizer` script cursor are shared too.
- **Do not add a field to `ReconcileReport`.** `test/recovery.test.ts:666-671` compares the whole object.
- **Keep the status line conditional.** Print `Outcome:` in `workgraph_status` only when a record or a pending step exists, below the gate results (after line 935). Status tests index lines from the plan-review header.
- **Stale wording to fix while in these files**: the bridge's queue comments (144, 679-681), the `inFlightCounts` doc (`src/coordinator.ts` 2305-2311), the config module doc (`src/config.ts` 7-12), the fake upstream's header (`test/helpers/fake-subagents.ts` 1-22), and README 417, 533, 1617-1618 and 1656.

Decision log versus observed code:

- **"The outcome step reuses the existing finalizer role with a background flag"** (rejected: a new role; stated cost: the finalizer's model and skills apply to both). The premise holds: the role list is repeated in nine places (`src/protocol.ts` 92-100; `src/config.ts` 41-50, 463-471, 501-509; `src/settings.ts` 223-231; `src/tiers.ts` 24-32; the bridge's `ROLE_MAP` 113-122 and `PI_SUBAGENTS_ROLES` 124-130; `src/adapters/in-session.ts:75`). The cost is larger than stated: the bridge offers, accepts and times the role by `config.finalization`, which the spec does not address (first item above).
- **"The outcome step is launched in the executor's background mode"** (rejected: the foreground queue, which a waiting step would hold). The premise holds: `launchNext` is serial. Two facts narrow it. The bridge's verified line is 0.34.8 (`UPSTREAM_EVENTS` comment, 78-82) while the contract cites 0.89.1's documentation; neither is on this machine, and the two files the spec says to read exist in neither local copy. And the completion event reaches only the session that launched the run, so a restart always ends at the deadline.
- **"The automatic outcome step stays in the Full tier ... background launch removes the capacity cost."** Only if background runs are kept out of the bridge's count of four. As the bridge counts today, they are not.
- **"The babysit-style step runs after close"** (rejected: inside finalization, which would hold the lease). Holds: `finalize` awaits its completion with the lease held (4565-4569). Unstated: after the close, the claim-wait rule no longer covers the issue's workspace.
- **"All new state lives in scalar metadata keys and comments."** Holds: four scalar keys and one marker; the new query reads the existing `status`, `closed_at` and `metadata` columns, and `SCHEMA_VERSION` stays 1 (`src/store.ts:60`).
- **"It reports through the outcome tool, which the child already has"** (Technical Approach). Holds: `registerWorkgraphTools` runs before the child-process return (`src/index.ts` 40-44, pinned by `test/finalization-config.test.ts` 9-20). A bridge worktree sits under `<repo>/.git/workgraph/runs/<key>/checkout` (`src/adapters/workspace.ts` 46-48), so `findWorkspaceRoot` walks up to the main checkout's store. It depends on the child profile loading this extension.
- **"Naming any skill in source or defaults is out of scope."** Holds at baseline: the grep exits 0 at `0ade818`. It reads comments too.

Watch, lower urgency:

- Baseline: `tsc --noEmit` exits 0 at `0ade818`. `npm test` was not run by this scout.
- Upstream posts an async completion to the launching session and carries a `triggerTurn` flag (`result-watcher.ts`, 0.41.0). A step's end may show as a notice in the user's chat. Check it in the verification step and say so in the README.
- The tool can be called by the session's own model, which can grade a close `clean`. This is inside the README's trust boundary; the record keeps the actor.
- Once `background` is in `RunRequest` it is validated: a value that is not a boolean drops the whole request in both adapters, and the core sees an accept timeout.
- The step extends the life of a retained worktree; the adapter already never removes one.

### Phase 5 (retained)

Fix first:

- **Twelve existing cases flip from a revision to an escalation.** The spec's base rule: when the change's check fails and the base's fails too, escalate with `the check already fails on the base tree`. Every failing-check fixture uses a command that fails on any tree (`exit 1`, `sleep 30`, `kill -9 $$`) or tests for a file the base never had (`test -f fixed.txt`), so the base fails too. Nine cases in `test/proof-check.test.ts` (the six at 520-597, 679, 763, 1072), two in `test/check-waiver.test.ts` (905, 1036) and one in `test/blocker-recheck.test.ts` (880) expect `revising` or a revision request and would get `escalated`. Three of those suites are contract criteria. Fix the fixtures, not the gates: make each command pass on the base and fail on the change. The implementers already write `feature.txt` or `ten.txt`, so `echo boom; test ! -f feature.txt`, `test -f feature.txt && sleep 30; true`, `test -f feature.txt && kill -9 $$; true` and `test ! -f ten.txt || test -f fixed.txt` do it. The marks counter at 763 also counts the base run. Where a test is not about the revision path (`test/check-waiver.test.ts` 905 and 1036), expecting `escalated` is the smaller edit.

Open decisions, decide before coding (a recommended reading for each):

1. **Are `check.setup`, `check.testGlobs` and the plan's targets frozen at claim?** The spec reads all three live. Settings are re-read from a file in the checkout on every lookup, so an implementer could set `testGlobs` to match nothing or `setup` to `exit 1` and turn two guards into `pass` or `unknown`; it could also append a `workgraph-plan` comment, and `latestPlan` returns the newest. Recommended: yes. Optional `setup` and `testGlobs` on `Bar`, omitted when unset so existing digests do not move, read back by `parseBar`; the plan's path targets kept on the run from the `approvedPlan` the claim already loads (5041-5044), and re-read in recovery beside `makeRun`.
2. **Where do `baseReceipt` and `unprovenTests` live?** Both need the store's log path, an abort handle in `checksInFlight`, and `stillHeld`, which are coordinator closure state. Recommended: pure helpers in `src/guards.ts` and `src/check.ts`, and the two orchestrating functions as closures beside `ensureReceipt`, or module functions that take those three as arguments.
3. **How is the base receipt recorded?** The spec says "a receipt comment on the issue". Under the existing marker it joins `listReceipts`, renumbers logs, and collides with the result's receipt when the trees are equal. Recommended: a marker of its own (`workgraph-proof base-receipt `), looked up by tree and digests across runs, written without blocking: a guard's `unknown` never blocks, so a lost write should not escalate.
4. **Where does the base rule apply?** `evaluateCheck` serves the judgment loop and `finishOneshot` (1887). Recommended: the judgment loop's violation branch only (4256-4275), and only under enforce. A failed one-shot is promoted to reviewed and meets the rule on its next claim, and `test/proof-check.test.ts:807-860` stays as it is.
5. **How is a guard question recognized, and who is `<actor>`?** Recommended: a core-written key naming the gate or gates (for example `workgraph_decision_gate`), written empty by every executor question and cleared when answered, plus the answering actor stored with the allowance in the same `setMetadata` call. Read `workgraph_guard_allowed` from `run.issue.metadata`, the claim-time copy: the allowance is always written between claims.

Open decisions, decide when you reach them:

6. **Do the guards run with `review` at `off`, and for one-shot work?** The spec names `judgeInner` only. Recommended: before the review-off branch (4368), as the check is; one-shot work is not guarded, and the README says so. Then `test/proof-binding.test.ts:1105` gains three entries and the one-shot stamps (`test/proof-binding.test.ts:1326`, `test/proof-check.test.ts:887-890`) do not.
7. **What do the guards record with no tree?** With `tree-binding` at `off`, or `unknown` under observe, there is nothing to diff. Recommended: `unknown` for each, with a reason naming the missing tree. Cost: `test/proof-binding.test.ts:715-720` and `861-864`, and `test/proof-check.test.ts:1265-1269`.
8. **Is an auto-accepted plan "approved"?** Under `planApproval: "auto"` the flag is never set (`src/coordinator.ts:2398-2447`). Recommended: `scope` is `not-applicable` there, as the decision log's "approved at the plan gate" reads. The one shipped-default planned fixture (`test/proof-check.test.ts:528`) is on `auto` and has no targets.
9. **How does `workgraph_gates` show unknowns?** Recommended: append `, N unknown (ids)` only when N is above zero, the way waived work is appended (`src/tools.ts:180-185`), so every pinned line keeps its text.
10. **Which report does `unproven-tests` give when the base passed and the test-file run could not finish?** Recommended: `unknown` (edge case 21).

Handle during this phase:

- **A missing setup command reads as a red base.** A fresh worktree has no installed dependencies. In a repository whose check needs them and has no `check.setup`, the base check fails, so every failed check on a change escalates as "already fails on the base tree" and the phase 3 revision loop never starts. The spec's failure table covers this only for `unproven-tests`. Put the hint in the escalation reason and in the README.
- **Eleven exact assertions gain three entries.** In write order the records become `tree-binding`, `check`, `weakened-tests`, `scope`, `unproven-tests`, `criteria-evidence`, `review`. In the existing suites the values are `pass`, `not-applicable`, `not-applicable`: no fixture writes a test file and none has an approved plan.
- **`testGlobs` is validated in `src/check.ts`.** `validateCheckSettings` throws on any key it does not list, so a settings-only edit makes `testGlobs` an error that stops dispatch.
- **Two functions disagree with their own rules.** `scopeGuard`'s `manifestChanged: boolean` against "a manifest in the same directory" (edge case 13), and "setup plus two check runs" against two worktrees (edge case 25).
- **Stale wording to fix while in these files**: `src/policy.ts:11-19`, `src/check.ts:374-376`, `src/config.ts:136-143`, `src/settings.ts:19,61-62`, `src/plan.ts:32-35`, `src/types.ts:391-394,400`, the coordinator header (48-84), and README 486-489, 691-692, 943-948 and 1405-1406.

Decision log versus observed code:

- **"The whole bar is frozen at claim ... Settings are re-read from a file inside the checkout on every lookup."** The premise holds (`src/settings.ts:26-27`). The spec contradicts the decision: it adds three inputs a run is judged against and freezes none (open decision 1). `Bar` today holds the tier, the policy, the criteria and the check or waiver (`src/check.ts:546-553`).
- **"The base tree's check result is cached per tree."** `receiptFor` is scoped to one run on purpose, so a new claim checks for itself (`src/proof.ts:663-668`). A per-tree base result needs a different lookup; reusing `receiptFor` gives per-run caching, and the base check runs again on every re-claim.
- **"The scope guard reads the path-like targets of the plan approved at the plan gate."** Holds, with three narrowings. Re-approval clears the approval (`src/tools.ts:574`), so planned work re-plans after a guard decision. `planApproval: "auto"` has no plan gate. And three places state that targets are never enforced (`src/plan.ts:32-35`, `src/types.ts:400`, `README.md:1405-1406`).
- **"A guard violation gets one revision round ... then parks for a human decision."** Holds against the code: the bound is one comparison (`src/coordinator.ts:3374`) and the decision flow exists. Unstated: the round needs a revision-capable executor, and the human's `allow` is typed by whatever calls the tool, which can be the session's own model.
- **"A diff guard that cannot determine an answer records unknown and does not block."** Already true in code: `PROOF_GATES` excludes the three guards (`src/proof.ts:90-95`), pinned at `test/gate-modes.test.ts:572-580`. The base rule is the exception in effect: there, a base that fails for want of setup does stop work.
- **"Unproven tests are detected by running the check on the base with only the test-file changes applied"** and **"Every new gate enforces by default at medium and high risk"**. Both hold (`runCheck` takes a directory and never reads the command; `src/policy.ts:96-131`). The cost of the second is that all three guards go live for every `shippedConfig` suite at once.
- **"Criteria include cases that run with no gate configuration on a git-backed scratch"** (rejected: suites that all set gates explicitly). The quick repair for the twelve flipped cases is a gate set to `off` or `observe`. That is the rejected alternative. Repair the fixtures.

Watch, lower urgency:

- Baseline: `tsc --noEmit` exits 0 at `987ce3c`. `npm test` was not run by this scout.
- `workgraph_guard_rounds` and `workgraph_guard_allowed` live in the store, inside the checkout in the default layout, where an agent with a shell can write them. This is inside the README's stated trust boundary.
- Only an override release clears the two keys. A re-approval after an unrelated escalation keeps the spent round, so the next violation of that gate parks at once.
- The allowance covers the gate for the whole issue. The spec names this; the gate record still lists the files each time, so keep the files in the `pass` record's reason.
- A reason is capped at 400 characters (`src/proof.ts:78,132-138`) and a finding's `evidence` at 400 (`src/verdict.ts:195-215`). A long file list is cut in both.
- A process killed mid-run leaves a worktree entry; `git worktree prune` clears it. The worktree check is POSIX only, like the runner.

### Phase 4 (retained)

Fix first:

- **Nine existing cases flip from a revision to a close.** The citation check has no gate mode. Every reviewer blocker in the suites is `{ criterion, severity: "blocking", note: "does not hold" }` with no `citation` and no `evidence` (`test/gate-modes.test.ts:99-103`, `test/proof-binding.test.ts:87-91`). On a git-backed scratch the tree is bound, so the blocker becomes advisory and the review gate passes. Seven cases in `test/gate-modes.test.ts` (733, 773, 898, 931, 959, 1041, 1086) and two in `test/proof-binding.test.ts` (1443, 1453) then fail, and both suites are contract criteria. Fix the fixtures, not the gates: have the implementer's `onRequest` write a file, give the blocker `citation: { path, line: 1 }`, and add `recheck: { answers: [{ n: 1, decision: "keep", reason: "..." }] }` to the reviewer script. A reviewer array needs a recheck entry after each blocking entry (`test/gate-modes.test.ts:970-973`), because the recheck consumes the next one. Suites on `preProofConfig` have no tree, so the citation check is skipped there.

Open decisions, decide before coding (a recommended reading for each):

1. **Do findings synthesized from an unmet criterion go through the citation check and the recheck?** Step 5 appends them "before the citation step" with `author: "reviewer"`. They have no citation, so `checkCitations` downgrades them whenever a tree is bound, and the spec's fourth experiment (C2 `unmet` goes to `revising`) cannot pass on `makeScratchRepo()`. The Failure Modes table says unmet criteria "need no citation". Recommended: run the citation check and the recheck over the reviewer's reported blockers only, then add the synthesized findings. Keep `author: "reviewer"` as the gate table says.
2. **Does the recheck run when there is no tree?** The spec skips only the citation check without a tree; step 2 sends the recheck whenever a reviewer blocker remains, and contract goal 6 has no exception. Recommended: yes. Cost on `preProofConfig` suites: `test/judgment.test.ts:1040-1044` needs a second `reviewer` in its role sequence, and the reviewer arrays at 600-603 and 650-653 keep passing only because a verdict-shaped answer to a recheck fails safe and an exhausted array repeats its last entry. Add recheck entries there so the behavior is deliberate.
3. **Is `not-applicable` recorded?** The spec's key scenario names `criteria-evidence: not-applicable`, and the check gate records the same result (`src/coordinator.ts:1343-1349`). Recommended: record it and `noteGate` it. Cost: the exact assertions listed under Dependencies items 2 to 5 gain one entry.
4. **Is the `workgraph-verdict recheck` comment durable?** A downgrade lets work close, and contract goal 8 gives the verdict record no mode. Recommended: when the recheck or the citation check downgraded anything, the write rejects like `recordVerdict` and the run escalates. Write the comment for a citation downgrade too: otherwise the first verdict comment shows a blocker, the `review` gate record says `pass`, and nothing on the trail says why.
5. **Where are the criteria answers persisted?** `recordVerdict` writes `details`, `summary` and `findings` only (`src/verdict.ts:231-238`). Recommended: add the answers to the payload, capped at `MAX_CRITERIA` with evidence truncated at `MAX_EVIDENCE_CHARS`. Without it the evidence a close rests on is on no record.

Open decisions, decide when you reach them:

6. **What does the gate do when `review` is `off`?** No verdict exists. Recommended: not evaluated, as the spec's step 5 places it after the verdict; say so in the README. The stamps of review-off closes then stay as they are (`test/proof-check.test.ts:882-885`, `test/proof-binding.test.ts:1083`).
7. **Does the `review` gate's result count findings synthesized from criteria?** Recommended: no. Each gate records its own violation, so the gate report names the gate that produced the block (contract criterion 34's wording).
8. **Is the recheck completion checked for independence?** The spec names only the fencing check. A downgrade favors the author, and nothing stops the executor from answering with the author's model. Recommended: run `checkIndependence` on it and treat a failure as a failed recheck.
9. **Does `citation` enter the failure fingerprint?** `failureFingerprint` lists its fields (`src/verdict.ts:186-193`). Recommended: leave it out, so the same complaint on the same tree is a repeat even when the reviewer cites another line.
10. **What is the fake's "per-request verdict sequence"?** Arrays consumed in request order already exist (`test/helpers/fake-executor.ts:181-190`). Recommended: add only `recheck` to `RoleScript`, `CompleteOverrides` and `buildCompletion`.

Handle during this phase:

- **Two prompt pins.** `test/pi-subagents-plan-critic.test.ts:423-449` pins the reviewer task byte for byte, for a request with no `criteria` field and no trees. Add the numbered list and the answer sentence only when `criteria` is a non-empty array, and the citation sentence inside the existing tree block (345-350): the citation check only runs with a tree. Both pins then hold. The tree sentence must stay one unchanged line (`test/pi-subagents-adapter.test.ts:1347`).
- **Everything new goes after `recordVerdict`.** The spec calls the first comment "the first reply", and `test/verdict-durability.test.ts:225` expects exactly one reviewer request when that write fails.
- **The summary and the revision must use the processed verdict.** `summary` is computed at 4370 from the raw verdict and feeds the gate reason, `workgraph_last_verdict` and `reviseAfterBlock`. After a downgrade it would read `reject blocking=1` on a passing gate, and the revisor's `priorFindings` would still show the downgraded finding as blocking.
- **Keep `verdictSummary` byte-stable for issues without criteria.** Append `criteria=<met>/<total>` after the two counts and only when the issue has criteria. Seven places pin the current string (Dependencies, consumers part 1).
- **`workgraph_status` placement.** Put the context on or directly under the `Last verdict:` line (860-861). It is below the plan block, so the line-relative status tests are unaffected.

Decision log versus observed code:

- **"A blocking finding needs a code-checked file and line citation and then one reviewer recheck."** The premise holds, but two facts narrow it. The only reviewer-capable adapter launches every run fresh (`src/adapters/pi-subagents.ts:875`), so the recheck is a second launch of the same profile with no memory of the review, not the reviewer taking a second look; the spec's failure-mode row says "same model, same context". And no fixture in the repository cites anything, which is the nine flipped cases.
- **"Fresh-context independence ships as recorded provenance ... The only reviewer-capable adapter launches every review fresh."** Holds: `context: "fresh"` is unconditional for every bridged role (875), and the in-session adapter offers only planner and implementer (`src/adapters/in-session.ts:75`). The value is the adapter's own report, inside the README's trust boundary.
- **"Acceptance criteria stay one stored string that code splits into numbered lines."** Holds: `acceptance_criteria` is one text column (`src/store.ts:430`), `Bar.criteria` is a string (`src/check.ts:550`), and every request already sends the frozen one.
- **"The review, tree-binding, check and criteria-evidence gates block on unknown under enforce."** Holds in code (`src/proof.ts:90-95`, pinned at `test/gate-modes.test.ts:515`). The spec softens `unknown` to a bounded retry before escalation, which still blocks.
- **"Criteria include cases that run with no gate configuration on a git-backed scratch"** (rejected: suites that all set gates explicitly). The quick repair for the flipped cases and for the two `test/check-waiver.test.ts` cases is to switch a gate off or move the suite to `preProofConfig`. That is the rejected alternative. Repair the fixtures.

Watch, lower urgency:

- Baseline is unverified: `npm run typecheck` and `npm test` were not run on `ideation/proof-of-success` at `accaf34`.
- The recheck request bypasses `selectExecutor`, so an executor pin or a capacity limit is not consulted again (edge case 28).
- A criteria gate record is written before the recheck. If the workspace changes during the recheck the round is discarded, but that record stays, naming the old tree.
- Evidence is checked for non-empty only. The spec names this; say it in the README.
- Stale wording to fix while in these files: `src/policy.ts:11-17` ("Three have an evaluation today"), `README.md:481-484`, the module comment of `src/verdict.ts` (1-26), the comment above the verdict shapes in `src/types.ts` (306-311), and the bridge comments on the verdict transport (`src/adapters/pi-subagents.ts:646-649`).

### Phase 3 (retained)

Fix first:

- **Check logs enter the snapshot.** The spec says the store directory "ships its own `.gitignore`, so logs never enter a snapshot". That file ignores only the database: its content is `workgraph.db` and `workgraph.db-*` (`/Users/gjtorikian/Developer/pi-workgraph/src/store.ts:322`). `treeOf` runs `git add -A` (`/Users/gjtorikian/Developer/pi-workgraph/src/snapshot.ts:148`), so `.workgraph/proof/<issue>/<n>.log` is a new untracked file in the tree. In repo mode with the work in the session's checkout, which is also what `makeScratchRepo()` builds, every check changes the tree it just checked. Spec step 3 then retries twice, writing a new log each time, and escalates with `workspace keeps changing during the check`. Fix: when the log helper creates `proof/`, write `proof/.gitignore` containing `*`. That file ignores itself too. Changing the init-time `.gitignore` alone is not enough, because `initWorkspaceSync` returns early for an existing workspace (311-315) and never rewrites it.

Open decisions, decide before coding (a recommended reading for each):

1. **Does an invalid policy mid-run stop judgment, now that the bar is frozen?** Recommended: yes. Keep `currentConfig()` at the top of each `judgeInner` round and take every decision from `run.bar`. That keeps `test/gate-modes.test.ts:1282-1347` and README lines 510-512 true. Reading the loop through `heldConfig()` would let judgment finish on the frozen bar and break that test.
2. **What does the gate do with a check command and no result tree?** This happens with `tree-binding` set to `off`, with observe and an `unknown` binding, and outside git. `ensureReceipt(run, tree)` needs a tree, and contract goal 3 says every receipt names one. Recommended: `unknown`, with a reason that names the missing tree. The consequence to document: a check needs `tree-binding` at observe or enforce in a git repository.
3. **Is the receipt write durable?** The spec does not say. Contract goal 1 rests a close on a core-written receipt. Recommended: `recordReceipt` rejects with a named error, as `recordStamp` does, and the caller escalates.
4. **Which wins: an issue waiver or a repository default? A new parameter or a stored value?** Recommended: a waiver on the issue wins over the repository default, since it is how one issue opts out; `check` and `checkWaiver` in one call is the error the spec names; a new parameter clears the other stored key (edge case 26).
5. **What happens to an invalid `workgraph.check` block?** Settings drop bad values with a log line; `policy` is the one key that throws. A dropped default removes the only gate that enforces at low risk, without a word. Recommended: carry the block through raw, validate it in `resolveConfig`, and throw a named error there. The coordinator and the tools already turn a throwing `resolveConfig` into "no dispatch, message logged once".

Open decisions, decide when you reach them:

6. **Is a stamp written when `tree-binding` is `off`?** Phase 2 writes none. A waived close then has nowhere to say `waived`. Recommended: write the stamp when either `tree-binding` or `check` was evaluated, with the tree fields omitted. Suites on `preProofConfig` have both off, so their trails stay as they are.
7. **What is the stamp's `check` value when a failing check closes under observe?** The spec lists `passed`, `waived` and `none`. `none` would say no check ran. Recommended: a fourth value, `failed`.
8. **Does a split child inherit the parent's check or waiver?** The spec is silent. Recommended: no; the child takes its own parameters or the repository default.
9. **How does `workgraph_gates` show waived work?** Recommended: append `, N waived (ids)` to a gate's line only when N is above zero, so lines for gates with no waiver keep their current text.

Handle during this phase:

- **The runner experiment contradicts the runner steps in three places** (edge cases 1, 2 and 3): `close`-only resolution against the background-child case, a missing command against `could not start`, and the log-cap case against "passed only for the first and the last".
- **A failed re-check after finalization escalates from `verifying`.** Finalization's external effects have already happened by then. Phase 2 wrote the opposite in three places: `src/coordinator.ts:1001-1006`, `src/proof.ts:352-357` and README lines 606-609 all say the amendment never blocks. Reword all three, and say in the escalation reason that finalization already ran.
- **Two documents lead a model straight into the refusal.** The `workgraph_init` guideline (`src/tools.ts:909`) and the README Quickstart (92-94) both describe creating approved work with no check. Both should name `check`, and neither should suggest a waiver.
- **`workgraph_status` placement.** Put the `Check:` line next to `Acceptance:` (735-737), above the plan block. Status tests index lines relative to the plan-review header (phase 1 edge case 12). Show the effective check, and say when it is the repository default.
- **The refactor of the revise path touches the most-tested 80 lines in the file** (3707-3789). `npm test -- test/judgment.test.ts` and `npm test -- test/gate-modes.test.ts` are the regressions to run after it.

Decision log versus observed code, where they pull apart:

- **"The whole bar is frozen at claim ... Settings are re-read from a file inside the checkout on every lookup."** The premise holds (`src/settings.ts:25-27`, `158-169`; `src/index.ts:118-123`). Two pieces of evidence narrow it. First, `run.issue` is never reassigned after the claim (no assignment exists in `src/coordinator.ts`), so six of the eight request sites already send claim-time criteria and tier; only `judgeInner` re-reads the issue (3325). Second, in repo mode the record of the frozen bar is itself inside the checkout: the `bar-frozen` comment and `workgraph_bar_digest` live in `.workgraph/workgraph.db`. An implementer with a shell can edit both. That is inside the README's stated trust boundary, but the freeze does not move the bar out of reach.
- **"The close stamp is written before finalization; a tree changed by finalization is recorded on the stamp and re-checked"** (rejected: blocking the close whenever the tree differs, because finalization's effects would be stranded). Spec step 8 does block the close when the re-check fails. It is narrower than the rejected alternative, so it is not a contradiction, but it has the cost the decision's own reason names.
- **"Criteria include cases that run with no gate configuration on a git-backed scratch"** (rejected: suites that all set gates explicitly). The four suites on shipped defaults have no check on their medium issues. The quickest repair, `gates.check: "off"`, is the rejected alternative. Supply a check or a waiver in the fixtures instead.
- **"Medium- or high-risk work with no check can be approved only with an explicit waiver reason."** Two paths reach the pool without the tool-level rule: an approved split child with no `riskTier` (medium by policy, `src/store.ts:885`) and a legacy compat claim (3865-3876). The spec covers both at judgment with `unknown`; the split one also needs the rule at creation (edge case 27).

Decision log entries that hold:

- **"The check runner spawns its own process"** (rejected: `pi.exec`, which reports exit code 0 for a child killed by a signal). Confirmed at `node_modules/@earendil-works/pi-coding-agent/dist/core/exec.js:63` (`code: code ?? 0`); the test mock mirrors it (`test/helpers/mock-pi.ts:177-183`).
- **"The core itself runs the check command and writes the receipt."** Nothing in `src` spawns a process today except git (`src/snapshot.ts:114`, `src/adapters/workspace.ts:20`), and no test pins that. README lines 887-889 ("the core never executes model work itself") stay true.
- **"Check enforces at every tier, and the other six gates observe at low risk."** Already in `src/policy.ts:109-128`. The cost is that the gate goes live for every shipped-default suite at once.
- **"The check command, waiver and all new state live in scalar metadata keys and comments."** Holds: `MetadataValue` is scalar (`src/store.ts:704`), the schema has no migration, and `CreateIssueInput.metadata` already exists.

Watch, lower urgency:

- Baseline is unverified: `npm run typecheck` and `npm test` were not run on `ideation/proof-of-success` at `865ae83`.
- The `check` parameter is a shell command the core will run, and a model can set it. The spec's failure table names an invented waiver, not an invented command. Say in the tool descriptions that the command comes from the human.
- `process.kill(-pid)` and the `sh` test commands are POSIX only. The package declares no platform; `shell: true` picks `cmd.exe` on Windows.
- A one-shot check delays the next claim by up to the check timeout (edge case 16). Reviewed work does not: the run has left `state.active` before `judge` starts.
- Stale wording to fix while in these files: `src/policy.ts:11-13` ("Two have an evaluation today"), README 466-469, `src/coordinator.ts:586-593` (what `heldConfig()` reads of the policy), `src/store.ts:126` and `305` (what the store's `.gitignore` covers).

### Phase 2 (retained)

Open decisions the spec does not settle (a recommended reading for each):

1. **Does the claim-wait rule apply when `tree-binding` is `off`?** The decision log states the rule with no condition, so read it as unconditional and update `test/coordinator.test.ts:948-998`. Gating the rule on the mode would keep that test, but it is not what the log says.
2. **What is the base for an isolated executor that reports no `baseRevision`?** The protocol makes the field optional and the spec gives no fallback. Record `unknown` with a reason that names the missing base. The default fake is isolated and reports nothing (`test/helpers/fake-executor.ts:234`, `172-211`), so every shipped-default test needs a fake that reports `workspace`. Do not switch those fakes to `isolation: "none"`: the multi-issue cases (`test/gate-modes.test.ts:865`, `898`, `1003`, `1045`) would then hit the claim-wait rule.
3. **Is a stamp written when there is no tree?** Recommended: none when the mode is `off` (nothing was evaluated, and the roughly twenty `preProofConfig` suites keep their comment trails unchanged), and a stamp with the tree fields omitted under observe with `unknown`, which means making those fields optional in the type.

Handle during this phase:

- **The spec's base-snapshot step names the wrong single site.** See edge case 16. Followed literally, in-session reviewed work gets no base and escalates under default policy. The spec's experiment (d) would catch it late.
- **The bridge cannot reach `tree-binding: unknown`.** The spec's Error Handling table says a non-git workspace yields `unknown`, with observe continuing. Through the bridge the implementer is rejected first (edge case 12), so the issue cycles between claim and reject and never reaches the gate. Either document it in the README Requirements or have the adapter fall back when the request's `repoPath` is not a repository; the spec chooses neither.
- **Experiment (b) has no seam.** "A file is edited after the verdict (hook on the transition, or a direct write between settle calls)": no transition hook exists, and the judgment loop runs from the review completion to the close inside one `flushEvents()`, with only store writes between the two comparisons. A `TEST SEAM` field on `CoordinatorDeps`, following `planCritiqueWaitMs` (`src/coordinator.ts:219-224`), is the precedent.
- **The restart experiment cannot use a real teardown.** The spec says "tear the coordinator down, start a new one". A teardown releases a run parked in `judging` (3694-3737; asserted at `test/recovery.test.ts:919-943`), after which reconciliation finds nothing to adopt (`src/recovery.ts:80-87`). Use the crash pattern at `test/recovery.test.ts:534-601`. A stalled review on a fake without cancellation support is abandoned with its lease intact, which also works.
- **The stamp shares the gate records' prefix.** Any test that fails writes under `workgraph-proof` now also fails the stamp, which blocks the close (`test/gate-modes.test.ts:968-995`).

Decision log versus observed code:

- **"While an issue is in judging or verifying, no new issue is claimed into the same non-isolated workspace"** (stated cost: review happens one issue at a time). Contradicting evidence: `test/coordinator.test.ts:948-998` pins two in-session issues reaching `judging` together. The cost is also larger than stated: the in-session adapter offers only planner and implementer (`src/adapters/in-session.ts:75`), and a run with no reviewer parks in `judging` indefinitely (`src/coordinator.ts:2771-2788`), so an in-session-only setup handles one issue and then stops until an override. The rule also holds only for runs the current process supervises: a graceful shutdown releases a parked run but leaves its phase at `judging`, and nothing re-adopts it.
- **"Criteria include cases that run with no gate configuration on a git-backed scratch"** (rejected: suites that all set gates explicitly). Contradicting evidence: the two existing no-configuration suites run on a non-git scratch (`makeScratchGraph` in `test/gate-modes.test.ts` and `test/verdict-durability.test.ts`). Pinning `tree-binding` to `off` in them would be the rejected alternative, so they have to move to `makeScratchRepo()`.
- **"The bridge creates a workgraph-owned worktree for its own implementers whether or not finalization is configured"**. The premise holds (`src/adapters/pi-subagents.ts:774-793`, `835-837`). Two consequences are unstated: a bridged implementer now requires a git repository with at least one commit at every gate mode, and the spec's change to `src/adapters/workspace.ts` is already in place.
- **"Uncommitted work is snapshotted ... under a private ref"**. Holds: nothing in `src` commits, and `src/adapters/workspace.ts` is the only git caller today.
- **"The close stamp is written before finalization"**, **"a diff guard that cannot determine an answer records unknown"**, and **"all new state lives in scalar metadata keys and comments"**. All three hold against the code (`README.md:1126-1130`; `src/proof.ts:57-62`, `85-97`; `src/store.ts:58`, `704`).

Watch, lower urgency:

- Baseline is unverified: `npm run typecheck` and `npm test` were not run on `ideation/proof-of-success` at `879719c`.
- `refs/workgraph/<issue>/...` sits beside the existing branch namespace `workgraph/<label>-<key8>` (`src/adapters/workspace.ts:72`). `git rev-parse workgraph/x` tries `refs/workgraph/x` before `refs/heads/workgraph/x`, so never create a proof ref whose path equals a branch's short name.
- Every snapshot writes loose objects. Only anchored commits survive `git gc`; the unanchored trees from comparison calls are pruned on git's normal schedule.
- A commit made by a finalizer without a content change leaves the tree equal, so no `finalizedTree` is recorded. That is the intended reading of "changed the tree".
- Stale wording to fix while in these files: `src/adapters/pi-subagents.ts:771-773` (planning roles comment), `src/coordinator.ts:3242-3245` ("no isolation policy exists yet"), `src/proof.ts:75-76`, `src/policy.ts:11-14` ("Only `review` ... has an evaluation today").

### Phase 1 (retained)

Handle during this phase:

- **Throw blast radius is wider than spec step 4 says.** The spec says to search the coordinator and `src/index.ts`; `resolveConfig` is also called from `src/tools.ts:168`, `src/sweep.ts:405`, `src/compaction.ts:123`, and both adapters. The worst site is `beat` (`src/coordinator.ts:3385`): it runs as `void beat(ctx)` from `setInterval`, so a throw is an unhandled rejection. `finalizationValue` already throws through the same sites, but only from flag/env, which cannot change mid-session. This phase adds a settings-file source that is re-read on every lookup, so an edit mid-run can reach `beat`, `teardown` (leases not released), and `onCompleted`.
- **Settings convention conflict.** `/Users/gjtorikian/Developer/pi-workgraph/src/settings.ts:26-28` states "a typo in settings must never take the extension down", and every existing settings key logs and drops bad values. Contract goal 9 requires an invalid policy to stop dispatch. Keep `parseWorkgraphSettings` non-throwing (raw passthrough, as `subagentsExecutor` does) and validate in `policyValue`; update that module comment.
- **Verdict-durability test seam has no precedent.** `vi.mock` appears nowhere, and `test/helpers/scratch.ts:1-4` forbids mocking the store's output. The spec's fallback (an optional `writeComment` on `CoordinatorDeps`, `src/coordinator.ts:198-218`) matches the existing test-seam style (`planCritiqueWaitMs`). A third option that keeps the real store: a second `DatabaseSync` on `databasePathFor(root)` installing a `BEFORE INSERT ON comments` trigger that aborts when `NEW.text` starts with `workgraph-verdict`.
- **The shared-config acceptance grep cannot pass as worded.** The Failure Modes row says `grep -ln "WorkgraphConfig = {" test src` must return only `test/helpers/config.ts`, but the prescribed rewrite `const CONFIG: WorkgraphConfig = { ...BASE_TEST_CONFIG, ... }` still matches, as do the derived literals (e.g. `test/plan-gate.test.ts:302`). A `makeTestConfig(overrides)` helper in `test/helpers/config.ts` that does the per-tier merge would satisfy the grep and fix edge case 15 together.
- **README has no "Policy section".** Line 433 is one row of the Configuration table. Related text also needs edits: "Fourteen typed tools" (388), the tool table (392-407), "Resolution order" (415), the transitions block (726, "advisory verdict"). The README test needs all seven gate names in backticks.

Decision log versus observed code:

- **"Verdict durability is an unconditional rule with no mode"** (and contract goal 8, "an issue cannot close unless its verdict record was durably written"). Contradicting evidence: the spec's own `review: off` path closes with no verdict, and the one-shot tail closes with none today (`src/coordinator.ts:846-862`). The rule is only true for runs where a review was requested. Test enforce and observe; treat `off` as "no verdict attempted".
- **"Existing suites move to a new shared test config ... Fourteen suites declare their own config."** Observed: 15 files match (14 under `test/` plus `src/dispatch.test.ts`), and `test/reclaim.test.ts:251` holds an unmatched inline literal. The premise (no shared config exists) holds.
- **"The check command, waiver and all new state live in scalar metadata keys and comments ... The store has no migration mechanism."** Holds: `SCHEMA_VERSION = 1` (`src/store.ts:58`) is only stamped (421-423), no migration code exists, and `MetadataValue` is `string | number | boolean` (703). Not a contradiction.
- **Spec Failure Modes, "One indexed LIKE scan."** Not a decision entry, but false: the only comments index is `idx_comments_issue (issue_id, id)` (`src/store.ts:410`). The report is a full table scan, and a leading-prefix `LIKE` could not use that index anyway.

Watch, lower urgency:

- `CHANGELOG.md` is release-please output; the spec's "state this in the CHANGELOG entry" should be a `feat!:` commit with a `BREAKING CHANGE:` footer, not a hand edit.
- Contract hygiene checks apply to new code: `src` must not contain `babysit`, `github`, `gitlab`, or `bitbucket` (clean today), and `test`/`src` must not contain `.skip(`, `.todo(`, or `.only(` (clean today).
- Under `PRE_PROOF_POLICY` the `review` gate keeps its tier default, so every existing judgment-path test gains one `workgraph-proof gate` comment per iteration. Spot-checked assertions filter by prefix; the one unfiltered length check (`test/plan-critique-failures.test.ts:524-536`) runs before judgment.
- Baseline is unverified: `npm run typecheck` and `npm test` were not run on branch `ideation/proof-of-success`. Local Node is v26.13.0; the cross-process suites need 22.18 or later.
- Stale wording after the rename: `src/config.ts:110,210`, `src/policy.ts:3,9,51,80`, `src/types.ts:258,425`, `src/coordinator.ts:2899`.

## Phase 5 gate statuses (for reference)

Phase 5 opening notes (retained). Start: write `globToRegExp`, `isTestFile`, `SKIP_MARKERS` and `scopeGuard` in `/Users/gjtorikian/Developer/pi-workgraph/src/guards.ts`, and `planPathTargets` in `/Users/gjtorikian/Developer/pi-workgraph/src/plan.ts`, with the `describe("classification")` and `describe("scope")` blocks in `/Users/gjtorikian/Developer/pi-workgraph/test/diff-guards.test.ts`. Then run `npm test -- test/diff-guards.test.ts`. All five are pure functions and need nothing else in the phase. Baseline: `tsc --noEmit` exits 0 at `987ce3c` (run by this scout). `npm test` was not run. Five things to know before writing code:

1. Twelve existing cases flip from "revision" to "escalated" under the base-receipt rule. Their check command fails on every tree, so it fails on the base too (first item under Risks).
2. `check.setup` is already accepted and validated, in `src/check.ts` 369-442, not in `src/settings.ts`. `testGlobs` must be added there, and `test/check-waiver.test.ts:598` pins the key list in the error message.
3. `ensureReceipt` is a closure inside the coordinator (`src/coordinator.ts` 1277-1316), not a function in `src/check.ts`. `baseReceipt(run)` and `unprovenTests(run, files)` as the spec signs them cannot reach the abort map, the log path or `stillHeld` (Risks, open decision 2).
4. Eleven exact assertions in six suites gain three guard entries, and two prompt or message pins change. The spec's Modified Files table is short by twelve files (listed first under Dependencies).
5. The spec leaves ten behaviors open. Each has a recommended reading under Risks. The largest: `check.setup`, `check.testGlobs` and the plan's targets are read live, which the "whole bar is frozen at claim" decision forbids.

| Gate                 | Status | Evidence |
| -------------------- | ------ | -------- |
| Scope clarity        | ready  | The spec names 2 new and 10 modified files with a concrete change each. Its table is short by twelve files, each named with its change under Dependencies: `src/proof.ts`, `src/lifecycle.ts`, `src/config.ts`, `src/policy.ts` and eight suites (`test/proof-check.test.ts`, `test/check-waiver.test.ts`, `test/blocker-recheck.test.ts`, `test/proof-binding.test.ts`, `test/criteria-evidence.test.ts`, `test/verdict-durability.test.ts`, `test/gate-modes.test.ts`, `test/pi-subagents-plan-critic.test.ts`). |
| Pattern familiarity  | ready  | All three "Pattern to follow" references were read at their current locations: `latestPlan` (`src/plan.ts:306-328`) and `planApprovedOf` (`src/lifecycle.ts:236-239`); `ensureReceipt` (`src/coordinator.ts:1277-1316`); the blocking branch of `judgeInner` (4851-4871), `requestDecision` (3161-3206) and `workgraph_answer_decision` (`src/tools.ts:728-781`). Analogues read: `evaluateCheck` (1385-1482), the check gate's violation branch (4250-4282), `reviseAfterBlock` (3346-3426), `changedFiles` and `treeOf` in `src/snapshot.ts`, both planner prompts. |
| Dependency awareness | ready  | Consumers are mapped for every changed symbol: `reviseAfterBlock`, `CheckSettings`, `Bar`, `LeaseEvent`, `PlanStep`, `listReceipts`, `GateSummary`, `buildSubagentTask`, `workgraph_answer_decision`, the override release. The largest effects are not symbols: the three guards already default to `enforce` at medium and high (`src/policy.ts:96-131`), so evaluating them reaches every `shippedConfig` suite, and the base-receipt rule reaches every fixture whose check fails. |
| Edge case coverage   | ready  | Thirty-five concrete edge cases in seven groups under Edge Cases, including a marker pattern that matches `exit(`, symbol targets that read as paths, a bracketed test path that git treats as a glob, and a guard question an executor could forge. |
| Test strategy        | ready  | Commands confirmed against `package.json`: `npm run typecheck` (`tsc --noEmit`, exit 0 at `987ce3c`), `npm test -- test/diff-guards.test.ts`, `npm test -- test/proof-check.test.ts`, `npm test` (`vitest run --no-file-parallelism`), plus regressions `npm test -- test/check-waiver.test.ts`, `test/blocker-recheck.test.ts`, `test/proof-binding.test.ts`, `test/gate-modes.test.ts`, `test/pi-subagents-plan-critic.test.ts`. Every experiment in the spec has an existing seam (Conventions, Testing). git 2.55.0 and Node v26.13.0 are installed. |

## Phase 4 gate statuses (for reference)

Phase 4 opening notes (retained). Start: write `parseCriteria` and `evaluateCriteria` in `/Users/gjtorikian/Developer/pi-workgraph/src/criteria.ts` with the `describe("parseCriteria")` block in `/Users/gjtorikian/Developer/pi-workgraph/test/criteria-evidence.test.ts`, then run `npm test -- test/criteria-evidence.test.ts`. Five things to know before writing code:

1. Nine existing cases flip from "revision" to "close" as the spec is written. No reviewer blocker fixture in the repository cites a file, and seven cases in `test/gate-modes.test.ts` plus two in `test/proof-binding.test.ts` run with a bound tree, where the citation check downgrades the blocker (first item under Risks).
2. The spec contradicts itself on unmet criteria. Step 5 appends the synthesized findings before the citation step, as `author: "reviewer"` with no citation, so the citation check downgrades them. The Failure Modes table says unmet criteria need no citation, and the spec's own fourth experiment expects `revising` (Risks, open decision 1).
3. Six files outside the spec's Modified Files table must change (listed first under Dependencies). `src/tools.ts` is one of them: the spec's own step prints the context in `workgraph_status`.
4. The spec's line numbers predate all three earlier phase commits (`879719c`, `865ae83`, `accaf34`). The corrected table is under Key Patterns.
5. The spec leaves ten behaviors open. Each has a recommended reading under Risks.

| Gate                 | Status | Evidence |
| -------------------- | ------ | -------- |
| Scope clarity        | ready  | The spec names 4 new and 7 modified files with a concrete change each. Its table is short by six files, each named with its change under Dependencies: `src/tools.ts` and five suites (`test/gate-modes.test.ts`, `test/proof-binding.test.ts`, `test/proof-check.test.ts`, `test/check-waiver.test.ts`, `test/judgment.test.ts`). A seventh, `test/pi-subagents-plan-critic.test.ts`, changes only if the reviewer prompt changes for every request. |
| Pattern familiarity  | ready  | All three "Pattern to follow" references were read at their current locations: `Verdict` and `Finding` (`src/types.ts:306-334`) with `parseVerdict` (`src/verdict.ts:78-115`), `blockingFindings` and `canonicalFindings` (`src/verdict.ts:118-154`), and the reviewer request and `awaitCompletion` sequence in `judgeInner` (`src/coordinator.ts:4142-4239`). Analogues read: `obtainCritique` (2705-2875), `evaluateCheck` (1329-1426), `reviseAfterBlock` (3290-3370), `buildSubagentTask` and `emitCompleted` in the bridge, and both fakes. |
| Dependency awareness | ready  | Consumers are mapped for every changed symbol: `Finding`, `Verdict`, `verdictSummary`, `canonicalFindings`, `recordVerdict`, `LeaseEvent`, `RunCompleted.provenance`, `buildSubagentTask`, `emitCompleted`, the fake's role scripts. The largest effects are not symbols. The citation check and the recheck have no gate mode, so they reach every suite that scripts a reviewer blocker. `criteria-evidence` already defaults to `enforce` at medium and high (`src/policy.ts:93-129`), so evaluating it reaches the six `shippedConfig` suites. |
| Edge case coverage   | ready  | Thirty concrete edge cases in six groups under Edge Cases, including a gate-mode combination that lets an unmet criterion through, a line-count off-by-one the spec's own experiment would hit, and a bridged recheck that would never downgrade anything, with no error. |
| Test strategy        | ready  | Commands confirmed against `package.json`: `npm run typecheck` (`tsc --noEmit` over `src` and `test`), `npm test -- test/criteria-evidence.test.ts`, `npm test -- test/blocker-recheck.test.ts`, `npm test -- test/review-context.test.ts`, `npm test` (`vitest run --no-file-parallelism`), plus regressions `npm test -- test/gate-modes.test.ts`, `test/proof-binding.test.ts`, `test/check-waiver.test.ts`, `test/judgment.test.ts`, `test/pi-subagents-plan-critic.test.ts`. Every experiment in the spec has an existing seam (Conventions, Testing). git 2.55.0 and Node v26.13.0 are installed. None were executed here. |

## Phase 3 gate statuses (for reference)

Phase 3 opening notes (retained). Start: write `runCheck` and `commandDigest` in `/Users/gjtorikian/Developer/pi-workgraph/src/check.ts` with the `describe("runCheck")` block in `/Users/gjtorikian/Developer/pi-workgraph/test/proof-check.test.ts`, then run `npm test -- test/proof-check.test.ts`. Four things to know before writing code:

1. Check logs are not ignored by git in repo mode, whatever the spec says. Without a fix, every check in a shared checkout ends in `workspace keeps changing during the check` (first item under Risks).
2. Eleven files outside the spec's Modified Files table must change, or `npm test` fails (listed first under Dependencies).
3. The spec's line numbers predate both earlier phase commits (`879719c`, `865ae83`). The corrected table is under Key Patterns.
4. The spec leaves nine behaviors open. Each has a recommended reading under Risks.

| Gate                 | Status | Evidence |
| -------------------- | ------ | -------- |
| Scope clarity        | ready  | The spec names 3 new and 8 modified files with a concrete change each. Its table is short by eleven files, each named with its change under Dependencies: eight test files (four suites on shipped defaults, four that approve through the tools) and `src/verdict.ts`, `src/store.ts`, `src/lifecycle.ts`. |
| Pattern familiarity  | ready  | Both "Pattern to follow" references were read at their current locations: criteria handling in `src/tools.ts` (create 922-976, approve 470-570, split 394-468) and `judgeInner` (`src/coordinator.ts:3289-3802`) with its revise path (3707-3789). Analogues read: `evaluateBinding` (919-946), `recheckWorkspace` (856-911), `recordStamp` (`src/proof.ts:319-350`), the policy settings passthrough, and the default-config harness in `test/proof-binding.test.ts:102-216`. |
| Dependency awareness | ready  | Consumers are mapped for every changed symbol: `Finding`, `LeaseEvent`, the three tool schemas, `WorkgraphSettings`, `WorkgraphConfig`, `resolveConfig`, `Stamp`, `summarizeGates`, `CoordinatorRun`, `amendAfterFinalization`, `runRevision`. The largest effect is not a symbol: `check` already defaults to `enforce` at every tier (`src/policy.ts:109-128`), so evaluating it reaches the four `shippedConfig` suites and every tool test that approves at medium or high. |
| Edge case coverage   | ready  | Twenty-nine concrete edge cases in six groups under Edge Cases, including three places where the spec's own runner experiment contradicts its implementation steps, and a reviewer that can forge `author: "code"`. |
| Test strategy        | ready  | Commands confirmed against `package.json`: `npm run typecheck` (`tsc --noEmit`), `npm test -- test/proof-check.test.ts`, `npm test -- test/check-waiver.test.ts`, `npm test` (`vitest run --no-file-parallelism`), plus regressions `npm test -- test/proof-binding.test.ts`, `test/gate-modes.test.ts`, `test/verdict-durability.test.ts`, `test/workspace-claims.test.ts`, `src/tools.test.ts`. Every experiment in the spec has an existing seam (Conventions, Testing). git 2.55.0 and Node v26.13.0 are installed. None were executed here. |

## Phase 2 gate statuses (for reference)

Phase 2 opening notes (retained): five files outside the spec's Modified Files table had to change, the spec's line numbers predated the phase 1 commit (`879719c`), and the spec left three behaviors open.

| Gate                 | Status | Evidence |
| -------------------- | ------ | -------- |
| Scope clarity        | ready  | The spec names 3 new and 13 modified files with a concrete change each. Its table is short by five files, each named with its change under Dependencies: `test/gate-modes.test.ts`, `test/verdict-durability.test.ts`, `test/judgment.test.ts`, `test/coordinator.test.ts`, `src/tools.ts`. One listed file, `src/adapters/workspace.ts`, already does what the spec asks. |
| Pattern familiarity  | ready  | Every "Pattern to follow" was read: the `git()` helper (`src/adapters/workspace.ts:19-27`), the shared-worktree path (`src/adapters/pi-subagents.ts:774-793`, `835-837`), `recordVerdict` (`src/verdict.ts:186-212`), the pass tail (now `acceptAndClose`, `src/coordinator.ts:2610-2683`), the early returns of `tickInner` (`src/coordinator.ts:3116-3136`), author reconstruction (`src/recovery.ts:225-292`), and the real-git test pattern (`test/workspace.test.ts:16-57`). |
| Dependency awareness | ready  | Consumers are mapped for every changed symbol: `failureFingerprint` (1 production call, 1 unit block), `recordVerdict` (1 call, 2 test calls), `reconstructAuthorCompletion` (1 call), `buildSubagentTask` (2 suites, one pinned byte for byte), `workflowWorkspace` (1 call, 1 suite), the six `workspace:` request literals in the coordinator, and the 2 suites that run on shipped defaults. |
| Edge case coverage   | ready  | Thirty concrete edge cases in six groups under Edge Cases, including several the spec does not mention (the direct claim path builds its own implementer request, the validated `workspace` field can drop a whole completion, a workspace-change rejection must not exclude the reviewer). |
| Test strategy        | ready  | Commands confirmed against `package.json`: `npm run typecheck`, `npm test -- test/proof-binding.test.ts`, `npm test -- test/workspace-claims.test.ts`, `npm test -- test/pi-subagents-adapter.test.ts`, `npm test`, plus the two contract regressions `npm test -- test/gate-modes.test.ts` and `npm test -- test/verdict-durability.test.ts`. git 2.55.0 is installed. None were executed here. One experiment (an edit between the verdict and the stamp) has no existing seam; see Risks. |

## Phase 1 gate statuses (for reference)

| Gate                 | Status | Evidence |
| -------------------- | ------ | -------- |
| Scope clarity        | ready  | The spec names 4 new files and 10 modified files with a concrete change each; the one glob entry (`test/*.test.ts`, `src/*.test.ts`) resolves to the 15 suites listed under Dependencies, plus one `gateMode` assertion block at `/Users/gjtorikian/Developer/pi-workgraph/test/judgment.test.ts:332-349`. |
| Pattern familiarity  | ready  | All six "Pattern to follow" references were read in full: `src/policy.ts`, `finalizationValue` (`src/config.ts:459-486`), `src/audit.ts` + `recordVerdict` (`src/verdict.ts:167-192`), the gate branch at `src/coordinator.ts:2816-2897`, `workgraph_status` (`src/tools.ts:662-758`), and the harness at `test/judgment.test.ts:472-511`. |
| Dependency awareness | ready  | `gateMode` has one production reader (`src/coordinator.ts:2818`) and one test block; `recordVerdict` has one caller (`src/coordinator.ts:2801`); `resolveConfig`/`getConfig` has 30+ call sites, all enumerated under Dependencies with guarded/unguarded status. |
| Edge case coverage   | ready  | Fifteen concrete edge cases are listed under Edge Cases, including three the spec does not mention (the `off` tail dereferences `completion`, the shallow harness merge drops `PRE_PROOF_POLICY`, and `teardown()` throws on an invalid policy). |
| Test strategy        | ready  | Commands confirmed against `package.json` and `vitest.config.ts`: `npm run typecheck` (`tsc --noEmit` over `src` and `test`), `npm test -- test/gate-modes.test.ts`, `npm test -- test/verdict-durability.test.ts`, `npm test` (serial, `vitest run --no-file-parallelism`). None were executed here. |
