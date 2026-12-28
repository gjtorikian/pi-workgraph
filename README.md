# pi-workgraph

A [Pi](https://github.com/earendil-works/pi) extension that gives agents a
durable, harness-neutral work **control plane**: a dependency-aware work
graph in a per-repository SQLite database (Node's built-in `node:sqlite` —
nothing to install, nothing to check in), typed tools for agents, expiring
leases with fencing, an approval-gated lifecycle with a **human plan gate**
and an independent judgment gate, **model tiers** that route each role to
the right model, and a coordinator that delegates execution to pluggable
executor adapters over versioned protocol envelopes.

The shape of a run: **a strong model plans, you approve the plan, a fast
model builds, an independent model reviews** — which model plays which
role is a table you declare once in your Pi settings.
Which executor performs each step — the chat session itself, a
pi-subagents worker in its own worktree, or your own adapter — is swappable
without touching the control plane.

## The three roles

pi-workgraph owns only the state and invariants that must survive agents,
sessions, harnesses, and machines. Everything else is delegated:

```text
┌───────────────────────────┐    workgraph:v1:* envelopes    ┌───────────────────────────┐
│ WORK AUTHORITY            │ ─────────────────────────────► │ EXECUTION                 │
│ pi-workgraph + its store  │   discover / offer / request   │ executor adapters:        │
│ issues & dependencies,    │ ◄───────────────────────────── │ · in-session (plans and   │
│ atomic claims, expiring   │    accept / complete / status  │   implements in the chat) │
│ leases + fencing, the     │                                │ · pi-subagents bridge     │
│ plan gate, the approval → │                                │   (opt-in, worktrees)     │
│ judgment lifecycle, audit │                                │ · your adapter            │
└───────────┬───────────────┘                                └───────────────────────────┘
            │ post-commit activity events + audit comments
            ▼
┌───────────────────────────┐
│ COMMUNICATION             │
│ UI / presence / kanban    │
│ observers; remote         │
│ transports (Agent IRC     │
│ adapter contract)         │
└───────────────────────────┘
```

- **Work authority** — this package and its store: what the work is, who
  may touch it, and what state it is in. The core never executes model
  work itself and never routes models; it selects executors by role.
- **Execution** — adapters that answer discovery and run planning,
  implementation, review, revision, and verification requests. The
  in-session adapter (the local "wake this agent" behavior exposed through
  the executor protocol) ships enabled and offers the planner and
  implementer roles; the
  [pi-subagents bridge](#6-optional-executor-the-pi-subagents-bridge)
  ships disabled.
- **Communication** — observers of the audit trail and
  `workgraph:v1:activity` events, and remote transports via the
  [Agent IRC transport adapter contract](docs/agent-irc-transport.md)
  (documented, deliberately not implemented here).

## Requirements

- [Pi](https://github.com/earendil-works/pi) ≥ 1.0 (developed and tested against 1.8)
- Node ≥ 22.13 (the store is `node:sqlite`; Pi loads the TypeScript source
  directly — no build step, no native dependency)
- `git` on the `PATH`, and the work in a git repository. The coordinator
  snapshots each run's working tree with git, so that a verdict names the
  exact content it judged (see [Tree binding](#tree-binding)). Outside a
  git repository, medium- and high-risk work does not close under the
  default policy; set `gates.tree-binding` to `"observe"` to close without
  a tree. The [pi-subagents bridge](#6-optional-executor-the-pi-subagents-bridge)
  needs more: a repository with at least one commit, whatever the policy.
- A check command for medium- and high-risk work: a shell command that
  exits 0 when the work is good, such as your test command. The coordinator
  runs it itself before any review (see [The check](#the-check)). Set it
  once per repository (below) or per issue.

## Install

```bash
pi install npm:pi-workgraph
```

## Quickstart

Tell workgraph how to check work in this repository, once, in
`.pi/settings.json`:

```json
{ "workgraph": { "check": { "command": "npm test" } } }
```

The block can also go in a file of its own; see
[Where settings live](#where-settings-live).

Then:

```bash
pi
```

```text
> set up workgraph for this feature: retry backoff on the API client, with
  exponential backoff covered by tests
```

No flags, no model names in the prompt: the roster comes from your Pi
settings (see [Model tiers](#model-tiers)). The agent calls `workgraph_init`
(creates `.workgraph/workgraph.db` with its own `.gitignore`) and `workgraph_create`
with `approve: true` and `workflowClass: "planned"`, which stamps lifecycle
metadata, a risk tier, and the workflow class, and puts the issue in phase
`ready`. The issue is checked with the repository's command; without one
in settings, the agent passes `check` on the call, and without either the
call is refused (see [The check](#the-check)). On the next
idle tick the coordinator discovers an executor that offers the planner
role, claims the issue under a workflow-run lease, and asks for a plan.

```text
> show the plan for bdx-001          → workgraph_status renders the steps
> approve the plan                   → workgraph_approve_plan
> reject it: add jitter and tests    → workgraph_approve_plan (reject)
```

A recorded plan parks the issue in phase **`plan_review`** with its lease
released; every turn's context lists "Plans awaiting your review". Approve
it and the next tick claims the issue for an **implementer** with the plan
attached (a different executor if one offers the role — that is where
subagents come in). Reject it with feedback and the next tick plans again,
feedback attached. After implementation an independent reviewer checks the
acceptance criteria, bounded revision rounds fix findings, and only
policy-approved judgment closes the issue.

Choose workflow depth at creation (or approval) time:

```text
> create "..." as oneshot, risk low, with acceptance criteria "..."
> create "..." as reviewed, risk medium, with acceptance criteria "..."
> create "..." as planned, risk high, with acceptance criteria "..."
```

Write acceptance criteria **one per line**. Each line becomes a numbered
criterion (`C1`, `C2`, ...) that the reviewer has to answer by id, with
evidence, before the issue can close; see
[Criteria and blockers](#criteria-and-blockers).

`workflowClass` and `riskTier` are separate axes. Workflow class selects
the execution topology; risk controls judgment strictness. Because a
one-shot skips independent judgment, a medium/high-risk one-shot request is
promoted to `reviewed`. A failed/blocked low-risk one-shot is also promoted
to `reviewed` and returned to the ready pool automatically. Reviewed work
that exhausts its revision bound or repeats the same blocking verdict is
promoted once to `planned`; failure to converge after planning escalates to
blocked as before.

Prefer tools without autonomy? Disable the coordinator and keep everything
else:

```bash
pi --workgraph-dispatch=false
```

## Plan, approve, build

`planned` work runs through the human gate by default
(`--workgraph-plan-approval required`):

```text
ready ──claim (planner)──► planning ──plan recorded──► plan_review
                                                          │ lease released
          workgraph_approve_plan approve ◄────────────────┤
          ready (plan approved) ──claim (implementer, plan attached)──► implementing → reviewing → …
          workgraph_approve_plan reject + feedback ◄──────┘
          ready ──claim (planner, feedback attached)──► planning → plan_review …
```

- The planner is whichever executor offers the role. In-session, the
  planning turn reads the repository and submits its plan through the
  `workgraph_submit_plan` tool (a turn that ends without one is a failure
  and escalates — never a silent unplanned implementation). The
  pi-subagents bridge plans in a child with structured output.
- The plan is **evidence, not authority**: the full plan lives in the
  `workgraph-plan` comment trail, the compact summary in
  `workgraph_plan_summary`, and the implementer receives the rendered
  steps. A planner's refined acceptance criteria never overwrite the
  approved ones.
- Long steps stay intact through approval and dispatch. A new plan must fit
  48,000 characters after formatting, with at most 50 steps, 50 risks and
  20 targets per step. A target can contain up to 400 characters. If the
  plan exceeds those limits, Workgraph asks for a shorter plan before
  implementation. Older records may still contain an ellipsis and
  `[truncated]`. The original planner output can help recover missing text.
- Approval is a metadata flag (`workgraph_plan_approved`) the claim path
  honors; re-approving an escalated issue clears it, so escalated planned
  work plans afresh. Rejection stores `workgraph_plan_feedback`, which the
  next planner request carries and the next recorded plan consumes.
- `--workgraph-plan-approval auto` restores the straight-through planner →
  implementer flow.

### Plan critique (optional)

For high-risk `planned` work, a second reader can check the recorded plan
before it parks: a `plan_critic` run with fresh context (it never saw the
planner's conversation) reads the plan against the repository and reports
up to 5 gaps, each a question an implementer who received only the plan
would have to guess the answer to.

The critique is **advisory**. It never approves, rejects, or changes a
plan, and the implementer never sees the gaps. They are for you, at the
gate: approve anyway, or reject and put the gap in your feedback. If the
critic is unavailable for any reason, the plan parks without a critique and
the status says why.

It is off by default. Turn it on in Pi's settings:

```jsonc
{
  "workgraph": {
    "planCritique": "high-risk", // default "off"
    "tiers": {
      "plan_critic": { "model": "anthropic/claude-opus-*", "thinking": "high" },
    },
    "executors": { "plan_critic": "pi-subagents" },
    "subagentsExecutor": true,
  },
}
```

`--workgraph-plan-critique` / `WORKGRAPH_PLAN_CRITIQUE` is the headless
override (flag/env > project > global, like `planApproval`). The tier is
yours to choose; the code names no model. Enabling the bridge also changes
who runs the other roles, and [Who runs what](#who-runs-what) shows how to
pin them.

`workgraph_status` prints each gap under the step it concerns, marked `?`:

```text
Plan awaiting your review — workgraph_approve_plan with decision approve, or reject plus feedback:
Critique (advisory): 2 gaps, marked "?" under the steps they concern.
add retry backoff to the client

Steps:
1. add a RetryPolicy type
   targets: src/retry.ts
   ? is the policy per client or per request?
2. handle retries in the request path
   ? which errors retry, 429 only or 5xx too?
```

A gap about the plan as a whole follows the steps under `Plan as a whole:`,
and a plan with nothing to guess at reads `build-ready, 0 gaps`. The
per-turn "Plans awaiting your review" line carries the count as a suffix,
`· critique: 2 gaps`.

A critique is attempted only when all of these hold:

- `planCritique` is `"high-risk"`.
- The issue's `riskTier` is `high`.
- `planApproval` is `required`. With `auto` there is no gate to show the
  gaps at.
- An executor offers the `plan_critic` role. The in-session executor does
  not; enable the pi-subagents bridge. When no executor offers it, the plan
  parks with `Critique unavailable: no plan_critic executor.`

The limitations are:

- **One attempt, 10 minutes.** The critic gets one try and a 10-minute
  wait. The bridge launches upstream runs one at a time, and time the
  critic spends queued behind another bridge run counts against the 10
  minutes. When the wait runs out, the critic is canceled and the plan
  parks without a critique.
- **It reads the source checkout.** The critic sees your working tree,
  uncommitted files included. An implementer in a worktree starts from the
  committed HEAD or a pinned revision, so a gap that exists only because a file is not committed
  yet is invisible to the critic.
- **Closing Pi mid-critique** parks the plan without a critique. It is not
  retried.
- **Same model, same blind spots.** A critic on the planner's model tends
  to miss what the planner missed. The summary says when that happened
  (`2 gaps, same model as planner`); a `plan_critic` tier that resolves to
  a different model avoids it.

The idea comes from Google's
[Elephant-Goldfish Model](https://github.com/google/elephant-goldfish-model):
a reader with none of the author's context finds the gaps the author cannot
see.

## Model tiers

One table routes roles to models, for every executor at once. Declare it
once in Pi's settings and it applies to every session, no flags and no
prompting:

```jsonc
// ~/.pi/agent/settings.json (every repository) or .pi/settings.json (one repository)
{
  "workgraph": {
    "tiers": {
      "planner": { "model": "anthropic/claude-opus-*", "thinking": "high" },
      "implementer": {
        "model": "anthropic/claude-sonnet-*",
        "thinking": "medium",
      },
      "reviewer": { "model": "anthropic/claude-opus-*", "thinking": "high" },
      "revision": {
        "model": "anthropic/claude-sonnet-*",
        "thinking": "medium",
      },
      "scout": { "model": "anthropic/claude-haiku-*", "thinking": "low" },
    },
    "planApproval": "required",
  },
}
```

There are no built-in presets: the table is yours. A bare `"provider/id"`
string is allowed, but an unset `thinking` is not "off" — it **inherits**:
in session, the current thinking level (your global default, if you set
one); in pi-subagents, the launched profile's default. Set it explicitly
for any role you care about.
Roles: `planner`, `implementer`, `reviewer`, `revision`, `verifier`,
`finalizer`, `plan_critic` (the optional
[plan critique](#plan-critique-optional)), and `scout` (reserved for the
read-only research helper; it can be named now and is dispatched once that
role lands).

From inside a session, `workgraph_tiers` sets or shows the table for the
current repository (stored in its workspace), and `/workgraph tiers
[json|off]` is the slash form. Precedence, most explicit first:

1. `--workgraph-tiers` flag or `WORKGRAPH_TIERS` env (headless/CI overrides)
2. `.pi/workgraph.json` or `.pi/settings.json` in the repository
3. what `workgraph_tiers` stored in the repository's workspace
4. `~/.pi/agent/workgraph.json` or `~/.pi/agent/settings.json`

`planApproval` follows the same files (flag/env > project > global).

## Where settings live

Every `"workgraph": { ... }` block in this README can sit in either of two
files, in each of Pi's two settings directories:

|                                               | Every repository             | One repository       |
| --------------------------------------------- | ---------------------------- | -------------------- |
| Pi's settings file, under the `workgraph` key | `~/.pi/agent/settings.json`  | `.pi/settings.json`  |
| A file of its own                             | `~/.pi/agent/workgraph.json` | `.pi/workgraph.json` |

A `workgraph.json` is the block itself, with no `workgraph` key around it:

```json
{
  "check": { "command": "npm test" },
  "planApproval": "required"
}
```

Use it when the block has outgrown your Pi settings, or to keep a
repository's workgraph settings in a file apart from its Pi ones. Nothing
has to move: a block in `settings.json` keeps working.

When a directory has both files, they are read as one block. Where both set
the same key, `workgraph.json` wins; `executors` merges per role. The
directory still decides first: a key set in the repository's `.pi/`
outranks the same key in `~/.pi/agent/`, whichever file it is in.

A `workgraph` key at the top of a `workgraph.json` is not read, and is
reported once. `~/.pi/agent` follows `PI_CODING_AGENT_DIR`, as Pi's own
files do.

## Where the store lives

By default each repository keeps its graph in `.workgraph/workgraph.db`
inside the checkout — found by walking up from the session's cwd like git
finds `.git`, and gitignored by its own `.gitignore`. If you would rather
have nothing in the checkout at all:

```jsonc
{ "workgraph": { "store": "central" } }      // ~/.pi/agent/workgraph/<repo-key>/workgraph.db
{ "workgraph": { "store": "~/work-graphs" } } // the same layout under a directory you choose
```

`<repo-key>` is the checkout's basename plus a short hash of its absolute
path (a `repo` file beside the database names it). The key is the **main**
checkout: a git worktree resolves through its `.git` file, so pi-subagents
workers see the graph of the session that dispatched them. An existing
in-repo `.workgraph/` always wins, so switching the setting never strands a
graph; it decides where new workspaces are created and where to look when
the repository has none. `--workgraph-store` / `WORKGRAPH_STORE` is the
headless override.

## Who runs what

Roles go to executors the same way: declare it once, next to the tiers.
Without pins, every role goes to the highest-priority executor that offers
it — and the pi-subagents bridge offers the planner role, so with the
bridge enabled planning would leave your session. Pin it:

```jsonc
{
  "workgraph": {
    "executors": {
      "planner": "in-session", // plan in the chat, with you watching
      "implementer": "pi-subagents", // build in a worktree
      "reviewer": "pi-subagents", // independent review in a fresh child
      "revision": "pi-subagents",
      "plan_critic": "pi-subagents", // only asked when planCritique is on
    },
    "subagentsExecutor": true, // enable the bridge here too — no flag needed
  },
}
```

A pinned executor that does not offer the role means **no claim** (same
fail-closed rule as `--workgraph-executor-id`, which these override role by
role). Executor ids: `in-session` and `pi-subagents`; your own adapter's
`executorId` works the same way. `--workgraph-executors` /
`WORKGRAPH_EXECUTORS` is the headless override (JSON).

`plan_critic` pins like any other role, with one difference: its pin never
decides a claim. A pin on an executor that does not offer the role costs
the [critique](#plan-critique-optional), and the plan parks without one.

Note the in-session executor offers `planner` and `implementer` only: with
nothing else online, `reviewed` and `planned` work reaches judgment and
escalates for lack of an independent reviewer. Enable the bridge (the
`subagentsExecutor` setting above, or `--workgraph-subagents-executor=true`)
for the full chain. In-session work is reviewed one issue at a time: the
next issue is not claimed into the session's checkout while one is under
review there (see [Tree binding](#tree-binding)).

The flag form:

```bash
pi --workgraph-tiers '{"planner":{"model":"anthropic/claude-opus-*","thinking":"high"},
                      "implementer":"anthropic/claude-sonnet-*",
                      "reviewer":"anthropic/claude-opus-*"}'   # env WORKGRAPH_TIERS
```

Specs are `provider/id` strings with `*` globs, resolved against the session's model
registry at `session_start`; among several matches the newest wins (highest
version numbers in the id, so `claude-opus-5-5` beats `claude-opus-5`; a date
stamp is not a version, and an undated alias beats its dated twin). A spec that
matches no available model is reported once and that role runs untiered.

Adapters consume the table:

- **in-session** switches the session model (and thinking level) for the
  duration of a tiered run and restores the previous settings afterwards —
  the plan-with-Opus, build-with-Sonnet flip inside one session. Completion
  provenance reports the model the turn actually ran on.
- **pi-subagents** passes the tier as the per-role launch model; an
  explicit per-role `options` entry still wins.

The core still does no routing: the judgment gate's
`requireAuthorIndependence` checks the _reported_ provenance — keep the
reviewer on a different model than the implementer for medium/high-risk
work, or judgment cannot pass.

## Tools

Seventeen typed tools, all schema-validated and race-safe. Agents are
instructed to use these instead of touching the store from bash — bare
assignee writes are how leases get corrupted.

| Tool                        | What it does                                                                                                  |
| --------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `workgraph_init`            | Create the workspace (`.workgraph/workgraph.db`, gitignored); idempotent                                      |
| `workgraph_create`          | Create an issue — optionally approved, with acceptance criteria, a check command, risk tier, workflow class, and dependencies |
| `workgraph_ready`           | List approved claimable issues (dependency-unblocked, unassigned); `legacy: true` lists unapproved            |
| `workgraph_claim`           | Atomically claim an issue by id, or the next ready one; stamps a lease                                        |
| `workgraph_release`         | Voluntarily hand a claimed issue back to the pool (fenced; clears assignee, reopens)                          |
| `workgraph_close`           | Close an issue (fenced; lifecycle-v1 work must be phase `accepted` — the judgment gate's output)              |
| `workgraph_split`           | Split an issue into child issues, each with its own check; the parent is blocked until every child closes     |
| `workgraph_heartbeat`       | Renew the leases this worker holds (verifies the fencing epoch, pushes `lease_expires_at` forward)            |
| `workgraph_approve`         | Approve a draft/legacy/escalated issue: acceptance criteria, check command or waiver, workflow class, risk tier, phase `ready` |
| `workgraph_approve_plan`    | Approve a recorded plan (implement it next) or reject it with feedback (plan again)                           |
| `workgraph_answer_decision` | Answer the question a run or a diff guard parked for a human (`allow` accepts a guard's violation); re-approve, and every later run carries the answer |
| `workgraph_tiers`           | Set or show per-role model tiers for this repository (a role → model table, or clear)                         |
| `workgraph_override`        | Explicit human override: force-close or force-release, bypassing guards — always audited                      |
| `workgraph_status`          | One issue's full control-plane state: phase, plan, lease, attempt, verdict and its review context, gate modes and results, criteria, check, and the outcome recorded after the close |
| `workgraph_gates`           | Per gate, the issues it blocked, would have blocked, was waived for, and (diff guards) could not decide; `id` narrows the report |
| `workgraph_record_outcome`  | Record what happened to accepted work after it closed: `clean`, `needed_fixes` with a round count, or `abandoned` (see [Outcomes](#outcomes)) |
| `workgraph_scorecard`       | Of the issues the gate closed in the last 7 days (`windowDays`), how many needed nothing, split by check, with the worst listed |

The in-session executor adds `workgraph_submit_plan`, valid only during a
planning turn. Use `/workgraph init [prefix]` to initialize a workspace and
`/workgraph tiers` to inspect model routing. See [Gates](#gates) for the
`workgraph_gates` report.

Implementation and revision attempts have a 90-minute wall-clock limit.
Builds and tool calls count toward it. Planning, review and verification
keep their own limits. Run `/workgraph implementation-timeout` in Pi to
see the effective limit. Add a number of minutes (for example, `120`)
to override it in this workspace, or `default` to restore 90 minutes.
Changes apply at the next dispatch. Active workers keep their existing timer.

## Configuration

Resolution order per value: CLI flag > environment variable > default.

| Flag                                     | Environment variable                   | Default                         | Purpose                                                                                                                                 |
| ---------------------------------------- | -------------------------------------- | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `--workgraph-plan-approval`              | `WORKGRAPH_PLAN_APPROVAL`              | `required`                      | Plan gate for `planned` work: `required` (a human approves each plan) or `auto`                                                         |
| `--workgraph-plan-critique`              | `WORKGRAPH_PLAN_CRITIQUE`              | `off`                           | Advisory critique of a plan before it parks: `off` or `high-risk` (see [Plan critique](#plan-critique-optional))                        |
| `--workgraph-tiers`                      | `WORKGRAPH_TIERS`                      | what `workgraph_tiers` stored   | Headless override of the settings-file role → model table, as JSON (see [Model tiers](#model-tiers))                                    |
| `--workgraph-executors`                  | `WORKGRAPH_EXECUTORS`                  | settings `executors`            | Per-role executor pins as JSON (see [Who runs what](#who-runs-what))                                                                    |
| `--workgraph-store`                      | `WORKGRAPH_STORE`                      | settings `store`, else `repo`   | Where databases live: `repo`, `central`, or an absolute directory (see [Where the store lives](#where-the-store-lives))                 |
| `--workgraph-lease-ttl-ms`               | `WORKGRAPH_LEASE_TTL_MS`               | `300000` (5 min)                | Lease time-to-live; expired leases are reclaimable                                                                                      |
| `--workgraph-heartbeat-ms`               | `WORKGRAPH_HEARTBEAT_MS`               | `60000` (60 s)                  | How often held leases are renewed                                                                                                       |
| `--workgraph-poll-ms`                    | `WORKGRAPH_POLL_MS`                    | `30000` (30 s)                  | Coordinator poll interval (floored at 5 s in production wiring)                                                                         |
| `--workgraph-sweep-interval-ms`          | `WORKGRAPH_SWEEP_INTERVAL_MS`          | the poll interval               | Expiry-sweep cadence (reclaims expired leases back to ready)                                                                            |
| `--workgraph-discovery-timeout-ms`       | `WORKGRAPH_DISCOVERY_TIMEOUT_MS`       | `2000` (2 s)                    | Executor-discovery collection window                                                                                                    |
| `--workgraph-accept-timeout-ms`          | `WORKGRAPH_ACCEPT_TIMEOUT_MS`          | `10000` (10 s)                  | Run-request accept/reject deadline                                                                                                      |
| `--workgraph-compat-in-session-executor` | `WORKGRAPH_COMPAT_IN_SESSION_EXECUTOR` | `true`                          | Register the in-session executor (planner + implementer in the chat session)                                                            |
| `--workgraph-executor-id`                | `WORKGRAPH_EXECUTOR_ID`                | —                               | Pin executor selection to one executorId (errors when it's absent)                                                                      |
| `--workgraph-compat-legacy-issues`       | `WORKGRAPH_COMPAT_LEGACY_ISSUES`       | `false`                         | Opt-in: auto-dispatch issues without lifecycle metadata (warned once)                                                                   |
| `--workgraph-policy`                     | `WORKGRAPH_POLICY`                     | settings `policy`, else below   | Per-risk-tier policy overrides as JSON: gate modes, author independence, revision bound (see [Gates](#gates))                           |
| `--workgraph-compaction-reasoning-level` | `WORKGRAPH_COMPACTION_REASONING_LEVEL` | the session's thinking level    | Opt-in: reasoning level for the compaction summary (`off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`)                          |
| `--workgraph-subagents-executor`         | `WORKGRAPH_SUBAGENTS_EXECUTOR`         | settings `subagentsExecutor`    | Opt-in: the experimental pi-subagents bridge (`true` or its JSON block)                                                                 |
| `--workgraph-finalization`               | `WORKGRAPH_FINALIZATION`               | —                               | Optional post-verification task (JSON with `instructions`, `timeoutMs`)                                                                 |
| —                                        | `WORKGRAPH_CHECK`                      | settings `check`                | The repository's check block as JSON (`command`, `setup`, `timeoutMs`, `testGlobs`; see [The check](#the-check)); replaces the settings block |
| `--workgraph-outcome`                    | `WORKGRAPH_OUTCOME`                    | —                               | Optional step launched in the background after a close (JSON with `instructions`, `timeoutMs`; see [Outcomes](#outcomes))               |
| `--workgraph-worker-id`                  | `WORKGRAPH_WORKER_ID`                  | `{user}@{host}/{short-session}` | Worker identity used for claims, audit records, and fencing checks                                                                      |
| `--workgraph-dispatch`                   | —                                      | `true`                          | Kill switch: `false` keeps tools + context injection, no autonomy (the flag name predates the coordinator; it disables the coordinator) |

### Gates

A gate is one named check on work before it closes. The policy gives each
of seven gates a mode, per risk tier.

| Gate                | Passes when                                                                           |
| ------------------- | ------------------------------------------------------------------------------------- |
| `review`            | No blocking finding of the reviewer's is left after the citation check and the recheck |
| `tree-binding`      | The work has a base tree and a result tree, and the verdict and the close name the result |
| `check`             | The check command, run by the coordinator itself, exited 0 on the result tree         |
| `criteria-evidence` | The verdict answers every numbered acceptance criterion as met, with evidence         |
| `weakened-tests`    | The change deletes no test file and adds no skip marker                               |
| `unproven-tests`    | The new and changed tests fail on the base without the change                         |
| `scope`             | The change stays inside the approved plan's file paths                                |

All seven are evaluated. The last three are the
[diff guards](#diff-guards): they read the difference between the base
tree and the result tree, and they are the only gates whose `unknown`
result never blocks.

Each gate has one of three modes:

| Mode      | What the gate does                                                         |
| --------- | -------------------------------------------------------------------------- |
| `enforce` | Evaluates, records the result, and blocks the close on a failing result    |
| `observe` | Evaluates and records the result, including that it would have blocked     |
| `off`     | Does not evaluate and records nothing                                      |

Defaults:

| Risk tier | `check`   | The other six gates |
| --------- | --------- | ------------------- |
| low       | `enforce` | `observe`           |
| medium    | `enforce` | `enforce`           |
| high      | `enforce` | `enforce`           |

A policy overrides any subset of tiers and gates. Whatever it leaves out
keeps its default:

```bash
pi --workgraph-policy='{"medium":{"gates":{"review":"observe"}},"low":{"gates":{"scope":"off"}}}'
```

The same object can live in Pi settings, under `"workgraph": { "policy":
{ ... } }` in `.pi/settings.json` (this repository) or
`~/.pi/agent/settings.json` (every repository). The flag wins over the
environment variable, which wins over settings; a project file replaces
the global one whole. Next to `gates`, a tier accepts `maxRevisions`
(default 3) and `requireAuthorIndependence` (default `{"model": true}` at
medium and high).

With `review` set to `off`, no reviewer is asked and reviewed work closes
on the implementer's reported success alone; a reported failure escalates.
`criteria-evidence` is not evaluated either, whatever its mode: it reads a
verdict's answers, and there is no verdict. The check and the diff guards
still run: they come before the review and need none.
`workgraph_status` shows `review=off` on every issue the mode applies to.

**An invalid policy stops dispatch.** An unknown tier, key, gate, or mode
is an error that names it, as is JSON that does not parse. Until the
policy is fixed the coordinator claims nothing and judges nothing, logs
the message once, and the [tools](#tools) that start, judge or report work
fail with the same message. Five tools keep working: `workgraph_init`,
which reads no policy, and `workgraph_heartbeat`, `workgraph_release`,
`workgraph_override` and `workgraph_record_outcome`, so a held lease does
not lapse over a typo, a human can still take work back, and an outcome
step can still report. Leases the coordinator already holds keep renewing,
and a run already in flight proceeds as far as judgment and waits there.
Fixing the policy is enough, with no restart: the next poll judges the
runs that were waiting, and a startup recovery the bad policy stopped runs
then too. An invalid `check` settings block
([The check](#the-check)) does the same, for the same reason: dropping it
would leave work unchecked without a word.

**`gateMode` was removed.** It is now the `review` gate's mode:
`"advisory"` is `"observe"` and `"blocking"` is `"enforce"`. A policy that
still sets `gateMode` is invalid and stops dispatch with an error naming
the replacement. Change `{"low":{"gateMode":"blocking"}}` to
`{"low":{"gates":{"review":"enforce"}}}`.

**Reading the results.** Each evaluation is recorded on the issue as a
`workgraph-proof gate {json}` comment. `workgraph_gates` reports the whole
graph, one line per gate:

```text
review: 1 blocked (bdx-003), 2 would block (bdx-001, bdx-004)
check: 1 blocked (bdx-005), 0 would block, 1 not applicable, waived (bdx-007: docs only, nothing to run)
unproven-tests: 1 blocked (bdx-006), 0 would block, 2 unknown (bdx-002, bdx-008)
scope: no records
```

An issue counts as blocked if the gate ever blocked it, even when a later
revision passed. Work whose check was waived is listed under `check` with
the waiver's reason; a gate nobody waived shows only the first two
columns. A diff guard also lists the issues it could not decide, as
`unknown`: that never blocks, so this column is where a guard that is
blind in your repository shows (most often `unproven-tests` with no
`check.setup`). `workgraph_status` prints the modes that apply to one
issue and each gate's latest result on it.

**The verdict record has no mode.** If a reviewer's verdict cannot be
written to the issue, the run escalates with the write failure as the
reason. It does not close under `observe` either. The same holds for the
close stamp described below, and for a recheck record that takes a
blocking finding away ([Criteria and blockers](#criteria-and-blockers)).

### Tree binding

Without it, nothing ties a verdict to the content it judged: a reviewer
could approve one state of the files and the issue close on another. The
`tree-binding` gate gives every run two git trees and makes every proof
record name them.

- The **base tree** is what the work started from.
- The **result tree** is what the implementer handed back. Each revision
  produces a new one.

The coordinator takes these snapshots itself. It stages the working tree
into a temporary index, writes a tree, and wraps it in a commit object.
Your index, your branches and `HEAD` are never written, and no executor is
asked to commit. A snapshot holds tracked and untracked files and leaves
ignored files out. A submodule or nested repository is recorded as one
link, so an edit inside it does not change the tree.

**Where the work is.** An implementer's completion reports its
`workspace`: the directory it wrote in, and for an isolated executor the
revision that directory was cut from. The coordinator snapshots that
directory and sends every later role there: the reviewer, each revision
and the finalizer all receive `workspace.path`, and the reviewer's request
also carries `workspace.baseTree` and `workspace.tree`, so the change under
review is `git diff <baseTree> <tree>`.

**Where the base comes from** depends on the executor:

| Executor                                            | Base                                                                                         |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Not isolated (in-session: works in your checkout)   | A snapshot of the checkout, taken just before the implementer starts                         |
| Isolated (the bridge: works in its own worktree)    | The `baseRevision` its completion reports                                                    |

The pi-subagents bridge creates a new implementation worktree at HEAD by
default. A host can set `workgraph_start_commit` on an issue to select a full
commit ID already present in the local repository. The bridge checks the
object type before creating the worktree. Retained worktrees keep their
original base. The executor reports the actual base for verification.

For a local merge, a host can also pin the incoming commit in
`workgraph_merge_parent`. The coordinator freezes that ID at claim. When
`MERGE_HEAD` matches, the diff guards skip upstream changes only on paths
the original branch left untouched and the result took unchanged from
upstream. The check and independent review still cover the complete result
tree. Ordinary tasks and mismatched merges retain the full diff.

For in-session work the base therefore includes whatever you had
uncommitted before the issue was claimed, and none of it is attributed to
the issue. The base belongs to one workspace path and is kept for as long
as the issue keeps using that path: across a re-claim, a workflow
promotion and a re-approval. `workgraph_override` with `action: "release"`
clears it, along with the other keys below.

**What is checked.** The gate passes when both trees exist. It is
`unknown` when they do not: the directory is not a git repository, git
failed, the reported path does not exist, or an isolated executor reported
no `baseRevision`. Under `enforce` an `unknown` escalates the issue, and
the reason ends with `set gates.tree-binding to observe to close without
it`. Under `observe` the would-block is recorded and the run continues,
and its records name no tree. Under `off` nothing is snapshotted.

With trees in hand:

1. The verdict record and the `review` gate record carry the result tree.
2. After each review, the workspace is snapshotted again. If it no longer
   matches the tree that was reviewed, the verdict is discarded
   (`review-rejected`, reason `workspace changed during review`) and the
   tree that is there now is reviewed instead. The same comparison follows
   a blocker recheck (`workspace changed during the blocker recheck`).
3. Before the close, the workspace is compared once more. A change sends
   the new tree back through the check and the review.
4. Steps 2 and 3 share one bound with unparseable verdicts and verdicts
   that leave a criterion unanswered: after two retries the issue
   escalates.
5. The failure fingerprint uses the result tree, so identical findings on
   changed content count as a new failure, not a repeat.

**The close stamp.** Once the gates have passed and the issue is in
`verifying`, the coordinator writes one `workgraph-proof stamp {json}`
comment: the accepted tree, its base tree, the snapshot commit, the
workflow run, the attempt, the verdict it rests on, the latest result of
each evaluated gate, and `check`, which says what the close rests on from
the check gate:

| `check`  | Meaning                                                                             |
| -------- | ----------------------------------------------------------------------------------- |
| `passed` | A receipt for the stamped tree; `checkLogSha256` is the hash of the check's log      |
| `waived` | A human recorded that no check applies                                               |
| `none`   | No check ran: none was set, or none could be bound to a tree                         |
| `failed` | The check failed and the gate only observes                                          |

For work that changed no file, the receipt behind `passed` can be the base
tree's (see [Diff guards](#diff-guards)).

The stamp is written **before** finalization, whenever `tree-binding` or
`check` was evaluated; with both `off` there is no stamp. A stamp with no
tree (tree binding `off`, or `observe` with no repository) leaves the tree
fields out. If the stamp cannot be written the issue escalates and does
not close. If finalization then changes the tree, the new tree is recorded
as a `workgraph-proof stamp-amended {json}` comment and in
`workgraph_finalized_tree`. Recording it never blocks. The check is then
run again on that tree, and that can: see [The check](#the-check).

**One issue under review per shared checkout.** While an issue whose work
sits in a non-isolated checkout is in `reviewing` or `verifying`, the
coordinator does not claim another issue for a non-isolated executor in
that checkout. The comparisons above are against the live checkout, so a
second issue's edits there would read as a change to the first. In-session
work is therefore reviewed one issue at a time. The log line `workspace
under review: <issue id>` names the issue in the way. An issue parked in
`reviewing` because nothing offers the `reviewer` role holds the checkout
until a reviewer appears or you release it with `workgraph_override`.
Isolated executors are never held by this rule. With `planApproval:
"auto"` a plan flows straight to its implementer under the same claim, so
a planned issue also waits when the implementer that would be picked is
non-isolated, even if its planner is isolated. The rule covers the runs
one coordinator supervises: a second Pi session in the same checkout is
not held by it, and the comparisons are what catch the result.

**The refs.** Each snapshot commit is anchored under
`refs/workgraph/<issue>/<run key>/`, so `git gc` keeps it: `base`,
`result-<attempt>`, `result-<attempt>-<tree>` for a workspace that was
snapshotted again, and `finalized`. This is not a branch namespace and
`git push` does not send it by default. The refs are never removed
automatically. To delete them all:

```bash
git for-each-ref refs/workgraph --format='%(refname)' | xargs -n1 git update-ref -d
```

### The check

A reviewer is a model, and so is the implementer it reviews. The check is
the one proof that does not rest on a model's word: a shell command the
coordinator runs **itself**, whose exit code decides. The core still never
executes model work; a shell command with an exit code is not model work.

**Setting it.** A human sets the check, in one of two places:

- Per issue: `check` on `workgraph_create`, `workgraph_approve`, or a child
  of `workgraph_split`. Stored on the issue as `workgraph_check`.
- Per repository: `"workgraph": { "check": { "command": "npm test" } }` in
  `.pi/settings.json` (or `~/.pi/agent/settings.json`). It applies to every
  issue with no check of its own. `timeoutMs` in the same block bounds any
  check (default 600000, ten minutes). There is no flag for it. A launcher
  that starts pi for a repository can pass the same block as JSON in the
  `WORKGRAPH_CHECK` environment variable; it replaces the settings block
  whole. `setup`
  and `testGlobs` in the same block belong to the
  [diff guards](#diff-guards). An unknown key or a bad value in the block
  is an error that stops dispatch, as an invalid policy does.

An issue's own check wins over the repository's. `workgraph_status` prints
`Check: <command>`, with `(repository default)` when that is where it
comes from.

**Approval needs a check or a waiver.** Medium- and high-risk work cannot
be approved, created approved, or split into approved children without a
check on the issue or a repository default. The call is refused:

```text
medium-risk work needs a check command (check: "npm test") or an explicit waiver (checkWaiver: "<why no check applies>").
```

The way out for work that has nothing to run is `checkWaiver`, with the
reason. It is for a human to give: the tools tell the agent to pass it
only on explicit instruction, as they do for `workgraph_override`. Waived
work is recorded as waived at every step: `workgraph_status` prints `Check
waived: <reason>`, the gate record says `not-applicable`, `waived:
<reason>`, the close stamp says `check: "waived"`, and `workgraph_gates`
lists the issue. A waiver on an issue wins over the repository default,
and `check` and `checkWaiver` in one call is an error. A split child takes
neither from its parent. Low-risk work may have no check. With the `check`
gate at `observe` or `off` for a tier, approval at that tier is never
refused.

**What runs, and when.** After the implementer hands work back, the
coordinator snapshots the result tree and runs the command in the
workspace the work is in, through the shell, before any reviewer is
selected. So a failing check costs no review. The run **passes** only when
the command exits 0 by itself. Each of these is a failure with a reason:

| What happened                          | Reason                        |
| -------------------------------------- | ----------------------------- |
| Non-zero exit                          | `exited 1`                    |
| Ran past the timeout                   | `timed out after 600s`        |
| Killed by a signal                     | `killed by SIGKILL`           |
| The process could not start            | `could not start: ...`        |
| Its log could not be written           | `could not write log: ...`    |

On a timeout the command's whole process group is killed. A command that
exits 0 and leaves a background process behind has passed, and that
process is left alone. Output goes to
`<store directory>/proof/<issue>/<n>.log`, hashed as it is written. The
log keeps the first 10 MB and says where it cut; `proof/` ignores itself,
so a log never becomes part of the tree it describes. The command needs a
POSIX shell.

A fresh worktree may lack what the command needs (installed dependencies,
for one). The implementer works in that worktree and is expected to leave
it able to pass; the failure reason and the end of the log go back to it.

**The receipt.** Each run the coordinator keeps is one `workgraph-proof
receipt {json}` comment: the tree, the command's sha256, the exit code or
signal, whether it timed out, the reason, start and end times, and the
log's path, size, sha256 and last 400 characters. A workflow run checks a
tree once: a second look at the same tree, after a restart included,
reads the receipt. A new claim checks for itself, so releasing and
re-approving an issue is how to retry a check that failed for a reason
outside the tree. If the workspace changes while the command runs, the
result describes a tree that is gone: it is discarded and the check runs
again on the new tree, at most twice more. A check that writes files git
does not ignore therefore settles when its output is stable, and that
output is then part of the tree the reviewer sees. A receipt that cannot
be written escalates the issue, like a verdict that cannot.

**What the gate does with it:**

| Situation                                                   | `check` result                                   |
| ----------------------------------------------------------- | ------------------------------------------------ |
| The receipt passed                                          | `pass`                                           |
| The receipt failed                                          | `violation`                                      |
| Waived                                                      | `not-applicable`, `waived: <reason>`             |
| No check, low risk                                          | `not-applicable`, `no check`                     |
| No check and no waiver at medium or high risk               | `unknown`, `no check command; approve with a check or a checkWaiver` |
| A check, but no result tree to bind the receipt to          | `unknown`                                        |

The fifth row is work that reached the pool around the approval rule: a
legacy issue dispatched with `compatLegacyIssues`, or hand-written
metadata. The sixth is why a check needs `tree-binding` at `observe` or
`enforce` in a git repository: a receipt names a tree. Outside git, or
with tree binding `off`, waive the check or the issue escalates.

Under `enforce`, which is the default at every tier including low:

- A `violation` becomes a blocking finding the core wrote itself
  (`criterion: "check"`, `author: "code"`, the reason, the end of the log)
  and takes the path a reviewer's blocking finding takes: a revision, then
  a new tree, a new check, and only then a review. `workgraph_last_verdict`
  reads `reject blocking=1 advisory=0: check`. The same bounds apply:
  the same failure on an unchanged tree, or `maxRevisions` exhausted,
  promotes reviewed work to planned and escalates planned work. A
  reviewer cannot mark its own finding `author: "code"`; the field is
  removed from every reported verdict.
- An `unknown` escalates the issue with the reason.
- A one-shot issue (always low risk) whose check fails is not closed: it
  is promoted to the reviewed workflow and returned to the pool, with the
  reason on the `workflow-promoted` event.

Under `observe` the result is recorded with its would-block and the run
goes on; a close on a failed check is stamped `check: "failed"`. Under
`off` nothing runs. A running check is stopped when the session shuts
down or the issue's lease is lost, and its result is discarded.

**After finalization.** A [finalization](#caller-defined-finalization) step that changes
the tree leaves the workspace on content no check has seen. The check runs
again on that tree. If it fails under `enforce`, the issue escalates from
`verifying` with `check failed on the tree finalization produced` instead
of closing. Finalization has already run by then, and its recorded status
is left as it is: whatever it published is yours to follow up.

### Criteria and blockers

A verdict used to be a list of complaints, and an empty list was a pass. A
reviewer that looked at nothing passed everything. Two rules close that,
one in each direction: a pass has to be positive, and a blocker has to be
backed by the code.

**The verdict.** A reviewer reports structured output of this shape:

```json
{
  "findings": [
    {
      "criterion": "retries back off",
      "severity": "blocking",
      "note": "the delay is constant",
      "citation": { "path": "src/retry.ts", "line": 41 }
    }
  ],
  "criteria": [
    { "id": "C1", "status": "unmet", "evidence": "the delay never grows" },
    { "id": "C2", "status": "met", "evidence": "src/retry.ts:12 caps at five" }
  ]
}
```

`findings` is what the reviewer objects to; `severity` is `blocking` or
`advisory`. `criteria` is one answer per numbered acceptance criterion:
`met`, `unmet` or `unanswered`, with `evidence`.

**Numbered criteria.** The acceptance criteria stay one string on the
issue. The coordinator splits the string [frozen at claim](#the-frozen-bar)
into one criterion per non-blank line and numbers them `C1`, `C2`, ... in
order. A leading bullet (`-`, `*`, `+`), list number (`1.`, `1)`) or
checkbox (`[ ]`, `[x]`) is dropped. Text with no line break is one
criterion. Past 30 lines the rest is folded into `C30`. The review request
carries the list as `criteria`, and the reviewer answers by id. A
multi-line paragraph becomes one criterion per line, so write one
criterion per line.

**The `criteria-evidence` gate** reads those answers after the verdict is
recorded:

| The answers                                                          | Result           | Under `enforce`                                         |
| -------------------------------------------------------------------- | ---------------- | ------------------------------------------------------- |
| The issue has no criteria                                            | `not-applicable` | Nothing                                                 |
| Every criterion `met`, each with non-empty evidence                  | `pass`           | Nothing                                                 |
| Any criterion `unmet`                                                | `violation`      | Each becomes a blocking finding and the work is revised |
| Otherwise: a criterion missing, `unanswered`, or `met` with no evidence | `unknown`     | The review is asked again, then the issue escalates     |

- A verdict with only `findings` still parses. Its criteria are simply
  unanswered, which is `unknown`, never a pass.
- An `unmet` criterion becomes a finding whose `criterion` is the
  criterion's text and whose `note` is the reviewer's evidence. It needs no
  citation, and it blocks even when the `review` gate only observes.
- For `unknown`, the next review request carries `feedback` naming the
  unanswered ids. The retry shares the bound of two with unparseable
  verdicts and never counts against `maxRevisions`. After that the issue
  escalates with `criteria unanswered after 3 reviews: C2, C3`. A reviewer
  profile that ignores the schema ends here every time; set
  `gates.criteria-evidence` to `observe` to close without the answers.
- If the same verdict also has a reviewer blocker that stands, the work is
  revised first, and the review of the revised work answers the criteria.
- Two answers for one id: the worse one counts. An answer for an id that
  does not exist is ignored.
- Evidence is checked for being there, not for being true. `looks fine`
  passes this gate. The answers are kept on the verdict record, where a
  human can read what the close rested on.
- Under `observe`, `violation` and `unknown` are recorded with their
  would-block and the review counts as it did before. Under `off` the
  reviewer is not sent the list and nothing is counted.

With the gate evaluated on an issue that has criteria, the verdict summary
counts them: `pass blocking=0 advisory=0 criteria=2/2`. The label follows
the blocking findings alone, so `pass ... criteria=1/2` is a verdict with
no blocker and an unanswered criterion.

**A reviewer's blocker is checked before it counts.** A blocking finding
costs an implementer run and another review, so the coordinator checks it
twice first. Both steps can only take a blocker away, neither has a gate
mode, and neither touches a finding the core wrote itself (a
[failed check](#the-check), `author: "code"`).

1. **The citation check.** The finding must point at a file and line that
   exist in the reviewed tree: its `citation`, or else the first
   `path:line` in its `evidence`. One that does not becomes `advisory`,
   with `[Downgraded: citation does not resolve in the reviewed tree]`
   appended to its note. It is kept, not dropped. A reviewer whose
   complaint is that something is missing cites the nearest existing line,
   or answers the criterion `unmet`. With no result tree (tree binding
   `off`, or no git repository) this step is skipped and blockers stand.
2. **The recheck.** If any reviewer blocker is left, the same reviewer
   executor gets one follow-up run: role `reviewer`, the same workspace
   and trees, the numbered blockers as `recheck`, and the answer back as
   `recheck` on its completion:

   ```json
   { "answers": [{ "n": 1, "decision": "keep", "reason": "line 41 still sleeps a constant" }] }
   ```

   `downgrade` turns blocker `n` into `advisory` with `[Not a blocker on a
   second look: <reason>]` appended. `keep`, or no answer for `n`, leaves
   it. Through the bridge this is a second launch of the reviewer profile
   with no memory of the review, so the task carries each blocker's text
   and citation.

The recheck fails safe. A request that is rejected or not accepted in
time, a run that does not finish within ten minutes, a failed completion,
a question, an answer that does not match the schema, and an answer from a
run that is not [independent](#gates) of the author all leave every
blocker standing and record a `recheck-failed` audit event. A verdict with
no reviewer blocker left costs no recheck. One that has any costs one
extra reviewer run per review.

Only then is the `review` gate computed, from the reviewer's blockers that
remain. The verdict summary, the failure fingerprint and the findings a
revision receives all use that processed verdict.

**Two records per round.** The `workgraph-verdict verdict {json}` comment
is the reviewer's first reply as reported, with its criterion answers. If
the citation check downgraded anything or a recheck was requested, a
second comment, `workgraph-verdict recheck {json}`, records the outcome:
the findings as they stand, the number of citation downgrades, and the
recheck's answers or the reason it failed. A record that carries a
downgrade is as durable as the verdict: if it cannot be written the issue
escalates instead of closing on it.

**The review's context.** A completion's provenance may carry `context`:
what the run was launched with. The bridge launches every run `fresh`,
with no memory of the implementation, and reports that. The verdict record
keeps it under `reviewerProvenance`, and `workgraph_status` prints `Review
context: fresh` under the last verdict. It is recorded, not enforced: no
policy rejects a review for its context, and like the rest of provenance
it is the executor's own report.

### Diff guards

A check and a review both judge the change against a bar. Three guards
stop the implementer from moving the bar instead. Each reads the
difference between the run's base tree and its result tree
([Tree binding](#tree-binding)), after the check and before any reviewer
is asked.

| Guard            | Violation                                                                                   | Never a violation                                                                 |
| ---------------- | ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `weakened-tests` | A test file was deleted, or a line added to a test file holds a skip marker                 | A test file that was renamed and is still a test; a marker that was already there |
| `unproven-tests` | The new and changed test files, applied to the base on their own, still pass the check      | A change that touches no test file; work with no check                            |
| `scope`          | A changed file is not covered by the file paths of the plan a human approved                | Test files; a lockfile beside a changed manifest; anything under `.workgraph/`    |

**Which files are tests.** A file whose path matches one of these globs:
`**/*.test.*`, `**/*.spec.*`, `**/*_test.*`, `**/test_*.py`, `**/test/**`,
`**/tests/**`, `**/__tests__/**`. Everything under a `test/` directory
counts, helpers and fixtures included. A repository with other
conventions sets `"workgraph": { "check": { "testGlobs": ["spec/**"] } }`,
which **replaces** the list. `**` crosses directories, `*` and `?` do not,
and a glob with no `/` matches a file name at any depth.

**Skip markers.** The common forms across runners: a test, suite or bench
switched off with `skip`, a `todo` placeholder, a suite narrowed with
`only`, the `xit` and `xdescribe` aliases, `@pytest.mark.skip`,
`@unittest.skip`, Go's `t.Skip`, Rust's `#[ignore]`, JUnit's `@Disabled`
and `@Ignore`. Only lines the change **added** are read. An assertion
loosened without a marker is not detected; the reviewer and
`unproven-tests` are the other lines of defense.

**Unproven tests.** The coordinator checks out the base in a throwaway git
worktree, takes only the added and modified test files from the result,
and runs the check there. If it passes, those tests pass without the
change and prove nothing about it. If it exits non-zero, they depend on
the change. This never parses the check command, so it works with any
test runner. Two consequences:

- Any edit to a test that does not make it fail on the base is a
  violation, including a pure refactor or a comment. That is what `allow`
  is for (below).
- A fresh worktree has no installed dependencies. Set `"workgraph": {
  "check": { "setup": "npm ci" } }` to a command that prepares one; it runs
  before the first check in every such worktree, bounded by `timeoutMs`.
  Without it the check usually fails on the base, the guard records
  `unknown`, and it never fires.

The coordinator waits for the temporary checkout to be removed before
reporting the result. With a large dependency tree this can take several
minutes. Cleanup runs asynchronously so lease renewals continue. The
coordinator only unregisters the temporary checkout it created.

**Scope.** The guard reads the plan's `targets` that look like file paths:
no whitespace, no parenthesis, and either a `/` or a file extension.
Symbol names are ignored. A path names a file, a directory (everything
under it), or with a `*` a glob. It applies only when a human approved the
plan at the plan gate. Reviewed work, a plan accepted under `planApproval:
"auto"`, and a plan that names no file path all record `not-applicable`.
A recorded plan keeps at most 20 targets per step.

**A red base.** When the check fails on the result, the coordinator checks
the base tree too. If both fail, the issue escalates with `the check already
fails on the base tree`. Inspect the base log before requesting a revision.
A fresh worktree may need dependencies installed by `check.setup`, or the
work host may be missing a required SDK.

After fixing the environment, resume the issue. The new run retries a
failed base check when it needs the comparison. A restart of the same run
can reuse its failure. Passing results remain reusable for the same tree,
command and setup. The issue keeps each result in a
`workgraph-proof base-receipt` comment.

**Work that changed no file.** Some work is done outside the repository:
a review posted on a pull request, for one. Its result tree is the base
tree, and nothing prepared its workspace, so a check that needs installed
dependencies fails there. No revision can change that, because there is
nothing in the tree to revise. For that one case the base tree's result
is the check's result. When the check fails in the workspace and the
result tree is the base tree, the coordinator reads the check on the base
tree, which runs in a fresh worktree after `check.setup`:

- It passes there: the gate records `pass`. The reason names both
  results, and the stamp's `checkLogSha256` is the hash of the base log.
- It fails there too: a red base, as above.
- It could not run (a failed setup command, for one): the `violation`
  stands, and the revision round goes ahead.

Both results stay on the trail: the receipt from the workspace and the
base receipt. The gate reads the base under `observe` too, so a record
under `observe` is the record that `enforce` would write.

**One revision round, then a human.** A violation under `enforce` is a
blocking finding the coordinator wrote itself. The implementer gets one
revision round to fix it. That round is outside `maxRevisions`, and each
guard gets one per issue. If the same guard still finds a violation on the
next tree, the issue parks with a question:

```text
The weakened-tests guard still finds a violation after one revision round (weakened-tests: test files deleted: test/legacy.test.ts). Reply "allow" to accept these changes, or describe what to change.
```

Answer it with `workgraph_answer_decision`, then approve again:

- The exact answer `allow` accepts the change. That guard records `pass`,
  `allowed by <who answered>` and the files, for the rest of the issue.
  It covers the gate, not one file: a later, different violation of the
  same guard on the same issue passes too.
- Any other answer goes to the next run as instructions, and the guard
  still applies. A planned issue plans again after re-approval, as it does
  after any escalation.

Only a question the coordinator asked can be answered this way. A question
an executor parks is never a guard question, whatever its text says.
`workgraph_override` with `release` clears the spent rounds and the
allowances.

**When a guard cannot tell.** No result tree, a diff git cannot produce, a
red base, a failed setup command, a check that timed out on the base: each
records `unknown` with the reason and blocks nothing. Under `observe` a
violation is recorded as a would-block and the work goes on. `off` skips
the guard. One-shot work is not guarded.

A coordinator killed while a worktree exists leaves an entry behind;
`git worktree prune` clears it. The worktree runs are POSIX only, like the
check.

### The frozen bar

Settings are read from files inside the checkout on every lookup, and
the issue's metadata sits in a database an agent with a shell can reach.
So that an implementer cannot edit what it is judged against, the
coordinator captures **the bar** when it claims an issue and uses only
that copy until the claim ends:

- the risk tier,
- the gate modes, `maxRevisions` and `requireAuthorIndependence` for it,
- the acceptance criteria,
- the check command and its timeout, or the waiver,
- the setup command and the test globs,
- the file paths of the approved plan, when the claim implements one.

The bar is recorded as a `bar-frozen` audit event, with its sha256 in
`workgraph_bar_digest`. A restarted coordinator rebuilds the bar from that
event. On every round of judgment the coordinator compares the frozen bar
with what the issue and the settings say now. A difference is recorded
once as a `bar-changed` event naming the fields (`check`, `criteria`,
`gates.check`, ...), and changes nothing for the run in progress.

A change takes effect at the next claim. To apply a corrected check to
work in flight, release the issue with `workgraph_override` and approve it
again. A planned issue that waits for plan approval is released while it
waits, so the claim that implements the approved plan freezes a new bar.

This narrows the window; it does not move the bar out of reach. In the
default store layout the event and the digest live in the same database
as the issue, inside the checkout, where an agent with a shell can edit
them too. Keeping the database out of the checkout
([Where the store lives](#where-the-store-lives)) puts it one step
further away.

### Outcomes

A close says the work passed its gates. It does not say the work held up.
An **outcome record** is that second answer, written after the close:

| Outcome        | Meaning                                                              |
| -------------- | -------------------------------------------------------------------- |
| `clean`        | The accepted work needed nothing more                                |
| `needed_fixes` | It needed follow-up fixes; `fixRounds` says how many rounds          |
| `abandoned`    | It was dropped or reverted                                           |
| `unknown`      | Nobody could say. Only the core writes this, never a caller          |

`workgraph_record_outcome` is the one writer. It takes `id`, `outcome`,
`fixRounds` and a one-line `summary`, and it needs no executor and no
running coordinator. Each record is a comment,
`workgraph-outcome outcome {json}`, with a compact copy in
`workgraph_outcome` (for example `needed_fixes:2`). Recording again is
allowed: the latest record counts and the earlier ones stay on the trail.
`needed_fixes` with no `fixRounds` is stored as given, and the scorecard
counts it as one round.

**Only gate-closed work is graded.** The tool refuses an issue that is not
closed, one that `workgraph_override` closed, and one whose close left no
stamp, and its error names which. A stamp is written when `tree-binding`
or `check` is evaluated ([Tree binding](#tree-binding)), so with both of
those gates `off` there is nothing to record an outcome against. An
outcome belongs to one close: a record names the run whose stamp it
grades, an issue that is released and closed again starts with none, and
an override release clears the outcome keys.

**A record is not fenced.** It is an annotation on a closed issue. It
changes no lifecycle state, and no lease exists there to check it against.
Anything that can call the tool can write one, the session's own model
included, so the record keeps the reporting actor.

`workgraph_scorecard` counts the issues the gate closed in the last 7 days
(`windowDays` changes the window):

```
Gate-closed issues in the last 7 days: 4
2 of 4 needed nothing
Needed fixes: 1, abandoned: 0, unknown: 0
1 of 4 have no outcome recorded (never counted as clean)
By check: check passed: 1 of 3 needed nothing; check waived: 1 of 1 needed nothing
Worst: wg-12 retry the upload: needed_fixes (2 rounds)
```

- An issue with no record is counted as **none**, never as clean. When
  most counted issues have none, that line is printed first.
- Under ten counted issues it prints counts, never a percentage.
- The split is by the close stamp's `check` field (`passed`, `waived`,
  `failed` for a failing check the gate only observed, and no check), so
  the report shows whether waived work fares worse.
- The worst are listed in order: abandoned, then needed fixes by rounds,
  then unknown.

#### The outcome step

Nothing above happens by itself. Set `WORKGRAPH_OUTCOME` and the
coordinator starts a step of your own after every gate close:

```bash
export WORKGRAPH_OUTCOME='{
  "instructions": "Watch the pull request named in the finalization result until it can be merged. Report how many fix rounds it needed.",
  "timeoutMs": 7200000
}'
# Optional: give the step a skill of yours (the name is a placeholder).
--workgraph-subagents-executor='{
  "enabled": true,
  "options": { "finalizer": { "skills": ["your-watch-skill"] } }
}'
```

The core names no skill and no hosting service, and it never opens, merges
or watches anything itself. It sends the step your `instructions`
unchanged, followed by a separate block it supplies: the issue id, the
close stamp, the finalization result when finalization ran, and one
sentence telling the step to call `workgraph_record_outcome` when it is
done. `timeoutMs` (default 7200000, two hours) is how long the step may
stay silent.

- **It runs after the close and holds nothing.** The issue is closed and
  its lease is gone before the step starts. The step has no lease and no
  heartbeat, the next ready issue is claimed while it runs, and nothing it
  does can fail or delay a close.
- **It runs in the background.** The step is sent to an executor that
  offers a background launch, so a step that waits an hour does not hold
  the foreground slot reviews use.
- **It reports through the tool.** The core never reads the step's result.
  It only learns that the step ended. If the step ended without calling
  the tool, the outcome is `unknown`.
- **Silence is `unknown`.** So is a step that cannot be launched: no
  executor offers a background launch, the launch is rejected, or it is
  not accepted in time. Each records `unknown` with the reason and is
  never retried. A step still silent at its deadline is recorded as
  `unknown` at the next tick, or at the next start. A later report through
  the tool still replaces an `unknown`.
- **A restart loses the step's end, not the step.** A step still inside
  its deadline is left alone at startup: its child may be running and can
  still report through the tool. pi-subagents announces a background run's
  end only to the session that launched it, so after a restart a step that
  does not report ends at its deadline.
- **Only stamped closes get a step.** With `tree-binding` and `check` both
  `off` no stamp is written and no step is launched. The log says so for
  each such close: `outcome step for <issue id> not launched: the close
  wrote no stamp to grade`.

Three costs to know before you turn it on:

- **The step shares the `finalizer` role.** It is sent as a `finalizer`
  run with a background flag, not under a role of its own. The finalizer's
  model tier, `options.finalizer.skills`, the `finalizer` route and an
  executor pin for `finalizer` all apply to both finalization and the
  outcome step. Only the instructions differ.
- **It needs a pi-subagents line the bridge verified.** The bridge offers a
  background launch on pi-subagents 0.41 and 0.89, the two lines whose
  source was read for it. On any other line, 0.34 included, it offers
  none and every close records `unknown` with
  `no executor can run a background outcome step`. The in-session executor
  never offers one.
- **It can work in your checkout.** The step runs where the work was done.
  For work implemented in the chat session that is your own checkout, and
  after the close nothing reserves it: the next issue's base snapshot can
  include whatever the step edited there. The step's end may also show as
  a notice in your chat session.

Fixes the step pushes are not judged again. The close stamp still names
the tree that was accepted, and the outcome's `fixRounds` is the signal
that what landed is not that tree.

## How it works

- **The store** — `src/store.ts`: one SQLite file per repository (WAL
  mode, busy timeout), at `.workgraph/workgraph.db` in the checkout or under
  a central directory (see [Where the store lives](#where-the-store-lives)),
  found by walking up from the session's cwd so worktrees share their
  repository's graph.
  Issues, dependencies, and comments are tables; lifecycle and lease state
  is a per-key-merged JSON metadata column. Cross-process safety is
  SQLite's own locking: a claim is one conditional `UPDATE`, claim-next runs
  under `BEGIN IMMEDIATE`. Nothing in `.workgraph/` is meant to be
  committed — the directory ships its own `.gitignore`. There is no
  background process and no CLI to install.
- **Coordinator** — the protocol-based dispatch loop, using a scheduling
  shell built from a poll timer plus Pi's `agent_settled` idle edge and one
  reentrancy-guarded tick. Each tick: fetch the ready pool (readiness is
  judged by array length, never exit codes), filter to approved lifecycle
  work (plans parked in `plan_review` are never claimable), **discover
  executors first** (no executor → no claim), claim by id under a fresh
  `workgraph-run/` lease, persist intent, and delegate over the protocol.
  Completions are fenced (issue id + workflow-run id + lease epoch) and
  drive the plan gate and the judgment gate: independent review, policy
  application, bounded revisions, fingerprint-based escalation, and a
  policy-approved close. On restart, persisted runs are reconciled —
  re-adopted, completed, or abandoned to the reclaim path.
- **Context injection** — every turn, `before_agent_start` appends a fenced
  `<workgraph>` section to the system prompt: current claim with lease
  countdown, ready count (top 5 rendered, the rest folded into the count),
  plans awaiting review, and the collision-free claiming rules. Per-turn
  re-injection is the compaction-survival workhorse: even when a summary
  drops graph state, the next turn re-adds it fresh. Graph state is cached
  for 10 s per workspace.
- **Compaction takeover** — when Pi compacts the conversation with work in
  flight, pi-workgraph runs the compaction itself so the summary preserves
  the in-flight issue id and title. With nothing claimed — and on every
  failure path — it falls back to Pi's default compaction.
- **Status bar** — current claim, lifecycle phase, executor, and lease
  countdown in the footer, TUI only; headless sessions never touch the UI.
- **Audit trail** — every lease transition is recorded as an issue comment,
  every plan as a `workgraph-plan` comment, and every verdict (and what a
  blocker recheck made of it) as a `workgraph-verdict` comment. See [Audit events](#5-audit-events) below.

Every tool declares sequential execution so lease reads and writes from one
session never interleave; cross-process concurrency is the store's locking,
and is exactly what the race suites exercise.

## The Lease Convention

**Convention-Version: 2**

This section is the interop contract. It is versioned independently of the
package: protocol changes bump the `Convention-Version` line above, not just
the npm semver. Version 2 moved the home of the state from the beads (`bd`)
database to this package's own SQLite store; the key names, value shapes,
and invariants are unchanged. A third-party tool (any harness, not just
Pi) can respect or detect pi-workgraph leases by reading
`.workgraph/workgraph.db` (read-only) and implementing what follows. Every
stated invariant is tied to a test in this repository via an HTML comment in
this document's source.

### 1. Metadata fields

Lease state lives in three issue-metadata keys. These key names are
**frozen**: renaming one is a breaking protocol change.

| Key                | Type    | Meaning                                               |
| ------------------ | ------- | ----------------------------------------------------- |
| `lease_holder`     | string  | Worker identity of the current holder                 |
| `lease_epoch`      | integer | Fencing token — monotonic per issue, **never resets** |
| `lease_expires_at` | string  | Lease expiry, RFC3339 UTC at **second** precision     |

`lease_holder` values are **opaque strings** — compare them for equality,
never parse meaning out of them. Two shapes appear today: the initiating
session's worker identity (`{user}@{host}/{short-session-id}`) for direct
tool claims, and `workgraph-run/{id}` (a generated workflow-run identity
whose lifetime is the run's, not the initiating session's) for coordinator
claims. This is a semantics note about the _values_, not a key change —
the keys above stay frozen.

A leased issue as returned by the store's `show` (abridged; the `metadata`
column is the JSON object shown):

```json
{
  "id": "wg-0qz",
  "title": "implement retry backoff",
  "status": "in_progress",
  "priority": 2,
  "issue_type": "task",
  "assignee": "garen@sandbox/1f3a9c2e",
  "updated_at": "2026-08-06T13:16:02.418Z",
  "metadata": {
    "lease_epoch": "3",
    "lease_holder": "garen@sandbox/1f3a9c2e",
    "lease_expires_at": "2026-08-06T13:21:01Z"
  }
}
```

Readers must normalize: metadata values round-trip exactly as written, and
writers stamp the epoch as a string — treat `lease_epoch` as an integer
however it round-trips (`Number(...)`), and treat a missing/garbled epoch
as `0` (a never-leased issue).

### 2. Invariants

Metadata merges are **last-writer-wins per key**, so the fencing token is
what makes the protocol safe. These invariants are load-bearing:

<!-- Tested: test/race.test.ts — "8 concurrent claims -> exactly 1 winner, final assignee matches" -->

1. **The store's atomic claim is the mutex.** Acquisition is one
conditional `UPDATE` (`claim`, or `claimNext` under `BEGIN IMMEDIATE`),
which SQLite serializes across processes: N concurrent claims produce
exactly one winner.
<!-- Tested: src/lease.test.ts — "stamps the lease trio on first acquire: epoch 1, holder, RFC3339 expiry" -->
2. **Acquisition is claim, then stamp, then verify.** After the atomic
claim, the holder writes all three lease keys in one metadata update
(epoch = current epoch + 1), then re-reads the issue and verifies its
holder and epoch landed. Same-key metadata races are last-writer-wins, so
post-write verification — not pretended atomicity — closes the window.
A holder that fails verification walks away (`lost-acquisition-race`).
<!-- Tested: src/lease.test.ts — "re-acquire by the same worker is a renewal — the epoch does NOT double-increment" -->
3. **Same-holder re-acquire is a renewal.** The claim is idempotent per
actor; re-acquiring an issue you already hold must not double-increment
the epoch.
<!-- Tested: test/fencing.test.ts — "a SIGSTOP'd holder that wakes after reclaim aborts its write; the issue stays with the reclaimer" -->
4. **Every holder write is fenced.** Before any write to a lease-held issue
(renew, release, close), the holder re-reads the issue and verifies that
`lease_epoch` equals its held epoch and `lease_holder` is still itself.
A stale holder that wakes up after a reclaim finds a higher epoch and
must abort — do not continue the issue, do not "release" it out from
under the new holder.
One write is not fenced, on purpose: an [outcome record](#outcomes). It is
an annotation on an issue that is already closed, where no lease exists to
check, and it changes no lifecycle state.
<!-- Tested: src/lease.test.ts — "extends the expiry at the same epoch" -->
5. **Heartbeat = fenced expiry push.** Renewal verifies the epoch, then
rewrites `lease_expires_at` to `now + TTL` at the same epoch. Because
every metadata write bumps `updated_at`, a live worker's issue
always looks fresh to the staleness sweep. If a retry starts in the
same process, cleanup by the previous run can only remove a heartbeat
that matches its own epoch and holder.
<!-- Tested: test/reclaim.test.ts — "SIGKILL'd worker's lease is reclaimed within TTL + poll + tolerance, with audit" -->
6. **Reclaim = epoch + 1, assignee overwrite, verify.** Takeover of an
expired lease writes the epoch bump and the assignee overwrite in ONE
statement, so there is no window where the assignee moved but the epoch
did not. Reclaimers race on last-writer-wins metadata; post-write
verification elects exactly one winner — the loser walks away.
<!-- Tested: src/lease.test.ts — "clears assignee + holder/expiry, reopens, audits — and the epoch survives" -->
7. **Release keeps the epoch.** Voluntary release clears the assignee,
reopens the issue, and unsets `lease_holder`/`lease_expires_at` — but
`lease_epoch` stays on the issue. The fencing token is monotonic per
issue and never resets across release/re-acquire cycles.
<!-- Tested: src/lease.test.ts — "epoch stays monotonic across repeated reclaim cycles (3 reclaims = 3 increments)" -->
8. **Epoch gaps are legal.** The epoch is read fresh from the issue at every
   acquire (never cached), so retries cannot double-increment — but nothing
   requires density. Monotonicity is the invariant, not density.

### 3. Detection query

Expiry detection is dual-condition **by design** (the clock-skew guard):

```text
Stage 1 — store-side staleness filter (the store's clock):
  listInProgressUpdatedBefore(cwd, <now - TTL>)   — status in_progress AND updated_at < cutoff
```

then, client-side for each result:

```
Stage 2 — Date.parse(metadata.lease_expires_at) < now  (the holder's clock)
```

Why both: a heartbeating worker bumps `updated_at` on every renewal, so live
workers never appear in stage 1; and stage 2 confirms against the expiry the
holder actually wrote. A skewed clock must beat BOTH conditions before work
is stolen mid-flight. The cutoff is rounded UP to the next second (lease expiries are stamped at
second precision) so flooring doesn't hide a just-expired lease.

<!-- Tested: src/lease.test.ts — "legacy no-lease claims are flagged expire-detected once, never reclaimed" -->

Stale `in_progress` issues with **no** lease metadata (claimed by a human or by a
tool that predates leases) are flagged
with an `expire-detected` audit record but **never auto-reclaimed** —
stealing a human's claim is worse than a stalled issue.

### 4. How to coexist

- **A tool that respects leases** (writes to issues that may be leased)
  checks the fencing epoch before every write: re-read the issue, compare
  `lease_epoch` to the epoch it holds, abort on mismatch. Follow the
  invariants above and two implementations can safely share one graph.
- **A tool that merely detects leases** treats the three metadata keys as
  reserved: never write `lease_holder`, `lease_epoch`, or
  `lease_expires_at` yourself, and treat an issue whose
  `lease_expires_at` is in the future as actively held even if your own
  bookkeeping says otherwise.
- **Claims without lease metadata are never auto-reclaimed** — extend the
  same courtesy in your implementation.

### 5. Audit events

The store keeps no interaction log of its own, so every lease transition
self-emits an audit record as an issue comment:

```
workgraph-lease <kind> <JSON details>
```

Read the trail back with `listComments` (or `workgraph_status`) and grep
for the `workgraph-lease` prefix. The seven lease kinds:

| Kind                    | Emitted when                                                                       |
| ----------------------- | ---------------------------------------------------------------------------------- |
| `claim`                 | A lease was acquired (first stamp at a new epoch)                                  |
| `renew`                 | A heartbeat pushed the expiry (sampled 1-per-10 per issue to keep trails readable) |
| `release`               | A holder voluntarily released the issue                                            |
| `expire-detected`       | The sweep found a stale claim with no lease metadata (flagged, never reclaimed)    |
| `reclaim`               | An expired lease was taken over (records old holder, old/new epoch)                |
| `lost-acquisition-race` | A claim's lease stamp was overwritten before verification                          |
| `fencing-loss`          | A holder's heartbeat discovered its lease was reclaimed                            |

The coordinator and tools add lifecycle kinds under the same prefix —
among them `approve`, `plan-critique` (a critic's gaps were recorded
against a plan), `plan-critique-unavailable` (a critique was attempted and
the plan parked without one, with the reason), `plan-review` (a plan was
parked for a human), `plan-approved`, `plan-rejected`,
`revision-requested`, `workspace-changed` (the workspace no longer matched
the recorded result tree and was snapshotted again), `bar-frozen` (the bar
a run is judged against, captured at claim), `bar-changed` (the issue or
the settings no longer match it; the run keeps the frozen bar),
`recheck-failed` (a second look at a reviewer's blocking findings could
not be obtained, with the reason; the blockers stand), `decision-needed`
(a run, or a diff guard, parked a question for a human; a guard's names
its `gates`), `decision-answered` (with `allowed` when the answer accepted
a guard's violation), `escalated`, `judgment-closed`, `outcome-launched`
(an outcome step was accepted for a closed issue, with its execution id
and deadline), and `outcome-recorded` (an outcome was written, by the tool
or by the core as `unknown`). A `run-completed` event for an implementation or a
revision carries `workspacePath` and, when a snapshot was taken, its
`tree`; a restarted coordinator rebuilds the run from it.
Audit writes never block lease operations: the protocol stays correct
without the trail, and a broken audit surface must not take claiming down
with it.

Three more trails ride the same comments under their own prefixes.
`workgraph-verdict` holds each reviewer verdict as it was reported, and
after it a `recheck` record when the blocker checks changed or questioned
it (see [Criteria and blockers](#criteria-and-blockers)). The verdict is a
write judgment waits on: one that cannot be recorded escalates the run,
and so does a recheck record that takes a blocker away.
`workgraph-proof` holds each gate result (see [Gates](#gates)), which like
the audit trail never blocks, and two records that do: the check receipt
(see [The check](#the-check)) and the close stamp (see
[Tree binding](#tree-binding)). A receipt or a stamp that cannot be
recorded escalates the run.
`workgraph-outcome` holds each [outcome record](#outcomes), written after
the close; nothing waits on it.

## Experimental: Control-Plane Protocol v1

> **Experimental — may change without semver ceremony until 1.0.** Unlike
> the Lease Convention above (frozen at Convention-Version 1 and safe to
> implement against today), everything in this section ships and is tested
> as of 0.2.0 — `src/protocol.ts` implements these tables name-for-name —
> but until 1.0 it may still change in any release.

pi-workgraph is a durable, harness-neutral work **control plane**: it owns
only the state and invariants that must survive agents, sessions,
harnesses, and machines — work, dependencies, atomic claims, expiring
leases, fencing, the lifecycle from approved work through implementation,
judgment, revision, and acceptance, and the audit trail. Execution is
delegated through versioned protocol envelopes; the core never executes
model work itself and requires no specific executor runtime. Three
invariant pins in `test/invariants.test.ts` hold this contract in place
(landed as expected-failure pins in phase 0; all three flipped to plain
tests as their delivering phases shipped).

### 1. Durable lifecycle metadata

The store's native statuses stay simple (`open`, `in_progress`, `blocked`,
`closed`); lifecycle phase is workgraph semantics, stored in namespaced
issue metadata:

| Key                             | Meaning                                                                                                                     |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `workgraph_lifecycle_version`   | Lifecycle schema version, initially `1`                                                                                     |
| `workgraph_phase`               | `draft`, `ready`, `planning`, `plan_review`, `implementing`, `reviewing`, `revising`, `verifying`, `accepted`, or `escalated` |
| `workgraph_operation`           | Display-only JSON with the operation, start time and optional failure reason. Read only for the matching run, lease epoch and phase. |
| `workgraph_workflow_run_id`     | Stable ID covering planning, implementation, and all judgment/revision attempts for one claim                               |
| `workgraph_executor_id`         | Selected executor adapter                                                                                                   |
| `workgraph_attempt`             | Current implementation/revision attempt number                                                                              |
| `workgraph_risk_tier`           | Policy input such as `low`, `medium`, or `high`                                                                             |
| `workgraph_workflow_class`      | Execution topology: `oneshot`, `reviewed` (default), or `planned`                                                           |
| `workgraph_active_execution_id` | Executor-specific active run ID, when accepted                                                                              |
| `workgraph_author_provenance`   | Compact JSON describing effective harness, profile, provider, and model                                                     |
| `workgraph_last_verdict`        | Compact verdict summary and durable audit-event reference                                                                   |
| `workgraph_failure_fingerprint` | Hash used to detect a repeated failed attempt                                                                               |
| `workgraph_plan_summary`        | Compact plan summary; the full plan lives in the `workgraph-plan` comment trail                                             |
| `workgraph_planner_provenance`  | Compact JSON describing the planner's effective harness, provider, and model                                                |
| `workgraph_plan_approved`       | `true` once a human approved the recorded plan; the next claim implements it (cleared on re-approve)                        |
| `workgraph_plan_feedback`       | Feedback from a rejected plan, carried on the next planner request and consumed by the next recorded plan                   |
| `workgraph_workspace_path`      | The directory the implementer reported its work in; the base below belongs to this path                                     |
| `workgraph_base_commit`         | The commit the work started from: a snapshot of a shared checkout, or an isolated executor's reported base revision         |
| `workgraph_base_tree`           | The tree of `workgraph_base_commit`                                                                                         |
| `workgraph_result_commit`       | The snapshot commit of the latest implementation or revision result                                                         |
| `workgraph_result_tree`         | The tree of `workgraph_result_commit`: what the verdict judges                                                              |
| `workgraph_accepted_tree`       | The tree the close stamp accepted                                                                                           |
| `workgraph_finalized_tree`      | The tree after finalization, written only when finalization changed it                                                      |
| `workgraph_check`               | The issue's check command, a string (see [The check](#the-check))                                                           |
| `workgraph_check_waiver`        | Why no check applies to the issue, in the approver's words; never set together with `workgraph_check`                       |
| `workgraph_bar_digest`          | The sha256 of the bar frozen at the latest claim (see [The frozen bar](#the-frozen-bar))                                    |
| `workgraph_guard_rounds`        | The [diff guards](#diff-guards) whose one revision round is spent on this issue, comma-joined                               |
| `workgraph_guard_allowed`       | The diff guards a human allowed for this issue, comma-joined                                                                |
| `workgraph_guard_allowed_by`    | Who gave the latest allowance                                                                                               |
| `workgraph_decision_gate`       | The diff guards a pending decision is about; empty for a question an executor asked                                         |
| `workgraph_outcome`             | The latest [outcome](#outcomes) recorded for the close, compact: `clean`, `needed_fixes:2`, `abandoned`, `unknown`          |
| `workgraph_outcome_status`      | `pending` while an outcome step is expected to report, `recorded` once an outcome exists                                    |
| `workgraph_outcome_execution_id` | The execution of the outcome step launched for the latest close                                                            |
| `workgraph_outcome_deadline`    | ISO time after which a pending outcome is recorded as `unknown`                                                             |

The review phase was first stored as `judging`. An issue that still carries
that name reads as `reviewing`, and its next transition writes the new name,
so no store needs a rewrite. A version of pi-workgraph from before the
rename does not know `reviewing`: run one version against a store.

The seven tree keys, the three check keys, the four guard keys and the
four outcome keys are scalar strings (see [Tree binding](#tree-binding)). A
cleared key holds an empty string. The guard keys outlive a claim; only an
override release clears them. The outcome keys describe one close, and an
override release clears them too.

### 2. State transitions

```text
draft --approve--> ready --claim (planned)--> planning
draft --approve--> ready --claim (reviewed/oneshot)--> implementing
planning --plan recorded (plan approval required, the default)--> plan_review (lease released)
plan_review --workgraph_approve_plan approve--> ready --claim--> implementing (plan attached)
plan_review --workgraph_approve_plan reject--> ready --claim--> planning (feedback attached)
planning --plan accepted (plan approval auto)--> implementing
planning --failed/invalid plan--> escalated
implementing --oneshot success--> verifying --> accepted --> closed
implementing --oneshot failure/blocked--> ready (promoted to reviewed)
implementing --implementation completed--> reviewing
implementing --failed/blocked--> revising | escalated
reviewing --review gate blocks (enforce, a reviewer blocker left after the citation check and the recheck)--> revising
reviewing --criteria-evidence gate blocks (enforce, an unmet criterion)--> revising
reviewing --criteria-evidence gate blocks (enforce, a criterion unanswered)--> reviewing (reviewed again, then escalated)
reviewing --both gates pass (or observe)--> verifying
reviewing --review gate off (no review requested)--> verifying
reviewing --verdict record could not be written--> escalated
reviewing --tree-binding gate blocks (enforce, no base or result tree)--> escalated
reviewing --workspace changed during review, during the blocker recheck, or after the verdict--> reviewing (new result tree, reviewed again)
verifying --close stamp could not be written--> escalated
revising --new execution accepted--> revising
revising --implementation completed--> reviewing
verifying --pass--> accepted --close--> closed
verifying --fail--> revising | escalated
any active phase --lease lost--> stale result rejection + reclaim path
any active phase --human override--> closed, with actor and reason audited
```

<!-- Tested: test/invariants.test.ts — "successful implementation cannot close the issue directly" (pinned in phase 0, flipped in phase 3) -->

Successful reviewed/planned implementation transitions to judgment. A
successful low-risk one-shot follows the explicit verification/acceptance
tail and closes without independent review. Policy-approved judgment, that
one-shot tail, a final verifier, or an explicit audited human override may
close.

<!-- Tested: test/invariants.test.ts — "release without a tracked lease is rejected, not silently performed" (pinned in phase 0, flipped in phase 1) -->

Every state-changing result is fenced: a completion, verdict, cancellation,
or promotion is ignored unless its issue ID, workflow run ID, and lease
epoch still match the store. The coordinator never releases an issue unless
this process holds its tracked lease.

### 3. Protocol channels

Versioned execution envelopes (`protocolVersion: 1`; every message includes
`messageId`, `occurredAt`, and the relevant correlation identifiers) travel
over these Pi event-bus channels in the first transport:

| Channel                           | Direction        | Purpose                                                                         |
| --------------------------------- | ---------------- | ------------------------------------------------------------------------------- |
| `workgraph:v1:executor:discover`  | core → adapters  | Request capability offers                                                       |
| `workgraph:v1:executor:offer`     | adapter → core   | Advertise identity, roles, isolation, capacity, and supported profile semantics |
| `workgraph:v1:run:request`        | core → adapter   | Request an implementation, review, revision, or verification run                |
| `workgraph:v1:run:accepted`       | adapter → core   | Bind the workflow request to an executor run                                    |
| `workgraph:v1:run:rejected`       | adapter → core   | Reject before starting, with a stable reason code                               |
| `workgraph:v1:run:progress`       | adapter → core   | Advisory progress; never a durable transition by itself                         |
| `workgraph:v1:run:completed`      | adapter → core   | Return structured result, artifacts, evidence, and provenance                   |
| `workgraph:v1:run:cancel`         | core → adapter   | Interrupt a run after release, fencing loss, shutdown, or policy decision       |
| `workgraph:v1:run:cancelled`      | adapter → core   | Acknowledge cancellation                                                        |
| `workgraph:v1:run:status-request` | core → adapter   | Reconcile a persisted active run after restart                                  |
| `workgraph:v1:run:status`         | adapter → core   | Report active, terminal, missing, or unreachable                                |
| `workgraph:v1:activity`           | core → observers | Publish canonical lifecycle changes for UI/presence adapters                    |

<!-- Tested: test/invariants.test.ts — "with no executor available, a dispatch tick claims nothing" (pinned in phase 0, flipped in phase 2) -->

Dispatch must discover an eligible executor **before** claiming work: no
executor means no claim, and a missing or incompatible executor leaves the
issue ready.

Two optional fields carry [tree binding](#tree-binding) across the
protocol:

- `run:completed` may include `workspace: { path, baseRevision? }`. An
  implementer sets `path` to the directory it wrote in; an isolated
  executor adds the revision that directory was cut from. An adapter that
  omits `workspace` stays valid, and its work is taken to be in the
  coordinator's own checkout. When the field is present it is validated: a
  `workspace` without a non-empty string `path` fails the whole message.
- `run:request` carries `workspace.baseRevision` (the base commit, or `""`
  when none was recorded) and, on reviewer, revision and finalizer
  requests, `workspace.path`, `workspace.baseTree` and `workspace.tree`.
  An adapter that receives `workspace.path` runs the role in that
  directory.

Consume the schemas without the extension via the `pi-workgraph/protocol`
subpath export — see [Protocol-only usage](#protocol-only-usage).

### 4. Legacy compatibility

Issues without `workgraph_lifecycle_version` are legacy issues. They remain
readable. The first `workgraph_approve` (or compat-mode claim) initializes
lifecycle metadata in one non-destructive write that preserves every
pre-existing key.
Automatic dispatch of legacy issues requires the **explicit opt-in
compatibility setting** `workgraph-compat-legacy-issues` — it is never an
implicit default — and logs a once-per-session warning naming the setting
and its effect. A legacy issue carrying a live lease is respected and never
claimed, under either setting.

### 5. The planner tier

An issue approved with workflow class `planned` is claimed into `planning`
when eligible planner and implementer executors are both available. By
default the recorded plan then parks in `plan_review` for a human (see
[Plan, approve, build](#plan-approve-build)); once approved, the next claim
goes to an implementer with the plan attached as the optional `plan` field
on `run:request` (and on every revision of it). A rejected plan's feedback
rides the next planner request as the optional `feedback` field.

Planning is selected per issue, not globally from executor availability.
`reviewed` and `oneshot` work go straight to implementation even when a
planner is online. `planned` work never silently degrades: without both a
planner and implementer it remains unclaimed in `ready`.

Four rules the code enforces, each with a reason:

- **Never plan what cannot be built.** The tick only enters `planning` if
  the same discovery round also produced an implementer. Otherwise a
  planner-only offer set would plan, find nobody to implement, hand the
  issue back, and re-plan forever.
- **Failure escalates; it never degrades.** A planner that reports
  `failure`/`blocked` or returns an unparseable plan escalates the issue to
  `blocked` — it does _not_ fall through to an unplanned implementation.
  Silently implementing without the plan would look identical to success
  while being the exact thing the operator wanted to prevent. Recover via
  re-approve, as with any escalation.
- **A plan is evidence, not authority.** The core never interprets steps,
  and a planner's refined `acceptanceCriteria` is recorded in the plan
  trail rather than overwriting the approved criteria on the issue — a
  planner that could rewrite its own bar would defeat the judgment gate.
  The one thing the core reads is the file paths among a plan's `targets`,
  and only once a human approved the plan: the `scope`
  [diff guard](#diff-guards) holds the change to them. Planner prompts ask
  for repository-relative paths for that reason. The same holds for a
  [plan critique](#plan-critique-optional): its gaps are recorded beside
  the plan for the human at the gate, the core never acts on them, and the
  implementer's request does not carry them.
- **Legacy issues never plan.** Their compatibility entry is
  `implementing`, so compat-mode dispatch stays predictable.

One workflow run spans the whole chain: planner, implementer, and every
judgment sub-run share a lease, a `workgraph_workflow_run_id`, and a fencing
triple. A crashed planner is not re-adopted on restart — there is no partial
work to protect — it is abandoned, and the TTL sweep resets `planning` →
`ready` for a clean re-plan.

Model tiering (a judgment-heavy model plans, a fast one implements, and an
independent model reviews) is configured once with
[`--workgraph-tiers`](#model-tiers) and consumed by the **executor
adapters**, never by the core: the coordinator selects by role and
validates reported provenance, and deliberately does no model routing (see
`src/policy.ts`). An adapter that maps role → model gets tiering; the judgment gate's
`requireAuthorIndependence` then enforces that the reviewer differs from the
author on every required provenance axis (model by default for
medium/high risk).

### 6. Optional executor: the pi-subagents bridge

> **Experimental and version-gated.** The bridge talks to
> [pi-subagents](https://github.com/fitchmultz/pi-subagents) **by event
> names only** — it imports zero pi-subagents code and this package
> declares no pi-subagents dependency in any block (CI enforces it).
> Because those event names are not a declared public API, the adapter
> validates the _installed_ upstream package version (a package.json read,
> never an import; upstream advertises no version on its bus). By default
> any installed version bridges; set `versionRange` to gate strictly.
> Expect breakage across upstream minor versions until upstream adopts the
> generic protocol.

The bridge ships **disabled**. Opt in explicitly:

```bash
# flag (or env WORKGRAPH_SUBAGENTS_EXECUTOR)
--workgraph-subagents-executor=true
# or pin an accepted upstream major.minor range (optional strict gate):
--workgraph-subagents-executor='{"enabled":true,"versionRange":"0.34"}'
```

When configured and version-gated, it answers discovery as
`executorId: "pi-subagents"` offering `planner`, `implementer`, `reviewer`,
`revision`, and `plan_critic` roles with `isolation: "worktree"` and a
priority above the in-session adapter — an operator who opted in prefers
isolated background workers. Unconfigured, the bridge is **never
registered**: an unconfigured extension answers discovery with no subagents
offer and holds zero bus subscriptions (a double gate — index.ts never
calls the register function, and the register function re-checks config
itself).

Hosts that set `WORKGRAPH_OBSERVE_CHILDREN=1` receive usage on
`workgraph:observer:child` at worker completion. Each `calls` packet has
an `offset` and up to 20 assistant turns with the observed model, provider,
timestamp, stop reason, token counts and estimated USD when available.
The final `usage` packet gives the execution total and `callCount`. Count
the turns once and use the total as a fallback if the turns are incomplete.
The usage packets exclude prompts, responses and tool contents.

If pi-subagents removes messages from a completed result, the adapter
can recover counters from the child session below the current Pi session.
It checks the file owner, limits reads to 16 MiB and requires the token
and cost sums to match the worker total. If any check fails, the adapter
keeps the total alone. This observation is optional and cannot fail a run.

Bridge semantics:

- **Supervisor decisions pause the workflow.** A detached child produces an
  explicit blocked decision request, not a failed implementation to judge.
  The coordinator saves the question, parks the issue in Escalated, and keeps
  the revision limit unchanged. `workgraph_status` shows the question;
  `workgraph_answer_decision` records the answer, and `workgraph_approve`
  resumes the issue: every later run of it (implementer, reviewer, revision)
  receives the question and the answer and reuses the retained checkout.
  Detached children are interrupted by run ID; an interrupt receipt alone is
  not confirmation that the child stopped. Without a confirmed exit, resuming
  remains blocked. This lifecycle uses the pi-subagents foreground completion
  event verified against 0.41; older or incompatible runtimes may require a
  manual worker stop before recovery.

- **Self-acceptance is never judgment.** A pi-subagents run can finalize
  with a parent-controlled self-review (`acceptance` ledger). The bridge
  maps that to implementation-completion evidence at most; a reviewer
  verdict is emitted only from a **separately launched** reviewer run's
  structured output.
- **Reported provenance.** Completions carry the model upstream _reported
  using_, never the one requested; the provider is split off only when the
  `provider/id` format is unambiguous. They also carry `context`, the
  context the run was launched with: always `fresh`.
- **A recheck is a second launch.** A reviewer request that carries
  `recheck` gets a task listing the numbered blockers instead of the
  review instructions, and its structured output rides the completion as
  `recheck`, never as a verdict.
- **A plan critic judges a plan, never an implementation.** `plan_critic`
  runs launch the upstream `reviewer` profile by default (upstream ships no
  plan-critic profile), in the source checkout like the planner. The task
  says that no implementation exists and asks one question: what would an
  implementer who receives only this plan have to guess? Route the role to
  another profile with `routes.planned.plan_critic`. Its structured output
  rides the completion as `critique`, never as a verdict.

The adapter accepts up to four runs and queues their foreground calls, launching
one at a time because pi-subagents permits only one foreground call per session.
Queued executions remain cancellable. An [outcome step](#the-outcome-step) is
the one run that is not a foreground call: it is launched in the background at
once, is never queued, and takes none of the four slots. Executor launch failures are escalated
with their original error; a failed review or finalizer does not become a
generic structured-output parsing error.

Every worker task includes Node.js guidance for ad hoc file processing and test
report summaries. Reporting helpers run separately from builds/tests and request
a 60-second shell timeout; repository build/test commands keep their own finite
timeouts. This guidance is included in the child task itself, including planner,
reviewer, and finalizer tasks, so it does not depend on inherited coordinator
prompts. Changes apply to newly launched coordinator sessions.

The bridge uses named upstream profiles and can route them by workflow class
and role without hard-coding model IDs into the control plane:

```bash
--workgraph-subagents-executor='{
  "enabled": true,
  "routes": {
    "oneshot": { "implementer": "economy-worker" },
    "reviewed": {
      "implementer": "worker",
      "reviewer": "reviewer",
      "revision": "fixer"
    },
    "planned": {
      "planner": "planner",
      "implementer": "worker",
      "reviewer": "reviewer",
      "revision": "fixer",
      "plan_critic": "reviewer"
    }
  }
}'
```

Configure the named profiles' model, thinking level, and fallbacks in Pi or
pi-subagents settings. The bridge was contract-tested against pi-subagents
0.34.8; other major.minor lines remain fail-closed until re-verified.
Background launch, which only the [outcome step](#the-outcome-step) uses,
was verified separately by reading the published source of 0.41.0 and
0.89.1, and the bridge offers it on the 0.41 and 0.89 lines only.

**Activity events**: the coordinator publishes `workgraph:v1:activity` on
every canonical lifecycle change it commits (claim, phase transition,
verdict, escalation, close) — strictly after the corresponding write, for
UI/presence/kanban observers only (nothing in-core subscribes). Coverage
gap by design: the expiry sweep's reclaims and restart recovery's
re-adopt/abandon paths emit no activity — observers needing those must
read the audit comment trail.

Executors may also publish `workgraph:v1:run:progress` for display-only
updates. The Pi adapter includes the role, reported model, current tool note,
and a bounded snapshot of visible worker output when upstream provides it.
Acceptance does not imply that a worker has started. The serial Pi subagents
adapter reports optional `executionState` (`queued` or `starting`) and
`queuePosition` on acceptance. Progress events report `queued`, `starting`, or
`working`; queued positions update as jobs leave the queue. These fields are
display-only and do not change coordinator scheduling or lifecycle state. Older
adapters may omit them, so observers must treat missing state as unknown.

These updates are advisory; they are never acceptance evidence or lifecycle
transitions. Observers own their transport, filtering, and presentation.

**Remote transports**: the protocol can cross machines through a conforming
transport adapter — see the
[Agent IRC transport adapter contract](docs/agent-irc-transport.md)
(documented, deliberately not implemented here).

## Development

For work that spans Pi, the daemon, the terminal and Rex, see the
[Workgraph repository guide](https://github.com/gjtorikian/workg/blob/main/docs/daily-use.md#where-to-make-changes).
It covers component ownership, checks and how to give a new agent context.

```bash
npm ci
npm run typecheck
npm test            # full suite, serial (vitest run --no-file-parallelism)
```

The cross-process suites (`test/race.test.ts`, `test/fencing.test.ts`,
`test/reclaim.test.ts`) spawn real worker child processes on the TypeScript
entrypoint via Node's native type stripping — running the test suite needs
**Node ≥ 22.18** (consumers of the package don't: Pi's loader transpiles the
source itself). Timers are compressed (2 s TTLs), so the whole suite runs
in about half a minute.

## Credits

- [beads](https://github.com/gastownhall/beads) — the work graph this
  package was first built on (through 0.3.x); its atomic claim and
  dependency-aware ready query shaped the store's contract.
- pi-beads-extension — prior art for work-graph context injection in Pi;
  its patterns (and bugs) shaped this package's injection rules.
- [@mancioshell/pi-board-agent](https://www.npmjs.com/package/@mancioshell/pi-board-agent)
  — the lockfile-before-claim idea that inspired the lease design.
- The "opusplan" Claude Code tip — the plan-approve-build shape.

## License

[MIT](./LICENSE)

### Caller-defined finalization

A host that reserves delivery for a human can set issue metadata
`workgraph_delivery=manual` before dispatch. In that mode the coordinator
instructs executors to work locally, retains the normal planning, check and
review rules, and skips both configured finalization and the background
outcome step. The host can use the accepted tree and proof stamp for a
separate, explicit delivery command. Issues without this marker keep the
configured behavior.

Set `WORKGRAPH_FINALIZATION` to JSON containing `instructions` and an optional
`timeoutMs` (default 3600000). After verification, the coordinator dispatches a
`finalizer` role with those instructions and a structured result schema. It closes
the issue only when both the execution and the result report success. A missing
executor, malformed result, or blocked/failed result escalates the issue.

The core defines no skill names, hosting service, or publication task. Results
contain `outcome` (success/blocked/failure), `summary`, optional `artifacts`, and
opaque `data`. The result is stored in `workgraph_finalization_result`;
`workgraph_finalization_status` reports progress. UIs may supply their own presets.

The Pi subagents adapter accepts per-role `options` alongside `routes` in
`WORKGRAPH_SUBAGENTS_EXECUTOR`: opaque `model`, optional `thinking` (requires
an explicit model), and `skills` names. Thinking is encoded using Pi's model
suffix. Explicit skills are passed via Pi's native skill selection.

The adapter creates one retained Git worktree for every implementer run,
whether or not finalization is configured, on a branch named
`workgraph/<issue>-<key>`. Its completion reports that worktree as the
`workspace`, and review, revision and finalization run in it. New worktrees
start from the source checkout's current commit; staged, unstaged, and
untracked changes stay in the source checkout. This needs a git repository
with at least one commit: in any other directory the adapter rejects the
implementer request and the issue returns to the ready pool. A reviewer,
revision or finalizer whose request names `workspace.path` runs in that
directory without a worktree of its own, which is how a bridged reviewer
judges an implementation done in the chat session's checkout.

The checkout of that worktree is outside the repository, at
`$XDG_STATE_HOME/pi-workgraph/runs/<repository>/<run>/checkout`. When
`XDG_STATE_HOME` is not set, the root is `~/.local/state`. A manifest in
Git's common directory (`.git/workgraph/runs/<run>/workspace.json`) records
the path. The checkout is not in `.git/` because Jest and Vite ignore each
file that has `.git` in its path, so the tests of the project do not run
there. The checkout has no parent folder in common with the source
checkout, so it does not use the `node_modules` of the source checkout: the
implementer installs the dependencies in the worktree. A run that an
earlier version started keeps its checkout in
`.git/workgraph/runs/<run>/checkout`.

Pi keeps the workflow branch and its manifest. With an active
[workgraphd](https://github.com/gjtorikian/workgraphd) host, a confirmed
merge can retire the clean linked checkout for that delivery. The host
skips active work and checkouts containing edits, untracked files or
ignored files. Run `workg show REF` for the result. Standalone Pi leaves
the checkout in place.

The host records the original path, branch, base and retained commit in
`worktree-removed.json` beside the manifest. A later implementation can
reattach that exact branch. If the branch moved, inspect it before resuming.
Use `git worktree list` to find retained checkouts and
`git -C <path> status --ignored` to check their contents. Git can discard
ignored files during manual worktree removal.
Accepted plans are included in every downstream task. Pi executor children retain
workgraph tools but do not start additional coordinators or recovery sweeps.

Finalization runs before the close and holds the lease until it is done. Work
that should start after the close, such as waiting on a pull request, belongs in
the [outcome step](#the-outcome-step), which shares the `finalizer` role and its
options.

Finalization is opt-in. Existing runs without it keep their previous behavior.
Interrupted verification/finalization is parked for operator recovery; it is
never automatically repeated, since its external effects may already have happened.
After an unacknowledged cancellation the lease is left to expire. Inspect the
retained worktree and any external result before overriding or reapproving work.

Dashboard issue controls can emit `workgraph:ui:issue-halted` after persisting
a fresh lease epoch and `workgraph_halted=true`. The coordinator detaches only
that issue and ignores it during dispatch; the subagent adapter rejects delayed
requests from its old epoch. The dashboard then uses the normal cancellation
protocol and waits for acknowledgement. Resuming clears the halt flag and
claims a new workflow run. Optional `workspace.sourceWorkflowRunId`, derived
from `workgraph_workspace_run_id`, reuses the retained checkout from an earlier
run while keeping the new run identity and lease epoch for result fencing.
