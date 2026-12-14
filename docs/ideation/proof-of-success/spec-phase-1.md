# Implementation Spec: Proof of Success - Phase 1

**Contract**: ./contract.md
**Estimated Effort**: L

Phase title: **Gate modes and durable proof records**

## Technical Approach

This phase builds the frame every later phase hangs on. It adds no new proof by itself. It replaces the policy's single `gateMode: "advisory" | "blocking"` knob with a map of seven named gates, each set to `off`, `observe` or `enforce` per risk tier. It adds a `workgraph-proof` comment trail where gates record their results, a tool that reports blocks and would-blocks per gate, and it makes the verdict record a precondition of closing.

Only one of the seven gates has behavior today: the reviewer-findings gate, which becomes the gate named `review`. The other six (`tree-binding`, `check`, `criteria-evidence`, `weakened-tests`, `unproven-tests`, `scope`) are declared, defaulted and validated here, and wired to real checks in phases 2 to 5. Declaring them now means later phases only add an evaluation, never a config surface.

Because the new defaults enforce at the default medium tier, and the fourteen existing suites each declare their own config and run on scratch directories with no git repository, this phase also adds a shared test config and moves those suites to it. That config keeps today's behavior by setting the six not-yet-existing gates to `off`. New suites written in this and later phases run under the shipped defaults.

## Decisions Considered and Rejected

_Carried from the contract; consult before making gap decisions._

- **Every new gate enforces by default at medium and high risk** — rejected: a split where proof-record rules enforce and heuristic guards start in observe. The user chose strict defaults and accepted the breaking change; every gate keeps observe and off as an escape.
- **Check enforces at every tier, and the other six gates observe at low risk** — rejected: leaving the low tier unstated. One-shot work is always low risk, so without a stated default the one-shot close could stay unchecked.
- **The gateMode key is removed and becomes the review gate's mode** — rejected: keeping gateMode beside the new per-gate modes. Two mode vocabularies on one policy object; an old configuration gets an error naming the replacement.
- **Verdict durability is an unconditional rule with no mode** — rejected: a mode-controlled durability gate. Observe would have to record a would-block at the moment a record write had just failed.
- **A diff guard that cannot determine an answer records unknown and does not block; the review, tree-binding, check and criteria-evidence gates block on unknown under enforce** — rejected: blocking on every unknown. A red base branch or a missing setup command would otherwise hold work whose own check and review passed.
- **Existing suites move to a new shared test config that sets every gate explicitly** — rejected: the first draft's assumption that a shared test config already existed. Fourteen suites declare their own config at the default medium tier.
- **Criteria include cases that run with no gate configuration** — rejected: criteria whose suites all set their gates explicitly. Every command could exit 0 while the shipped default was off.
- **The check command, waiver and all new state live in scalar metadata keys and comments** — rejected: new columns. The store has no migration mechanism and metadata holds only scalars.

## Feedback Strategy

**Inner-loop command**: `npm test -- test/gate-modes.test.ts`

**Playground**: the vitest suite, driving the real coordinator against a scratch graph with a fake executor.

**Why this approach**: every change here is policy resolution or coordinator branching, and the existing harness (`makeScratchGraph`, `installFakeExecutor`, `makeMockPi`) already drives a run from claim to close in well under a second.

## File Changes

### New Files

| File Path | Purpose |
| --- | --- |
| `src/proof.ts` | Gate result vocabulary, the block/would-block decision, and the `workgraph-proof` comment trail (write and read). |
| `test/helpers/config.ts` | Shared base test config and the `PRE_PROOF_POLICY` override that keeps pre-existing suites on today's behavior. |
| `test/gate-modes.test.ts` | Defaults, validation, observe/off/enforce behavior on the `review` gate, per-tier modes, gate report, README gate keys. |
| `test/verdict-durability.test.ts` | A failed verdict write prevents the close under every `review` mode. |

### Modified Files

| File Path | Changes |
| --- | --- |
| `src/policy.ts` | Replace `GateMode`/`gateMode` with `GATES`, `GateModeT`, `GateModes`; new `DEFAULT_POLICY`; `validatePolicyOverrides`; `resolvePolicy` merges `gates` per key. |
| `src/config.ts` | `policyValue` validates and throws on invalid input (pattern: `finalizationValue`, lines 459-486); read the new `policy` settings key as the fallback after flag and env. |
| `src/settings.ts` | Add a `policy` key under `"workgraph"` (same shape as the flag's JSON). |
| `src/store.ts` | Add `listCommentsByPrefix(cwd, prefix)`: one SELECT across issues, for the gate report. |
| `src/verdict.ts` | `recordVerdict` rejects with `VerdictWriteError` when the write fails, instead of logging and resolving. |
| `src/coordinator.ts` | `judgeInner`: branch on the `review` gate's mode in place of `policy.gateMode`; record a gate result each iteration; escalate when the verdict write fails. |
| `src/tools.ts` | New `workgraph_gates` tool; `workgraph_status` prints the issue's effective gate modes and latest gate results. |
| `src/tools.test.ts` | The exact tool-count assertion (lines 90-92) goes from fourteen to fifteen. |
| `src/types.ts` | Tool parameter schemas for `workgraph_gates`. |
| `test/*.test.ts`, `src/*.test.ts` | Every suite that declares its own `CONFIG` literal spreads `BASE_TEST_CONFIG` and `policy: PRE_PROOF_POLICY`; every `gateMode` in a test override becomes `gates: { review: ... }`. |
| `README.md` | Policy section (near line 433): the gate table, modes, defaults, the removed `gateMode` key, and the `workgraph_gates` tool. |

## Implementation Details

### Gate map and defaults

**Pattern to follow**: `src/policy.ts` (existing `DEFAULT_POLICY` and `resolvePolicy`)

**Overview**: the per-tier policy gains a `gates` map; `gateMode` is deleted.

```typescript
export const GATES = [
  "review",
  "tree-binding",
  "check",
  "criteria-evidence",
  "weakened-tests",
  "unproven-tests",
  "scope",
] as const;
export type GateName = (typeof GATES)[number];
export type GateModeT = "off" | "observe" | "enforce";
export type GateModes = Record<GateName, GateModeT>;

export interface GatePolicy {
  gates: GateModes;
  requireAuthorIndependence: IndependenceRequirement;
  maxRevisions: number;
  escalate: "block";
}

export type PolicyOverrides = Partial<
  Record<RiskTier, Partial<Omit<GatePolicy, "gates">> & { gates?: Partial<GateModes> }>
>;
```

Defaults:

| Tier | `check` | the other six gates |
| --- | --- | --- |
| low | enforce | observe |
| medium | enforce | enforce |
| high | enforce | enforce |

**Key decisions**:

- `resolvePolicy` merges `gates` key by key, so an override naming one gate never drops the others.
- `advisory` maps to `observe` and `blocking` maps to `enforce` for the `review` gate. The low tier's default `review: observe` is exactly today's `gateMode: "advisory"`.

**Implementation steps**:

1. Add the types and `GATES`; delete `GateMode` and `gateMode`.
2. Rewrite `DEFAULT_POLICY` with the table above; keep `requireAuthorIndependence`, `maxRevisions` and `escalate` as they are.
3. Update `resolvePolicy` to merge `gates` per key.
4. Run `npm run typecheck` and fix every `gateMode` reference it reports.

**Feedback loop**:

- **Playground**: start `test/gate-modes.test.ts` with a `describe("defaults")` block importing `DEFAULT_POLICY` and `resolvePolicy`.
- **Experiment**: resolve each of `low`, `medium`, `high` and an unknown tier with no overrides; then with `{ high: { gates: { scope: "off" } } }` and assert the six other high gates are unchanged.
- **Check command**: `npm test -- test/gate-modes.test.ts`

### Policy validation

**Pattern to follow**: `finalizationValue` in `src/config.ts` (throws on bad input)

**Overview**: an invalid policy stops dispatch with an error naming the bad key. There is no load step: `resolveConfig` runs on every `getConfig()` call, so validation runs there and the coordinator's `tick` and `judge` wrappers surface the message through `logSkipOnce`.

```typescript
export class PolicyConfigError extends Error {}

/** Throws PolicyConfigError naming the first invalid tier, knob, gate or mode. */
export function validatePolicyOverrides(raw: unknown): PolicyOverrides;
```

**Key decisions**:

- Rejected inputs: a non-object, an unknown tier, an unknown knob, an unknown gate name, an unknown mode.
- The removed key gets its own message: `policy.<tier>.gateMode was replaced by policy.<tier>.gates.review ("advisory" is "observe", "blocking" is "enforce")`.
- Source order is flag, then environment, then the `workgraph.policy` settings key, matching the other settings-backed options.

**Implementation steps**:

1. Write `validatePolicyOverrides` in `src/policy.ts`.
2. In `policyValue`, replace the silent `return undefined` paths and the unvalidated cast with a call to it; unparseable JSON throws too.
3. Add the `policy` settings key in `src/settings.ts` and read it as the fallback.
4. Confirm a thrown error in `resolveConfig` does not crash the extension: `tick` and `judge` already catch and call `logSkipOnce`. Add a catch at any other `deps.getConfig()` call site that lacks one (search the coordinator and `src/index.ts`).

**Feedback loop**:

- **Playground**: a `describe("validation")` block calling `validatePolicyOverrides` directly.
- **Experiment**: `{ medium: { gates: { chekc: "observe" } } }`, `{ medium: { gates: { check: "warn" } } }`, `{ medium: { gateMode: "advisory" } }`, `{ urgent: {} }`, `"not json"`; each must throw with the offending name in the message.
- **Check command**: `npm test -- test/gate-modes.test.ts`

### Proof record trail

**Pattern to follow**: `src/audit.ts` and `recordVerdict` in `src/verdict.ts` (one machine-readable comment per event under a stable prefix)

**Overview**: `src/proof.ts` owns what a gate result means and where it is recorded.

```typescript
export const PROOF_PREFIX = "workgraph-proof";
export type GateResult = "pass" | "violation" | "not-applicable" | "unknown";

/** Gates whose `unknown` blocks under enforce. The three diff guards are not in it. */
export const PROOF_GATES: readonly GateName[] = [
  "review", "tree-binding", "check", "criteria-evidence",
];

export interface GateRecord {
  gate: GateName;
  mode: GateModeT;
  result: GateResult;
  blocked: boolean;      // enforce and the result blocks
  wouldBlock: boolean;   // observe and enforce would have blocked
  reason?: string;       // capped at 400 chars
  tree?: string;         // filled from phase 2 on
  workflowRunId: string;
  attempt: number;
}

export function decideGate(gate: GateName, mode: GateModeT, result: GateResult):
  { blocked: boolean; wouldBlock: boolean };

/** Writes `workgraph-proof gate {json}`. Never called for mode "off". */
export function recordGate(cwd: string, issueId: string, record: GateRecord, actor?: string): Promise<void>;
export function listGateRecords(cwd: string, issueId?: string): Promise<Array<GateRecord & { issueId: string }>>;
```

**Key decisions**:

- `violation` blocks under enforce for every gate. `unknown` blocks under enforce only for `PROOF_GATES`.
- `recordGate` is fire-and-forget like the audit trail (a failed gate-record write is logged loudly and does not stop judgment). The verdict record is the durable one in this phase; the close stamp joins it in phase 2.
- `off` means the gate is not evaluated and nothing is recorded.

**Implementation steps**:

1. Write `decideGate` as a pure function and unit-test its full table (7 gates x 3 modes x 4 results).
2. Add `listCommentsByPrefix` to `src/store.ts` (`SELECT issue_id, text FROM comments WHERE text LIKE ? ORDER BY id`); `listGateRecords` uses it when no issue id is given.
3. Write `recordGate` and `listGateRecords`.

**Feedback loop**:

- **Playground**: a `describe("decideGate")` block.
- **Experiment**: `("scope", "enforce", "unknown")` must not block; `("check", "enforce", "unknown")` must block; `("review", "observe", "violation")` must set `wouldBlock`.
- **Check command**: `npm test -- test/gate-modes.test.ts`

### The `review` gate in `judgeInner`

**Pattern to follow**: the existing gate application at `src/coordinator.ts` near line 2817 (`if (blocking.length > 0 && policy.gateMode === "blocking")`)

**Overview**: the reviewer-findings branch reads `policy.gates.review` and records a gate result.

**Implementation steps**:

1. At the top of each loop iteration, read `mode = policy.gates.review`.
2. `off`: skip reviewer selection entirely, record nothing, and fall through to the existing "gate passed" tail with the summary `review off`.
3. `observe` and `enforce`: run the review as today. After the verdict is persisted, compute `result = blocking.length > 0 ? "violation" : "pass"` and call `recordGate`.
4. Replace the condition with `if (decideGate("review", mode, result).blocked)`. The revise, fingerprint and escalation code inside is unchanged.
5. Existing paths that park or escalate for lack of a reviewer are unchanged.

**Feedback loop**:

- **Playground**: copy the harness shape from `test/judgment.test.ts:472-511` into `test/gate-modes.test.ts`, using `BASE_TEST_CONFIG`.
- **Experiment**: a blocking verdict at medium risk with `review` set to `enforce` (issue goes to revising), `observe` (issue closes, one gate record with `wouldBlock: true`), `off` (issue closes, no reviewer request in `fake.requests`, no gate record). Then `{ high: { gates: { review: "enforce" } }, low: { gates: { review: "off" } } }` with one high and one low issue.
- **Check command**: `npm test -- test/gate-modes.test.ts`

### Verdict durability

**Pattern to follow**: `recordVerdict` in `src/verdict.ts`

**Overview**: an issue cannot close unless its verdict record was written. No mode controls this.

**Implementation steps**:

1. In `recordVerdict`, replace the catch-and-log with a rethrow as `VerdictWriteError` (keep the loud `console.error`).
2. In `judgeInner`, wrap the `recordVerdict` call: on `VerdictWriteError`, call `escalateRun(run, "judging", "verdict record could not be written: <message>")` and return.
3. Update the module comment in `src/verdict.ts` that says a broken comment surface must not take judgment down.

**Feedback loop**:

- **Playground**: `test/verdict-durability.test.ts` with a partial `vi.mock("../src/store.ts", ...)` whose `addComment` throws when the text starts with `workgraph-verdict` and otherwise calls the original. If partial mocking of the store proves unworkable with the suite's import graph, add an optional `writeComment` seam to `CoordinatorDeps` and inject the failing writer there.
- **Experiment**: a clean verdict under `review: "enforce"` and under `review: "observe"`; in both, the issue must not be `closed`, the phase must be `escalated`, and an escalation audit event must carry the write failure.
- **Check command**: `npm test -- test/verdict-durability.test.ts`

### Gate report and status output

**Pattern to follow**: `workgraph_status` in `src/tools.ts` (near line 666)

**Overview**: `workgraph_gates` lists, per gate, the issues it blocked and the issues it would have blocked. `workgraph_status` gains two lines.

**Implementation steps**:

1. Register `workgraph_gates` (optional `id` to narrow to one issue). Output groups by gate: `check: 1 blocked (bdx-003), 2 would block (bdx-001, bdx-004)`. A gate with no records prints `no records`.
2. In `workgraph_status`, print `Gates: review=enforce check=enforce ...` from the effective policy for the issue's tier, and the latest record per gate for that issue.
3. Raise the tool-count assertion in `src/tools.test.ts`.

**Feedback loop**:

- **Playground**: a `describe("gate report")` block using `makeToolContext`.
- **Experiment**: one issue blocked by `review` under enforce and one would-block under observe; the report must list each under `review` with the right label.
- **Check command**: `npm test -- test/gate-modes.test.ts`

### Shared test config

**Overview**: one place that pins pre-existing suites to today's behavior.

```typescript
// test/helpers/config.ts
export const BASE_TEST_CONFIG: WorkgraphConfig = { /* the timers every suite repeats */ };

const OFF = {
  "tree-binding": "off", check: "off", "criteria-evidence": "off",
  "weakened-tests": "off", "unproven-tests": "off", scope: "off",
} as const;

/** Today's behavior: only the review gate exists, at its default mode per tier. */
export const PRE_PROOF_POLICY: PolicyOverrides = {
  low: { gates: OFF }, medium: { gates: OFF }, high: { gates: OFF },
};
```

**Implementation steps**:

1. Find every suite with a local config literal: `grep -ln "WorkgraphConfig = {" test src`.
2. Change each to `{ ...BASE_TEST_CONFIG, policy: PRE_PROOF_POLICY, <suite-specific keys> }`. A suite that already passes a `policy` override merges it over `PRE_PROOF_POLICY` per tier.
3. Replace every `gateMode` in test overrides: `grep -rn gateMode test src`.
4. `test/gate-modes.test.ts` and `test/verdict-durability.test.ts` do not use `PRE_PROOF_POLICY`; they run on shipped defaults or set modes explicitly per case.

## Testing Requirements

### Unit Tests

| Test File | Coverage |
| --- | --- |
| `test/gate-modes.test.ts` | Defaults, merge, validation, `decideGate` table, README gate keys. |

**Key test cases**:

- With no overrides, `check` is `enforce` at all three tiers and the other six are `enforce`, `enforce`, `observe` at high, medium, low.
- Each invalid input throws `PolicyConfigError` naming the bad key; `gateMode` names its replacement.
- `README.md` contains every name in `GATES` wrapped in backticks.

### Integration Tests

| Test File | Coverage |
| --- | --- |
| `test/gate-modes.test.ts` | `review` under enforce, observe and off; a mode that differs by tier; the gate report. |
| `test/verdict-durability.test.ts` | A failed verdict write never closes. |
| all pre-existing suites | Unchanged behavior under `PRE_PROOF_POLICY`. |

**Key scenarios**:

- Observe: blocking verdict, issue closes, one record with `wouldBlock: true`, report lists it as a would-block.
- Off: no reviewer request is sent and no gate record exists.
- An invalid `policy` in config: a tick claims nothing and the skip log names the bad key.

## Error Handling

| Error Scenario | Handling Strategy |
| --- | --- |
| Invalid policy JSON or shape | `resolveConfig` throws `PolicyConfigError`; the tick is skipped and the message is logged once. |
| Verdict comment write fails | Escalate the run from `judging` with the write error as the reason. No close. |
| Gate record write fails | Log loudly; judgment proceeds. |

## Failure Modes

| Component | Failure Mode | Trigger | Impact | Mitigation |
| --- | --- | --- | --- | --- |
| Policy validation | Dispatch silently stopped | A user's existing config still has `gateMode` | No issue is claimed after upgrade | The error names the replacement key; `logSkipOnce` prints it; README documents the migration. |
| Policy validation | Throw outside a catch | A `getConfig()` call site not wrapped by `tick` or `judge` | Unhandled rejection in an event handler | Step 4 of validation audits every call site. |
| `review: off` | Work closes with no judgment | A tier set to `off` | Acceptance without review | Intended; the status line shows `review=off`. |
| Gate report | Slow on a large graph | Thousands of comments | Tool call takes long | One indexed `LIKE 'workgraph-proof gate %'` scan; acceptable. |
| Shared test config | A suite keeps a private literal | A suite missed by the grep | It breaks in phase 2 or 3 when gates gain behavior | `npm test` runs every suite; step 1's grep must return only `test/helpers/config.ts`. |

## Validation Commands

```bash
npm run typecheck
npm test -- test/gate-modes.test.ts
npm test -- test/verdict-durability.test.ts
npm test
```

## Rollout Considerations

- **Feature flag**: none. The gate modes are the control.
- **Breaking change**: a policy that sets `gateMode` stops dispatch with an error naming `gates.review`. State this in the CHANGELOG entry and the README.
- **Rollback plan**: revert the phase commit; no stored data changes shape.

## Future Considerations

- Stretch tier, not built here: flaky-check reruns, and a policy axis that rejects a review without a fresh-context attestation.

---

_This spec is ready for implementation. Follow the patterns and validate at each step._
