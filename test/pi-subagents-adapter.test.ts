import { execFileSync } from "node:child_process";
/**
 * Contract tests for the OPTIONAL pi-subagents bridge (spec-phase-5):
 * registration gating (config + version gate, zero subscriptions when
 * unconfigured), role mapping, reported provenance, the self-acceptance
 * exclusion (invariant 6), cancel semantics, and two-executor selection
 * determinism. Both sides are faked — the workgraph protocol drives the
 * bridge directly, `test/helpers/fake-subagents.ts` speaks the harvested
 * upstream event names — so every mapping is exercised WITHOUT pi-subagents
 * installed (the package must never appear in a dependency block).
 *
 * Run via `npm run test:adapter`.
 */
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  registerInSessionExecutor,
  IN_SESSION_EXECUTOR_ID,
} from "../src/adapters/in-session.ts";
import {
  buildSubagentTask,
  defaultProbeVersion,
  PI_SUBAGENTS_EXECUTOR_ID,
  PI_SUBAGENTS_MAX_CONCURRENCY,
  registerPiSubagentsExecutor,
  splitProvider,
  UPSTREAM_EVENTS,
  type PiSubagentsController,
} from "../src/adapters/pi-subagents.ts";
import type { WorkgraphConfig } from "../src/config.ts";
import { discoverExecutors, selectExecutor } from "../src/executor-registry.ts";
import {
  Activity,
  CH,
  newEnvelope,
  parseMessage,
  subagentsVersionInRange,
  type ExecutorOfferT,
  type RunCompletedT,
  type RunRequestT,
} from "../src/protocol.ts";
import { implementationTimeoutMs, setImplementationTimeout } from "../src/implementation-timeout.ts";
import { closeWorkspace, initWorkspaceSync } from "../src/store.ts";
import { workflowWorkspace } from "../src/adapters/workspace.ts";
import { preProofConfig } from "./helpers/config.ts";
import { installFakeSubagents } from "./helpers/fake-subagents.ts";
import { asExtensionAPI, makeMockPi, type MockPi } from "./helpers/mock-pi.ts";

const CONFIG = preProofConfig({ subagentsExecutor: { enabled: true } });

interface BridgeHarness {
  mock: MockPi;
  bridge: PiSubagentsController;
  warnings: string[];
  config: WorkgraphConfig;
}

function makeBridgeHarness(
  overrides: Partial<WorkgraphConfig> = {},
  probe: () => string | undefined = () => "0.34.8",
  parentSession?: () => string | undefined,
): BridgeHarness {
  const mock = makeMockPi();
  const warnings: string[] = [];
  const config = preProofConfig({ ...CONFIG, ...overrides });
  const bridge = registerPiSubagentsExecutor(asExtensionAPI(mock), {
    getConfig: () => config,
    probeVersion: probe,
    parentSession,
    warn: (message) => warnings.push(message),
  });
  return { mock, bridge, warnings, config };
}

/**
 * The repository every default request names. A bridged implementer always
 * works in a workgraph-owned worktree cut from HEAD, so its request needs a
 * real git repository with one commit — the same requirement a user has.
 * One for the whole suite: cases that share a workflow-run id share its
 * retained worktree, exactly as later roles of one run do.
 */
let SUITE_REPO = "";

beforeAll(() => {
  SUITE_REPO = mkdtempSync(join(tmpdir(), "workgraph-adapter-repo-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: SUITE_REPO, stdio: "ignore" });
  git("init", "-q");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.com",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "--allow-empty",
    "-qm",
    "test: seed repository",
  );
});

afterAll(() => {
  if (SUITE_REPO) rmSync(SUITE_REPO, { recursive: true, force: true });
});

function makeRunRequest(overrides: Partial<RunRequestT> = {}): RunRequestT {
  return {
    ...newEnvelope(),
    executorId: PI_SUBAGENTS_EXECUTOR_ID,
    issue: {
      id: "wg-7",
      title: "wire the flux capacitor",
      acceptanceCriteria: "the capacitor fluxes",
      workflowClass: "reviewed",
      riskTier: "medium",
    },
    workflowRunId: "workgraph-run/sub-run-1",
    leaseEpoch: 3,
    role: "implementer",
    attempt: 1,
    workspace: {
      baseRevision: "",
      requiresIsolation: true,
      repoPath: SUITE_REPO,
    },
    ...overrides,
  };
}

function busOn(mock: MockPi, channel: string): unknown[] {
  return mock.busEvents.filter((e) => e.channel === channel).map((e) => e.data);
}

// ---------------------------------------------------------------------------
// the default version probe
// ---------------------------------------------------------------------------

describe("defaultProbeVersion", () => {
  it("reads pi's npm package store via PI_CODING_AGENT_DIR when node resolution cannot see it", () => {
    // A git-installed extension cannot resolve pi-subagents through its own
    // node_modules chain — pi keeps `npm:` packages under
    // `<config dir>/npm/node_modules`, so the probe must check there.
    const agentDir = mkdtempSync(join(tmpdir(), "pi-agent-"));
    const pkgDir = join(agentDir, "npm", "node_modules", "pi-subagents");
    mkdirSync(pkgDir, { recursive: true });
    writeFileSync(
      join(pkgDir, "package.json"),
      JSON.stringify({ version: "9.8.7" }),
    );
    const prev = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = agentDir;
    try {
      expect(defaultProbeVersion()).toBe("9.8.7");
    } finally {
      if (prev === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = prev;
      rmSync(agentDir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// registration gating: config gate + version gate
// ---------------------------------------------------------------------------

describe("bridge registration gating", () => {
  it("configured + version-ok: discovery yields the pi-subagents offer", () => {
    const { mock, bridge } = makeBridgeHarness();
    expect(bridge.active()).toBe(true);
    const discover = newEnvelope();
    mock.events.emit(CH.discover, discover);
    const offers = busOn(mock, CH.offer) as ExecutorOfferT[];
    expect(offers).toHaveLength(1);
    expect(offers[0]).toMatchObject({
      inReplyTo: discover.messageId,
      executorId: PI_SUBAGENTS_EXECUTOR_ID,
      roles: ["planner", "implementer", "reviewer", "revision", "plan_critic"],
      harness: "pi-subagents",
      isolation: "worktree",
      supportsCancellation: true,
      profileSemantics: "named",
      maxConcurrency: PI_SUBAGENTS_MAX_CONCURRENCY,
      available: true,
    });
    bridge.teardown();
  });

  it("unconfigured: no offer AND zero bus subscriptions (the inner gate)", () => {
    const mock = makeMockPi();
    const warnings: string[] = [];
    const config = preProofConfig({ ...CONFIG });
    delete (config as Partial<WorkgraphConfig>).subagentsExecutor;
    const bridge = registerPiSubagentsExecutor(asExtensionAPI(mock), {
      getConfig: () => config,
      probeVersion: () => "0.34.8",
      warn: (message) => warnings.push(message),
    });
    expect(bridge.active()).toBe(false);
    // ZERO subscription side effects — stricter than the in-session
    // gate-per-event pattern: nothing was registered at all.
    expect(mock.busHandlerCount()).toBe(0);
    mock.events.emit(CH.discover, newEnvelope());
    expect(busOn(mock, CH.offer)).toHaveLength(0);
    expect(warnings).toHaveLength(0); // unconfigured is the default, not an error
  });

  it("enabled-but-disabled config object registers nothing either", () => {
    const { mock, bridge } = makeBridgeHarness({
      subagentsExecutor: { enabled: false },
    });
    expect(bridge.active()).toBe(false);
    expect(mock.busHandlerCount()).toBe(0);
  });

  it("explicit versionRange mismatch: one warning, no offer, zero subscriptions", () => {
    const { mock, bridge, warnings } = makeBridgeHarness(
      { subagentsExecutor: { enabled: true, versionRange: "0.34" } },
      () => "0.99.0",
    );
    expect(bridge.active()).toBe(false);
    expect(mock.busHandlerCount()).toBe(0);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/0\.99\.0/);
    expect(warnings[0]).toMatch(/0\.34\.x/);
    mock.events.emit(CH.discover, newEnvelope());
    expect(busOn(mock, CH.offer)).toHaveLength(0);
  });

  it("no configured versionRange bridges any installed version", () => {
    const { bridge, warnings } = makeBridgeHarness({}, () => "9.9.9");
    expect(bridge.active()).toBe(true);
    expect(warnings).toHaveLength(0);
    bridge.teardown();
  });

  it("no probe result (package not installed) is treated as a mismatch", () => {
    const { mock, bridge, warnings } = makeBridgeHarness({}, () => undefined);
    expect(bridge.active()).toBe(false);
    expect(mock.busHandlerCount()).toBe(0);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/no installed pi-subagents/);
  });

  it("a configured versionRange overrides the harvest default", () => {
    const { bridge, warnings } = makeBridgeHarness(
      { subagentsExecutor: { enabled: true, versionRange: "0.99" } },
      () => "0.99.3",
    );
    expect(bridge.active()).toBe(true);
    expect(warnings).toHaveLength(0);
    bridge.teardown();
    // The range matcher is a strict major.minor prefix.
    expect(subagentsVersionInRange("0.34.8")).toBe(true);
    expect(subagentsVersionInRange("0.340.0")).toBe(false);
    expect(subagentsVersionInRange("1.34.0")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// planner round-trip: named route + structured plan transport
// ---------------------------------------------------------------------------

describe("planner round-trip", () => {
  it("uses the planned-work profile override and returns structured output as the plan", () => {
    const { mock, bridge } = makeBridgeHarness({
      subagentsExecutor: {
        enabled: true,
        routes: { planned: { planner: "architecture-planner" } },
      },
    });
    const plan = {
      summary: "wire it safely",
      steps: [{ description: "inspect the flux circuit" }],
    };
    const fake = installFakeSubagents(mock.events, {
      script: { model: "planner-model", structuredOutput: plan },
    });
    try {
      const schema = { type: "object", properties: { steps: {} } };
      const request = makeRunRequest({
        role: "planner",
        workflowRunId: "workgraph-run/sub-run-plan",
        issue: {
          id: "wg-7",
          title: "wire the flux capacitor",
          acceptanceCriteria: "the capacitor fluxes",
          workflowClass: "planned",
          riskTier: "high",
        },
        outputSchema: schema,
      });
      mock.events.emit(CH.runRequest, request);

      expect(fake.requests).toHaveLength(1);
      const params = fake.requests[0]!.params;
      expect(params.agent).toBe("architecture-planner");
      expect(params.worktree).toBe(false);
      expect(params.context).toBe("fresh");
      expect(params.outputSchema).toEqual(schema);
      expect(String(params.task)).toContain("Do not modify product code");
      expect(String(params.task)).toContain(
        "calling the structured_output tool",
      );
      expect(String(params.task)).toContain("{ value: <your result> }");
      expect(String(params.task)).toContain(
        "takes precedence over the agent profile's default output format",
      );

      const completions = busOn(mock, CH.runCompleted) as Array<
        RunCompletedT & { plan?: unknown }
      >;
      expect(completions).toHaveLength(1);
      expect(completions[0]!.plan).toEqual(plan);
      expect(completions[0]!.provenance.model).toBe("planner-model");
    } finally {
      fake.uninstall();
      bridge.teardown();
    }
  });
});

// ---------------------------------------------------------------------------
// implementer round-trip: role mapping + reported provenance
// ---------------------------------------------------------------------------

describe("implementer round-trip", () => {
  it("limits just this workspace's implementation workers on subsequent dispatch", () => {
    const other = mkdtempSync(join(tmpdir(), "workgraph-timeouts-"));
    initWorkspaceSync(other);
    initWorkspaceSync(SUITE_REPO);
    const { mock, bridge } = makeBridgeHarness();
    const fake = installFakeSubagents(mock.events);
    try {
      expect(implementationTimeoutMs(SUITE_REPO)).toBe(5_400_000);
      for (const bad of ["", "-1", "0", "2.4", "40000", "90 foo"]) {
        expect(() => setImplementationTimeout(SUITE_REPO, bad)).toThrow("minutes");
      }
      setImplementationTimeout(SUITE_REPO, "120");
      expect(implementationTimeoutMs(SUITE_REPO)).toBe(7_200_000);
      expect(implementationTimeoutMs(other)).toBe(5_400_000);
      mock.events.emit(CH.runRequest, makeRunRequest({ workflowRunId: "workgraph-run/long-build" }));
      expect(fake.requests[0]!.params.timeoutMs).toBe(7_200_000);
      mock.events.emit(CH.runRequest, makeRunRequest({ role: "planner", workflowRunId: "workgraph-run/short-plan" }));
      expect(fake.requests[1]!.params).not.toHaveProperty("timeoutMs");
      setImplementationTimeout(SUITE_REPO, "default");
      expect(implementationTimeoutMs(SUITE_REPO)).toBe(5_400_000);
    } finally {
      setImplementationTimeout(SUITE_REPO, "default");
      fake.uninstall();
      bridge.teardown();
      closeWorkspace(other);
      closeWorkspace(SUITE_REPO);
      rmSync(other, { recursive: true, force: true });
    }
  });

  it("routes one-shot implementation to its configured economy profile", () => {
    const { mock, bridge } = makeBridgeHarness({
      subagentsExecutor: {
        enabled: true,
        routes: { oneshot: { implementer: "economy-worker" } },
      },
    });
    const fake = installFakeSubagents(mock.events);
    try {
      mock.events.emit(
        CH.runRequest,
        makeRunRequest({
          issue: {
            id: "wg-7",
            title: "rename a local helper",
            workflowClass: "oneshot",
            riskTier: "low",
          },
        }),
      );
      expect(fake.requests[0]!.params.agent).toBe("economy-worker");
      // A workgraph-owned worktree, named by `cwd`; the upstream `worktree`
      // option is not sent at all.
      expect(fake.requests[0]!.params.cwd).toEqual(
        expect.stringContaining("checkout"),
      );
      expect(fake.requests[0]!.params).not.toHaveProperty("worktree");
    } finally {
      fake.uninstall();
      bridge.teardown();
    }
  });

  it("starts on the pinned commit without switching the source or rebasing a retained workspace", () => {
    const { mock, bridge } = makeBridgeHarness();
    const fake = installFakeSubagents(mock.events, { script: { finalOutput: "done" } });
    const git = (cwd: string, ...args: string[]) =>
      execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
    const original = git(SUITE_REPO, "rev-parse", "HEAD");
    const pin = git(SUITE_REPO, "-c", "user.name=Test", "-c", "user.email=test@example.com",
      "-c", "commit.gpgsign=false", "commit-tree", "HEAD^{tree}", "-p", original, "-m", "Review");
    try {
      const request = makeRunRequest({
        workflowRunId: "workgraph-run/pinned",
        workspace: { repoPath: SUITE_REPO, baseRevision: pin, requiresIsolation: true },
      });
      mock.events.emit(CH.runRequest, request);
      const checkout = String(fake.requests[0]!.params.cwd);
      expect(git(checkout, "rev-parse", "HEAD")).toBe(pin);
      expect(git(SUITE_REPO, "rev-parse", "HEAD")).toBe(original);
      expect(workflowWorkspace(SUITE_REPO, request.workflowRunId, request.issue.id, true, original).baseRevision).toBe(pin);
      for (const invalid of ["HEAD", "a".repeat(40), git(SUITE_REPO, "rev-parse", "HEAD^{tree}")]) {
        expect(() => workflowWorkspace(SUITE_REPO, "missing", "bad", true, invalid)).toThrow(/pinned workspace commit/);
      }
    } finally {
      fake.uninstall();
      bridge.teardown();
    }
  });

  it("request → upstream worker launch → accepted → completed with REPORTED provenance", () => {
    const { mock, bridge } = makeBridgeHarness();
    const fake = installFakeSubagents(mock.events, {
      script: {
        model: "anthropic/claude-test-1",
        finalOutput: "implemented the thing",
        artifactPaths: { dir: "/tmp/artifacts/run-1" },
      },
    });
    try {
      const request = makeRunRequest();
      mock.events.emit(CH.runRequest, request);

      // Role mapping: implementer → a fresh worker in a workgraph-owned
      // worktree (no finalization is configured here: the worktree does not
      // depend on it).
      expect(fake.requests).toHaveLength(1);
      const params = fake.requests[0]!.params;
      expect(params.agent).toBe("worker");
      expect(params.timeoutMs).toBe(5_400_000);
      expect(params).not.toHaveProperty("worktree");
      const checkout = String(params.cwd);
      expect(checkout).toContain(join("workgraph", "runs"));
      expect(checkout.endsWith("checkout")).toBe(true);
      expect(statSync(checkout).isDirectory()).toBe(true);
      expect(params.context).toBe("fresh");
      expect(String(params.task)).toContain("wire the flux capacitor");
      expect(String(params.task)).toContain("the capacitor fluxes");
      expect(String(params.task)).toContain("Do not close or release");
      expect(String(params.task)).toContain("Do not switch branches or detach HEAD");

      const accepted = busOn(mock, CH.runAccepted);
      expect(accepted).toHaveLength(1);
      expect(accepted[0]).toMatchObject({
        inReplyTo: request.messageId,
        workflowRunId: request.workflowRunId,
        issueId: "wg-7",
        leaseEpoch: 3,
        executorId: PI_SUBAGENTS_EXECUTOR_ID,
      });

      const completions = busOn(mock, CH.runCompleted) as RunCompletedT[];
      expect(completions).toHaveLength(1);
      expect(completions[0]).toMatchObject({
        workflowRunId: request.workflowRunId,
        issueId: "wg-7",
        leaseEpoch: 3,
        outcome: "success",
        // REPORTED provenance: verbatim results[0].model, provider split
        // from the unambiguous provider/id shape — never the request's.
        provenance: {
          harness: "pi-subagents",
          model: "anthropic/claude-test-1",
          provider: "anthropic",
        },
        // The workspace first, then what upstream reported.
        artifacts: [checkout, "/tmp/artifacts/run-1"],
        // WHERE THE WORK IS: the path the core snapshots and sends every
        // later role to, and the revision the worktree was cut from.
        workspace: {
          path: checkout,
          baseRevision: execFileSync("git", ["rev-parse", "HEAD"], {
            cwd: SUITE_REPO,
            encoding: "utf8",
          }).trim(),
        },
      });
      expect(completions[0]!.executionId).toBe(
        (accepted[0] as { executionId: string }).executionId,
      );
      expect(bridge.activeRunCount()).toBe(0);
    } finally {
      fake.uninstall();
      bridge.teardown();
    }
  });

  it("an ambiguous model string reports model verbatim with provider unset", () => {
    const { mock, bridge } = makeBridgeHarness();
    const fake = installFakeSubagents(mock.events, {
      script: { model: "claude-test-1" },
    });
    try {
      mock.events.emit(CH.runRequest, makeRunRequest());
      const completions = busOn(mock, CH.runCompleted) as RunCompletedT[];
      expect(completions).toHaveLength(1);
      expect(completions[0]!.provenance.model).toBe("claude-test-1");
      expect(completions[0]!.provenance.provider).toBeUndefined();
      // The splitter itself: unambiguous only.
      expect(splitProvider("anthropic/claude-4")).toBe("anthropic");
      expect(splitProvider("meta/llama/70b")).toBeUndefined();
      expect(splitProvider("/weird")).toBeUndefined();
    } finally {
      fake.uninstall();
      bridge.teardown();
    }
  });

  it("an upstream error response for a started run completes with outcome failure", () => {
    const { mock, bridge } = makeBridgeHarness();
    const fake = installFakeSubagents(mock.events, {
      script: { isError: true, errorText: "worker exploded", model: "m-1" },
    });
    try {
      mock.events.emit(CH.runRequest, makeRunRequest());
      const completions = busOn(mock, CH.runCompleted) as RunCompletedT[];
      expect(completions).toHaveLength(1);
      expect(completions[0]!.outcome).toBe("failure");
      expect(completions[0]!.evidence.join("\n")).toContain("worker exploded");
    } finally {
      fake.uninstall();
      bridge.teardown();
    }
  });

  it("a no-context upstream error BEFORE start is a rejection, never a completion", () => {
    const { mock, bridge } = makeBridgeHarness();
    const fake = installFakeSubagents(mock.events, {
      script: { mode: "no-context" },
    });
    try {
      const request = makeRunRequest();
      mock.events.emit(CH.runRequest, request);
      expect(busOn(mock, CH.runAccepted)).toHaveLength(0);
      expect(busOn(mock, CH.runCompleted)).toHaveLength(0);
      const rejected = busOn(mock, CH.runRejected);
      expect(rejected).toHaveLength(1);
      expect(rejected[0]).toMatchObject({
        inReplyTo: request.messageId,
        executorId: PI_SUBAGENTS_EXECUTOR_ID,
      });
      expect(String((rejected[0] as { reason: string }).reason)).toContain(
        "No active extension context",
      );
    } finally {
      fake.uninstall();
      bridge.teardown();
    }
  });
});

// ---------------------------------------------------------------------------
// reviewer round-trip: separate launch + verdict transport + invariant 6
// ---------------------------------------------------------------------------

describe("reviewer round-trip and self-acceptance exclusion", () => {
  const VERDICT = { findings: [] };

  it("a reviewer run is a SEPARATE fresh launch carrying the output schema; structured output rides as the verdict", () => {
    const { mock, bridge } = makeBridgeHarness();
    const fake = installFakeSubagents(mock.events, {
      script: { model: "rev-model", structuredOutput: VERDICT },
    });
    try {
      const schema = { type: "object", properties: { findings: {} } };
      const request = makeRunRequest({
        role: "reviewer",
        workflowRunId: "workgraph-run/sub-run-rev",
        outputSchema: schema,
      });
      (request as RunRequestT & { artifacts: string[] }).artifacts = [
        "src/thing.ts",
      ];
      mock.events.emit(CH.runRequest, request);

      expect(fake.requests).toHaveLength(1);
      const params = fake.requests[0]!.params;
      expect(params.agent).toBe("reviewer");
      expect(params.worktree).toBe(false);
      expect(params.context).toBe("fresh");
      expect(params.outputSchema).toEqual(schema);
      expect(String(params.task)).toContain("INDEPENDENT reviewer");
      expect(String(params.task)).toContain("src/thing.ts");

      const completions = busOn(mock, CH.runCompleted) as Array<
        RunCompletedT & { verdict?: unknown }
      >;
      expect(completions).toHaveLength(1);
      expect(completions[0]!.verdict).toEqual(VERDICT);
      expect(completions[0]!.provenance.model).toBe("rev-model");
    } finally {
      fake.uninstall();
      bridge.teardown();
    }
  });

  it("a self-acceptance ledger on the IMPLEMENTER response emits nothing for the reviewer run and never becomes a verdict", () => {
    const { mock, bridge } = makeBridgeHarness();
    const fake = installFakeSubagents(mock.events, {
      script: [{ mode: "stall" }, { mode: "stall" }],
    });
    try {
      const implRequest = makeRunRequest({
        workflowRunId: "workgraph-run/impl-1",
      });
      const revRequest = makeRunRequest({
        role: "reviewer",
        workflowRunId: "workgraph-run/rev-1",
      });
      mock.events.emit(CH.runRequest, implRequest);
      mock.events.emit(CH.runRequest, revRequest);
      expect(busOn(mock, CH.runAccepted)).toHaveLength(2);
      const implRequestId = fake.requests[0]!.requestId;

      // The implementer's own run finalizes with a parent-controlled
      // self-acceptance ledger (upstream: "acceptance … is not independent
      // review") — DURING the reviewer request.
      fake.respond({
        requestId: implRequestId,
        acceptance: { status: "accepted", explicit: true },
        model: "impl-model",
      });

      const completions = busOn(mock, CH.runCompleted) as Array<
        RunCompletedT & { verdict?: unknown }
      >;
      // Exactly ONE completion — the implementer's; the reviewer run got
      // nothing (invariant 6: self-acceptance is never judgment).
      expect(completions).toHaveLength(1);
      expect(completions[0]!.workflowRunId).toBe("workgraph-run/impl-1");
      expect(completions[0]!.verdict).toBeUndefined();
      expect(completions[0]!.evidence.join("\n")).toContain(
        "self-acceptance ledger",
      );
      expect(completions[0]!.evidence.join("\n")).toContain(
        "not independent judgment",
      );
      expect(bridge.activeRunCount()).toBe(1); // the reviewer still runs
    } finally {
      fake.uninstall();
      bridge.teardown();
    }
  });

  it("a reviewer response WITHOUT structured output completes without a verdict — the bridge never synthesizes one", () => {
    const { mock, bridge } = makeBridgeHarness();
    const fake = installFakeSubagents(mock.events, {
      // An acceptance ledger arrives but NO structuredOutput: the ledger
      // must not be promoted into the verdict slot.
      script: { acceptance: { status: "accepted" }, model: "rev-model" },
    });
    try {
      mock.events.emit(CH.runRequest, makeRunRequest({ role: "reviewer" }));
      const completions = busOn(mock, CH.runCompleted) as Array<
        RunCompletedT & { verdict?: unknown }
      >;
      expect(completions).toHaveLength(1);
      expect(completions[0]!.verdict).toBeUndefined();
    } finally {
      fake.uninstall();
      bridge.teardown();
    }
  });
});

// ---------------------------------------------------------------------------
// cancel semantics
// ---------------------------------------------------------------------------

describe("cancel semantics", () => {
  it("cancel of a live run forwards upstream; the aborted response maps to run:cancelled, not a failed completion", () => {
    const { mock, bridge } = makeBridgeHarness();
    const fake = installFakeSubagents(mock.events, {
      script: { mode: "stall" },
    });
    try {
      const request = makeRunRequest();
      mock.events.emit(CH.runRequest, request);
      const accepted = busOn(mock, CH.runAccepted)[0] as {
        executionId: string;
      };

      mock.events.emit(CH.runCancel, {
        ...newEnvelope(),
        workflowRunId: request.workflowRunId,
        issueId: "wg-7",
        executionId: accepted.executionId,
        reason: "coordinator shutdown",
      });
      // Forwarded by requestId to upstream, which aborts and RESPONDS —
      // upstream has no distinct cancelled event.
      expect(fake.cancels).toEqual([fake.requests[0]!.requestId]);

      const cancelled = busOn(mock, CH.runCancelled);
      expect(cancelled).toHaveLength(1);
      expect(cancelled[0]).toMatchObject({
        workflowRunId: request.workflowRunId,
        issueId: "wg-7",
        executionId: accepted.executionId,
      });
      expect(busOn(mock, CH.runCompleted)).toHaveLength(0);
      expect(bridge.activeRunCount()).toBe(0);
    } finally {
      fake.uninstall();
      bridge.teardown();
    }
  });

  it("cancel for an UNKNOWN run is a no-op ack from the bridge itself — upstream never acks unknown ids", () => {
    const { mock, bridge } = makeBridgeHarness();
    const fake = installFakeSubagents(mock.events);
    try {
      mock.events.emit(CH.runCancel, {
        ...newEnvelope(),
        workflowRunId: "workgraph-run/never-seen",
        issueId: "wg-404",
        executionId: "exec-404",
      });
      // NOT forwarded upstream (upstream would park it forever, unacked).
      expect(fake.cancels).toHaveLength(0);
      const cancelled = busOn(mock, CH.runCancelled);
      expect(cancelled).toHaveLength(1);
      expect(cancelled[0]).toMatchObject({
        workflowRunId: "workgraph-run/never-seen",
        issueId: "wg-404",
        executionId: "exec-404",
      });
    } finally {
      fake.uninstall();
      bridge.teardown();
    }
  });
});

// ---------------------------------------------------------------------------
// progress, addressing, capacity
// ---------------------------------------------------------------------------

describe("progress forwarding and addressing", () => {
  it("upstream updates forward as run:progress with the fencing fields", () => {
    const { mock, bridge } = makeBridgeHarness();
    const fake = installFakeSubagents(mock.events, {
      script: {
        mode: "respond",
        updates: [
          {
            currentTool: "bash",
            toolCount: 3,
            progress: [
              {
                model: "provider/model:high",
                recentOutput: [null, "BUILD SUCCESSFUL"],
              },
            ],
          },
        ],
        model: "m-1",
      },
    });
    try {
      const request = makeRunRequest();
      mock.events.emit(CH.runRequest, request);
      const progress = busOn(mock, CH.runProgress);
      expect(progress).toHaveLength(1);
      expect(progress[0]).toMatchObject({
        workflowRunId: request.workflowRunId,
        issueId: "wg-7",
        leaseEpoch: 3,
        note: "tool: bash (3 calls)",
        role: "implementer",
        model: "provider/model",
        output: ["BUILD SUCCESSFUL"],
      });
    } finally {
      fake.uninstall();
      bridge.teardown();
    }
  });

  it("a request addressed to a different executor is ignored; verifier requests are rejected as unsupported", () => {
    const { mock, bridge } = makeBridgeHarness();
    const fake = installFakeSubagents(mock.events);
    try {
      mock.events.emit(
        CH.runRequest,
        makeRunRequest({ executorId: "someone-else" }),
      );
      expect(fake.requests).toHaveLength(0);
      expect(busOn(mock, CH.runAccepted)).toHaveLength(0);

      mock.events.emit(CH.runRequest, makeRunRequest({ role: "verifier" }));
      const rejected = busOn(mock, CH.runRejected);
      expect(rejected).toHaveLength(1);
      expect(String((rejected[0] as { reason: string }).reason)).toMatch(
        /unsupported role/,
      );
    } finally {
      fake.uninstall();
      bridge.teardown();
    }
  });

  it("requests beyond maxConcurrency are rejected at-capacity", () => {
    const { mock, bridge } = makeBridgeHarness();
    const fake = installFakeSubagents(mock.events, {
      script: { mode: "stall" },
    });
    try {
      for (let i = 0; i < PI_SUBAGENTS_MAX_CONCURRENCY; i++) {
        mock.events.emit(
          CH.runRequest,
          makeRunRequest({ workflowRunId: `workgraph-run/cap-${i}` }),
        );
      }
      expect(bridge.activeRunCount()).toBe(PI_SUBAGENTS_MAX_CONCURRENCY);
      mock.events.emit(
        CH.runRequest,
        makeRunRequest({ workflowRunId: "workgraph-run/cap-overflow" }),
      );
      const rejected = busOn(mock, CH.runRejected);
      expect(rejected).toHaveLength(1);
      expect(rejected[0]).toMatchObject({
        workflowRunId: "workgraph-run/cap-overflow",
        reason: "at-capacity",
      });
    } finally {
      fake.uninstall();
      bridge.teardown();
    }
  });
});

// ---------------------------------------------------------------------------
// two executors on one bus: selection determinism
// ---------------------------------------------------------------------------

describe("serial foreground execution", () => {
  it("accepts queued roles promptly and launches them in order without overlapping", async () => {
    const { mock, bridge } = makeBridgeHarness();
    const fake = installFakeSubagents(mock.events, {
      singleForeground: true,
      script: { mode: "stall", structuredOutput: { findings: [] } },
    });
    try {
      for (const role of ["implementer", "reviewer", "revision"] as const) {
        mock.events.emit(
          CH.runRequest,
          makeRunRequest({ role, workflowRunId: `workgraph-run/${role}` }),
        );
      }
      expect(fake.requests).toHaveLength(1);
      expect(busOn(mock, CH.runAccepted)).toHaveLength(3);
      expect(busOn(mock, CH.runAccepted)).toEqual([
        expect.objectContaining({
          workflowRunId: "workgraph-run/implementer",
          executionState: "starting",
        }),
        expect.objectContaining({
          workflowRunId: "workgraph-run/reviewer",
          executionState: "queued",
          queuePosition: 1,
        }),
        expect.objectContaining({
          workflowRunId: "workgraph-run/revision",
          executionState: "queued",
          queuePosition: 2,
        }),
      ]);
      expect(busOn(mock, CH.runCompleted)).toHaveLength(0);
      for (let i = 0; i < 3; i++) {
        fake.respond();
        await Promise.resolve();
        expect(fake.requests).toHaveLength(Math.min(i + 2, 3));
        if (i === 0) {
          expect(busOn(mock, CH.runProgress)).toContainEqual(
            expect.objectContaining({
              workflowRunId: "workgraph-run/reviewer",
              executionState: "starting",
            }),
          );
          expect(
            busOn(mock, CH.runProgress)
              .filter(
                (event) =>
                  (event as { workflowRunId: string }).workflowRunId ===
                  "workgraph-run/revision",
              )
              .at(-1),
          ).toMatchObject({ executionState: "queued", queuePosition: 1 });
        }
      }
      expect(fake.requests.map((r) => r.params.agent)).toEqual([
        "worker",
        "reviewer",
        "worker",
      ]);
      expect(busOn(mock, CH.runAccepted)).toHaveLength(3);
      expect(
        busOn(mock, CH.runCompleted).map((c) => (c as RunCompletedT).outcome),
      ).toEqual(["success", "success", "success"]);
      expect(busOn(mock, CH.runRejected)).toHaveLength(0);
      expect(bridge.activeRunCount()).toBe(0);
    } finally {
      fake.uninstall();
      bridge.teardown();
    }
  });

  it("cancels a queued execution without launching it or forwarding an unknown cancel upstream", async () => {
    const { mock, bridge } = makeBridgeHarness();
    const fake = installFakeSubagents(mock.events, {
      singleForeground: true,
      script: { mode: "stall" },
    });
    try {
      mock.events.emit(CH.runRequest, makeRunRequest());
      mock.events.emit(
        CH.runRequest,
        makeRunRequest({
          role: "reviewer",
          workflowRunId: "workgraph-run/queued",
        }),
      );
      const queued = busOn(mock, CH.runAccepted)[1] as { executionId: string };
      mock.events.emit(CH.runCancel, {
        ...newEnvelope(),
        workflowRunId: "workgraph-run/queued",
        issueId: "wg-7",
        executionId: queued.executionId,
      });
      expect(busOn(mock, CH.runCancelled)).toEqual([
        expect.objectContaining({ executionId: queued.executionId }),
      ]);
      expect(fake.cancels).toHaveLength(0);
      fake.respond();
      await Promise.resolve();
      expect(fake.requests).toHaveLength(1);
      expect(bridge.activeRunCount()).toBe(0);
    } finally {
      fake.uninstall();
      bridge.teardown();
    }
  });

  it("preserves a launch error when upstream reports started before refusing the call", () => {
    const { mock, bridge } = makeBridgeHarness();
    const fake = installFakeSubagents(mock.events, {
      script: { mode: "stall" },
    });
    try {
      mock.events.emit(CH.runRequest, makeRunRequest());
      fake.emitRawResponse({
        requestId: fake.requests[0]!.requestId,
        isError: true,
        errorText: "Rejected: a subagent call is already in progress.",
        result: { details: { results: [] } },
      });
      expect(busOn(mock, CH.runCompleted)[0]).toMatchObject({
        outcome: "failure",
        executionError: "Rejected: a subagent call is already in progress.",
      });
    } finally {
      fake.uninstall();
      bridge.teardown();
    }
  });

  it("reports compacted child calls in bounded batches before the final total", () => {
    const previous = process.env.WORKGRAPH_OBSERVE_CHILDREN;
    const root = realpathSync(mkdtempSync(join(tmpdir(), "workgraph-observer-")));
    const { mock, bridge } = makeBridgeHarness({}, undefined, () => join(root, "parent.jsonl"));
    const fake = installFakeSubagents(mock.events, { script: { mode: "stall" } });
    try {
      process.env.WORKGRAPH_OBSERVE_CHILDREN = "1";
      const dir = join(root, "parent", "worker", "run-0");
      mkdirSync(dir, { recursive: true });
      const sessionFile = join(dir, "session.jsonl");
      const row = JSON.stringify({ type: "message", message: {
        role: "assistant", model: "observed", content: "private-transcript",
        usage: { input: 1, output: 2, cost: { total: .01 } },
      } });
      writeFileSync(sessionFile, (row + "\n").repeat(21));
      mock.events.emit(CH.runRequest, makeRunRequest({ role: "planner" }));
      fake.emitRawResponse({
        requestId: fake.requests[0]!.requestId,
        result: { details: { results: [
          { exitCode: 0, sessionFile, usage: { input: 21, output: 42, cost: .21 } },
        ] } },
      });
      const packets = busOn(mock, "workgraph:observer:child");
      expect(packets).toMatchObject([
        { role: "planner", offset: 0, calls: expect.any(Array) },
        { offset: 20, calls: [{ model: "observed", usd: .01 }] },
        { callCount: 21, usage: { tokens: 63, usd: .21 } },
        { source: sessionFile, callsReported: true },
      ]);
      expect(JSON.stringify(packets)).not.toContain("private-transcript");
      for (const packet of packets) expect(JSON.stringify(packet).length).toBeLessThan(32000);
    } finally {
      if (previous === undefined) delete process.env.WORKGRAPH_OBSERVE_CHILDREN;
      else process.env.WORKGRAPH_OBSERVE_CHILDREN = previous;
      fake.uninstall();
      bridge.teardown();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("preserves a child's missing structured output error instead of only reporting failure", () => {
    const { mock, bridge } = makeBridgeHarness();
    const fake = installFakeSubagents(mock.events, {
      script: { mode: "stall" },
    });
    try {
      mock.events.emit(CH.runRequest, makeRunRequest({ role: "planner" }));
      const error =
        "Missing structured_output call; this step has outputSchema and must finish by calling structured_output.";
      fake.emitRawResponse({
        requestId: fake.requests[0]!.requestId,
        result: {
          details: {
            results: [
              { exitCode: 1, error, finalOutput: "# Implementation Plan" },
            ],
          },
        },
      });
      expect(busOn(mock, CH.runCompleted)[0]).toMatchObject({
        outcome: "failure",
        executionError: error,
      });
      expect(busOn(mock, CH.runCompleted)[0]).not.toHaveProperty("plan");
    } finally {
      fake.uninstall();
      bridge.teardown();
    }
  });

  it("does not launch queued work after teardown", async () => {
    const { mock, bridge } = makeBridgeHarness();
    const fake = installFakeSubagents(mock.events, {
      script: { mode: "stall" },
    });
    try {
      mock.events.emit(CH.runRequest, makeRunRequest());
      mock.events.emit(
        CH.runRequest,
        makeRunRequest({ workflowRunId: "workgraph-run/queued" }),
      );
      fake.respond();
      bridge.teardown();
      await Promise.resolve();
      expect(fake.requests).toHaveLength(1);
    } finally {
      fake.uninstall();
      bridge.teardown();
    }
  });
});

describe("two executors: selection determinism", () => {
  function makeTwoExecutorHarness(): { mock: MockPi; cleanup: () => void } {
    const mock = makeMockPi();
    const config = preProofConfig({
      ...CONFIG,
      compatInSessionExecutor: true,
      subagentsExecutor: { enabled: true },
    });
    const inSession = registerInSessionExecutor(asExtensionAPI(mock), {
      getConfig: () => config,
    });
    const bridge = registerPiSubagentsExecutor(asExtensionAPI(mock), {
      getConfig: () => config,
      probeVersion: () => "0.34.8",
      warn: () => {},
    });
    return {
      mock,
      cleanup: () => {
        inSession.teardown();
        bridge.teardown();
      },
    };
  }

  it("both offer; the opted-in bridge wins implementer selection by priority, deterministically", async () => {
    const { mock, cleanup } = makeTwoExecutorHarness();
    try {
      const offers = await discoverExecutors(mock.events, { timeoutMs: 30 });
      expect(offers.map((o) => o.executorId).sort()).toEqual([
        IN_SESSION_EXECUTOR_ID,
        PI_SUBAGENTS_EXECUTOR_ID,
      ]);
      const requirements = {
        role: "implementer" as const,
        requiresIsolation: false,
      };
      // Priority (10 vs unset=0) decides — independent of arrival order.
      expect(selectExecutor(offers, requirements, {})?.executorId).toBe(
        PI_SUBAGENTS_EXECUTOR_ID,
      );
      expect(
        selectExecutor([...offers].reverse(), requirements, {})?.executorId,
      ).toBe(PI_SUBAGENTS_EXECUTOR_ID);
      // An isolation-requiring request can NEVER select in-session.
      expect(
        selectExecutor(
          offers,
          { role: "implementer", requiresIsolation: true },
          {},
        )?.executorId,
      ).toBe(PI_SUBAGENTS_EXECUTOR_ID);
      // Only the bridge offers reviewer.
      expect(
        selectExecutor(
          offers,
          { role: "reviewer", requiresIsolation: false },
          {},
        )?.executorId,
      ).toBe(PI_SUBAGENTS_EXECUTOR_ID);
      // An explicit pin still forces in-session.
      expect(
        selectExecutor(offers, requirements, {
          executorId: IN_SESSION_EXECUTOR_ID,
        })?.executorId,
      ).toBe(IN_SESSION_EXECUTOR_ID);
    } finally {
      cleanup();
    }
  });
});

// ---------------------------------------------------------------------------
// opt-in live smoke test — the fake/real divergence net. NEVER runs in CI:
// requires BOTH WORKGRAPH_SUBAGENTS_SMOKE=1 AND an installed pi-subagents
// package (version probe — a package.json read, never an import).
// ---------------------------------------------------------------------------

const SMOKE_REQUESTED = process.env.WORKGRAPH_SUBAGENTS_SMOKE === "1";
const SMOKE_VERSION = SMOKE_REQUESTED ? defaultProbeVersion() : undefined;
const SMOKE = SMOKE_REQUESTED && SMOKE_VERSION !== undefined;
if (SMOKE_REQUESTED && !SMOKE) {
  console.error(
    "[pi-subagents smoke] WORKGRAPH_SUBAGENTS_SMOKE=1 but no installed pi-subagents package was found — smoke suite skipped",
  );
}

describe.skipIf(!SMOKE)(
  "live smoke (opt-in: WORKGRAPH_SUBAGENTS_SMOKE=1 + installed pi-subagents)",
  () => {
    it("the harvested event names still exist verbatim in the installed upstream package", () => {
      // Divergence net: re-verify the UPSTREAM_EVENTS constants against the
      // installed package's source — a filesystem scan, never an import.
      const req = createRequire(import.meta.url);
      const pkgJson = req.resolve("pi-subagents/package.json");
      const root = dirname(pkgJson);
      const corpus: string[] = [];
      const walk = (dir: string, depth: number): void => {
        if (depth > 4) return;
        for (const entry of readdirSync(dir)) {
          if (entry === "node_modules" || entry.startsWith(".")) continue;
          const path = join(dir, entry);
          const stat = statSync(path);
          if (stat.isDirectory()) walk(path, depth + 1);
          else if (/\.(ts|js|mjs|cjs)$/.test(entry)) {
            corpus.push(readFileSync(path, "utf8"));
          }
        }
      };
      walk(root, 0);
      const haystack = corpus.join("\n");
      for (const name of Object.values(UPSTREAM_EVENTS)) {
        expect(
          haystack,
          `harvested event ${name} @ ${SMOKE_VERSION}`,
        ).toContain(name);
      }
    });
  },
);

// ---------------------------------------------------------------------------
// Activity schema sanity (the emitted shape validates; core stays silent)
// ---------------------------------------------------------------------------

describe("activity payload validates against the Activity schema", () => {
  it("an enriched activity message parses; a v2 envelope is rejected", () => {
    const message = {
      ...newEnvelope(),
      issueId: "wg-7",
      phase: "implementing",
      kind: "claim",
      workflowRunId: "workgraph-run/x",
      actor: "worker-1",
      summary: "claimed for pi-subagents",
    };
    const parsed = parseMessage(CH.activity, Activity, message);
    expect(parsed.kind).toBe("claim");
    expect(parsed.workflowRunId).toBe("workgraph-run/x");
    expect(() =>
      parseMessage(CH.activity, Activity, { ...message, protocolVersion: 2 }),
    ).toThrow(/activity/);
  });
});

describe("configured task context", () => {
  it("passes Node helper guidance directly to every worker role", () => {
    for (const role of [
      "planner",
      "implementer",
      "reviewer",
      "revision",
      "finalizer",
    ] as const) {
      const task = buildSubagentTask(makeRunRequest({ role }));
      expect(task).toContain(
        "use Node.js for ad hoc JSON/JSONL, XML test-report summaries",
      );
      expect(task).toContain(
        "Do not use Python, python3, pyenv, or mise for these helper scripts",
      );
      expect(task).toContain(
        "Continue to use the repository's own build and test commands",
      );
      expect(task).toContain(
        "Run reporting helpers separately from builds/tests",
      );
      expect(task).toContain("explicit 60-second bash timeout");
    }
  });
  it("passes the accepted plan to each downstream role without assuming a delivery system", () => {
    for (const role of ["implementer", "reviewer", "revision", "finalizer"] as const) {
      const task = buildSubagentTask(
        makeRunRequest({
          role,
          plan: "Use the existing parser; test round trips",
          instructions: "Export the result",
        }),
      );
      expect(task).toContain("Use the existing parser; test round trips");
      expect(task).toContain("Export the result");
      expect(task).not.toMatch(/github|babysit|git:commit/i);
    }
  });
  it("forwards opaque skill names and encodes thinking with the Pi model suffix", async () => {
    const { mock, bridge } = makeBridgeHarness({
      subagentsExecutor: {
        enabled: true,
        options: {
          implementer: {
            model: "provider/model",
            thinking: "high",
            skills: ["custom-implementation"],
          },
        },
      },
    });
    const upstream = installFakeSubagents(mock.events);
    try {
      mock.events.emit(
        CH.runRequest,
        makeRunRequest({ plan: "The accepted plan" }),
      );
      await mock.flushEvents();
      const request = busOn(mock, UPSTREAM_EVENTS.request)[0] as {
        params: Record<string, unknown>;
      };
      expect(request.params.model).toBe("provider/model:high");
      expect(request.params.skill).toEqual(["custom-implementation"]);
      expect(request.params.task).toContain("The accepted plan");
    } finally {
      upstream.uninstall();
      bridge.teardown();
    }
  });
});

it("keeps every downstream role in the implementation worktree", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bridge-workspace-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.com",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "--allow-empty",
    "-qm",
    "test: seed repository",
  );
  const { mock, bridge } = makeBridgeHarness({
    finalization: { instructions: "Export to our system" },
  });
  const receipt = {
    outcome: "success",
    summary: "Exported",
    data: { opaqueId: "abc" },
  };
  const upstream = installFakeSubagents(mock.events, {
    script: { structuredOutput: receipt },
  });
  try {
    for (const role of ["implementer", "reviewer", "revision", "finalizer"] as const) {
      mock.events.emit(
        CH.runRequest,
        makeRunRequest({
          role,
          workspace: {
            repoPath: dir,
            baseRevision: "",
            requiresIsolation: true,
          },
        }),
      );
      await mock.flushEvents();
    }
    expect(upstream.requests).toHaveLength(4);
    const paths = upstream.requests.map((r) => r.params.cwd);
    expect(paths[0]).toEqual(expect.stringContaining("checkout"));
    expect(new Set(paths).size).toBe(1);
    expect(
      upstream.requests.every((r) => r.params.worktree === undefined),
    ).toBe(true);
    expect(busOn(mock, CH.runCompleted).at(-1)).toHaveProperty(
      "finalization",
      receipt,
    );
    expect(git("status", "--porcelain")).toBe("");
  } finally {
    upstream.uninstall();
    bridge.teardown();
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("workspace routing", () => {
  it("reports branch drift as permanent without touching the retained checkout", () => {
    const request = makeRunRequest({ workflowRunId: "workgraph-run/drift" });
    const ws = workflowWorkspace(SUITE_REPO, request.workflowRunId, request.issue.id, true);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: ws.path, encoding: "utf8" }).trim();
    const { mock, bridge } = makeBridgeHarness();
    try {
      git("switch", "-qc", "other");
      writeFileSync(join(ws.path, "edits"), "saved");
      mock.events.emit(CH.runRequest, request);
      expect(busOn(mock, CH.runRejected)).toEqual([
        expect.objectContaining({
          reason: expect.stringContaining(ws.branch),
          retryable: false,
        }),
      ]);
      expect(busOn(mock, UPSTREAM_EVENTS.request)).toHaveLength(0);
      expect(git("branch", "--show-current")).toBe("other");
      expect(readFileSync(join(ws.path, "edits"), "utf8")).toBe("saved");
    } finally {
      bridge.teardown();
      rmSync(ws.path, { recursive: true, force: true });
    }
  });

  it("rejects an implementer whose repository path is not a git repository", () => {
    const dir = mkdtempSync(join(tmpdir(), "bridge-nogit-"));
    const { mock, bridge } = makeBridgeHarness();
    const upstream = installFakeSubagents(mock.events);
    try {
      mock.events.emit(
        CH.runRequest,
        makeRunRequest({
          workspace: { repoPath: dir, baseRevision: "", requiresIsolation: true },
        }),
      );
      // No upstream launch; the rejection carries git's own message.
      expect(upstream.requests).toHaveLength(0);
      const rejected = busOn(mock, CH.runRejected) as Array<{ reason: string }>;
      expect(rejected).toHaveLength(1);
      expect(rejected[0]!.reason).toMatch(/not a git repository/i);
      expect(bridge.activeRunCount()).toBe(0);
    } finally {
      upstream.uninstall();
      bridge.teardown();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ["without finalization", undefined],
    ["with finalization", { instructions: "Export to our system" }],
  ] as const)(
    "%s: a later role is launched in the directory its request names, with no worktree of its own",
    async (_label, finalization) => {
      // Where an in-session implementer left its work: the user's own
      // checkout. Not a git repository here, which proves no manifest and
      // no worktree is looked up for it.
      const reported = mkdtempSync(join(tmpdir(), "bridge-reported-"));
      const { mock, bridge } = makeBridgeHarness(
        finalization ? { finalization } : {},
      );
      const upstream = installFakeSubagents(mock.events, {
        script: { structuredOutput: { findings: [] } },
      });
      const roles = finalization
        ? (["reviewer", "revision", "finalizer"] as const)
        : (["reviewer", "revision"] as const);
      try {
        for (const role of roles) {
          mock.events.emit(
            CH.runRequest,
            makeRunRequest({
              role,
              workspace: {
                repoPath: reported,
                baseRevision: "",
                requiresIsolation: false,
                path: reported,
              },
            }),
          );
          await mock.flushEvents();
        }
        expect(busOn(mock, CH.runRejected)).toEqual([]);
        expect(upstream.requests).toHaveLength(roles.length);
        for (const request of upstream.requests) {
          expect(request.params.cwd).toBe(reported);
          expect(request.params).not.toHaveProperty("worktree");
        }
        // Each completion says where it ran, and nothing more.
        const completions = busOn(mock, CH.runCompleted) as RunCompletedT[];
        expect(completions).toHaveLength(roles.length);
        for (const completion of completions) {
          expect(completion.workspace).toEqual({ path: reported });
          expect(completion.artifacts[0]).toBe(reported);
        }
      } finally {
        upstream.uninstall();
        bridge.teardown();
        rmSync(reported, { recursive: true, force: true });
      }
    },
  );

  it("the reviewer task names the base and result trees only when the request carries all three", () => {
    const sentence =
      'The change under review is "git diff aaa111 bbb222" in /work/checkout. Do not modify any file.';
    const bound = buildSubagentTask(
      makeRunRequest({
        role: "reviewer",
        workspace: {
          baseRevision: "c0ffee",
          requiresIsolation: false,
          path: "/work/checkout",
          baseTree: "aaa111",
          tree: "bbb222",
        },
      }),
    );
    expect(bound.split("\n")).toContain(sentence);

    // Unbound (tree binding off, or no git repository): the task text is
    // what it always was.
    for (const workspace of [
      { baseRevision: "", requiresIsolation: false },
      { baseRevision: "", requiresIsolation: false, path: "/work/checkout" },
      {
        baseRevision: "",
        requiresIsolation: false,
        path: "/work/checkout",
        tree: "bbb222",
      },
    ]) {
      const task = buildSubagentTask(makeRunRequest({ role: "reviewer", workspace }));
      expect(task).not.toContain("git diff");
      expect(task).not.toContain("Do not modify any file.");
    }
    // Only a reviewer is told this.
    const revision = buildSubagentTask(
      makeRunRequest({
        role: "revision",
        workspace: {
          baseRevision: "",
          requiresIsolation: false,
          path: "/work/checkout",
          baseTree: "aaa111",
          tree: "bbb222",
        },
      }),
    );
    expect(revision).not.toContain("git diff");
  });
});

it("does not treat a thinking suffix as a different model", async () => {
  const { mock, bridge } = makeBridgeHarness();
  const upstream = installFakeSubagents(mock.events, {
    script: { model: "provider/model:high" },
  });
  try {
    mock.events.emit(CH.runRequest, makeRunRequest());
    await mock.flushEvents();
    expect(busOn(mock, CH.runCompleted)[0]).toHaveProperty(
      "provenance.model",
      "provider/model",
    );
  } finally {
    upstream.uninstall();
    bridge.teardown();
  }
});

it("waits for the child even when Pi defaults to and forces background execution", () => {
  const { mock, bridge } = makeBridgeHarness();
  const fake = installFakeSubagents(mock.events, {
    asyncByDefault: true,
    forceTopLevelAsync: true,
    script: { mode: "stall", model: "provider/implementation" },
  });
  try {
    mock.events.emit(CH.runRequest, makeRunRequest());
    expect(fake.requests[0]?.params).toMatchObject({
      async: false,
      foregroundOnly: true,
    });
    expect(busOn(mock, CH.runAccepted)).toHaveLength(1);
    expect(busOn(mock, CH.runCompleted)).toHaveLength(0);
    expect(bridge.activeRunCount()).toBe(1);
    fake.respond();
    expect(busOn(mock, CH.runCompleted)).toHaveLength(1);
    expect(busOn(mock, CH.runCompleted)[0]).toHaveProperty(
      "outcome",
      "success",
    );
  } finally {
    fake.uninstall();
    bridge.teardown();
  }
});

it("never treats a background launch receipt as a completed implementation", () => {
  const { mock, bridge } = makeBridgeHarness();
  const fake = installFakeSubagents(mock.events, { script: { mode: "stall" } });
  try {
    mock.events.emit(CH.runRequest, makeRunRequest());
    fake.emitRawResponse({
      requestId: fake.requests[0]!.requestId,
      isError: false,
      result: {
        content: [{ type: "text", text: "Background subagent started" }],
        details: {
          mode: "single",
          results: [],
          asyncId: "background-id",
          asyncDir: "/tmp/background-id",
        },
      },
    });
    expect(busOn(mock, CH.runCompleted)).toHaveLength(0);
    expect(bridge.activeRunCount()).toBe(1);
    fake.respond();
    expect(busOn(mock, CH.runCompleted)).toHaveLength(1);
  } finally {
    fake.uninstall();
    bridge.teardown();
  }
});

it.each([{ exitCode: 1 }, { exitCode: 0, interrupted: true }])(
  "checks child terminal status even when the outer response has no error (%j)",
  (script) => {
    const { mock, bridge } = makeBridgeHarness();
    const fake = installFakeSubagents(mock.events, { script });
    try {
      mock.events.emit(CH.runRequest, makeRunRequest());
      expect(busOn(mock, CH.runCompleted)[0]).toHaveProperty(
        "outcome",
        "failure",
      );
    } finally {
      fake.uninstall();
      bridge.teardown();
    }
  },
);

it("keeps detached children owned until exit and never mistakes an interrupt receipt for cancellation", async () => {
  const { mock, bridge } = makeBridgeHarness();
  const fake = installFakeSubagents(mock.events, { script: { mode: "stall" } });
  try {
    const request = makeRunRequest();
    mock.events.emit(CH.runRequest, request);
    const receipt = {
      requestId: fake.requests[0]!.requestId,
      result: {
        details: {
          runId: "child-1",
          results: [{ detached: true, exitCode: -2 }],
        },
      },
    };
    fake.emitRawResponse(receipt);
    fake.emitRawResponse(receipt);
    const completed = busOn(mock, CH.runCompleted) as RunCompletedT[];
    expect(completed).toHaveLength(1);
    expect(completed[0]).toMatchObject({
      outcome: "blocked",
      workerPending: true,
    });
    expect(completed[0]?.decisionQuestion).toContain("supervisor decision");
    expect(bridge.activeRunCount()).toBe(1);
    mock.events.emit(CH.runCancel, {
      ...newEnvelope(),
      workflowRunId: request.workflowRunId,
      issueId: request.issue.id,
      executionId: completed[0]!.executionId,
      reason: "decision",
    });
    expect(fake.requests[1]?.params).toEqual({
      action: "interrupt",
      id: "child-1",
    });
    fake.emitRawResponse({
      requestId: fake.requests[1]!.requestId,
      result: { details: { results: [] } },
    });
    expect(busOn(mock, CH.runCancelled)).toHaveLength(0);
    mock.events.emit(UPSTREAM_EVENTS.foregroundComplete, {
      runId: "other",
      taskIndex: 0,
      state: "stopped",
      source: "foreground",
    });
    expect(bridge.activeRunCount()).toBe(1);
    mock.events.emit(UPSTREAM_EVENTS.foregroundComplete, {
      runId: "child-1",
      taskIndex: 0,
      state: "stopped",
      source: "foreground",
    });
    expect(busOn(mock, CH.runCancelled)).toHaveLength(1);
    expect(bridge.activeRunCount()).toBe(0);
    expect(busOn(mock, CH.runCompleted)).toHaveLength(1);
  } finally {
    fake.uninstall();
    bridge.teardown();
  }
});

it("cannot acknowledge a detached child without an upstream run ID", () => {
  const { mock, bridge } = makeBridgeHarness();
  const fake = installFakeSubagents(mock.events, { script: { mode: "stall" } });
  try {
    const request = makeRunRequest();
    mock.events.emit(CH.runRequest, request);
    fake.emitRawResponse({
      requestId: fake.requests[0]!.requestId,
      result: { details: { results: [{ detached: true, exitCode: -2 }] } },
    });
    mock.events.emit(CH.runCancel, {
      ...newEnvelope(),
      workflowRunId: request.workflowRunId,
      issueId: request.issue.id,
      reason: "stop",
    });
    expect(busOn(mock, CH.runCancelled)).toHaveLength(0);
    expect(fake.cancels).toHaveLength(0);
    expect(bridge.activeRunCount()).toBe(1);
  } finally {
    fake.uninstall();
    bridge.teardown();
  }
});

describe("explicit human halt", () => {
  it("cancels only the selected queued issue and rejects delayed work from its old epoch", async () => {
    const { mock, bridge } = makeBridgeHarness();
    const fake = installFakeSubagents(mock.events, {
      singleForeground: true,
      script: { mode: "stall" },
    });
    const request = (id: string, epoch = 3) =>
      makeRunRequest({
        issue: { id, title: id },
        workflowRunId: `run/${id}/${epoch}`,
        leaseEpoch: epoch,
      });
    try {
      for (const id of ["working", "halt-me", "next"])
        mock.events.emit(CH.runRequest, request(id));
      const notice = {
        issueId: "halt-me",
        leaseEpoch: 4,
        workflowRunIds: [] as string[],
      };
      mock.events.emit("workgraph:ui:issue-halted", notice);
      expect(notice.workflowRunIds).toEqual(["run/halt-me/3"]);
      for (const workflowRunId of notice.workflowRunIds)
        mock.events.emit(CH.runCancel, {
          ...newEnvelope(),
          workflowRunId,
          issueId: notice.issueId,
        });
      expect(fake.cancels).toEqual([]); // Queued work never reaches the child runtime.
      expect(busOn(mock, CH.runCancelled)).toContainEqual(
        expect.objectContaining({ issueId: "halt-me" }),
      );
      expect(bridge.activeRunCount()).toBe(2);
      mock.events.emit(CH.runRequest, request("halt-me"));
      expect(busOn(mock, CH.runRejected)).toContainEqual(
        expect.objectContaining({
          issueId: "halt-me",
          reason: "Issue halted by the user",
        }),
      );
      fake.respond();
      await mock.flushEvents();
      expect(fake.requests).toHaveLength(2);
      expect(fake.requests[1]!.params.task).toContain("next");
      // A later explicit resume/follow-up has a fresh epoch and can run.
      mock.events.emit(CH.runRequest, request("halt-me", 5));
      fake.respond();
      await mock.flushEvents();
      expect(fake.requests).toHaveLength(3);
      expect(fake.requests[2]!.params.task).toContain("halt-me");
    } finally {
      fake.uninstall();
      bridge.teardown();
    }
  });
  it("stops the selected running child and lets an unrelated queued issue continue", async () => {
    const { mock, bridge } = makeBridgeHarness();
    const fake = installFakeSubagents(mock.events, {
      singleForeground: true,
      script: { mode: "stall" },
    });
    try {
      mock.events.emit(CH.runRequest, makeRunRequest());
      mock.events.emit(
        CH.runRequest,
        makeRunRequest({
          issue: { id: "other", title: "Other task" },
          workflowRunId: "run/other",
        }),
      );
      const notice = {
        issueId: "wg-7",
        leaseEpoch: 4,
        workflowRunIds: [] as string[],
      };
      mock.events.emit("workgraph:ui:issue-halted", notice);
      for (const workflowRunId of notice.workflowRunIds)
        mock.events.emit(CH.runCancel, {
          ...newEnvelope(),
          workflowRunId,
          issueId: notice.issueId,
        });
      await mock.flushEvents();
      expect(fake.cancels).toEqual([fake.requests[0]!.requestId]);
      expect(fake.requests).toHaveLength(2);
      expect(bridge.activeRunCount()).toBe(1);
      expect(busOn(mock, CH.runCancelled)).toContainEqual(
        expect.objectContaining({ issueId: "wg-7" }),
      );
      expect(busOn(mock, CH.runCompleted)).toHaveLength(0);
    } finally {
      fake.uninstall();
      bridge.teardown();
    }
  });
});

it("continues a follow-up in the original PR worktree with new run fencing for every role", async () => {
  const dir = mkdtempSync(join(tmpdir(), "workgraph-follow-up-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.com",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "--allow-empty",
    "-qm",
    "seed",
  );
  const { mock, bridge } = makeBridgeHarness({
    finalization: { instructions: "Deliver existing PR" },
  });
  const fake = installFakeSubagents(mock.events);
  try {
    mock.events.emit(
      CH.runRequest,
      makeRunRequest({
        workflowRunId: "run/original",
        workspace: { repoPath: dir, baseRevision: "", requiresIsolation: true },
      }),
    );
    await mock.flushEvents();
    const checkout = fake.requests[0]!.params.cwd as string;
    writeFileSync(
      join(checkout, "existing-change.txt"),
      "preserve this PR implementation",
    );
    for (const role of ["implementer", "reviewer", "revision", "finalizer"] as const) {
      mock.events.emit(
        CH.runRequest,
        makeRunRequest({
          role,
          workflowRunId: "run/follow-up",
          leaseEpoch: 5,
          workspace: {
            repoPath: dir,
            baseRevision: "",
            requiresIsolation: true,
            sourceWorkflowRunId: "run/original",
          },
        }),
      );
      await mock.flushEvents();
    }
    expect(fake.requests).toHaveLength(5);
    expect(fake.requests.every((r) => r.params.cwd === checkout)).toBe(true);
    expect(
      readFileSync(join(checkout, "existing-change.txt"), "utf8"),
    ).toContain("preserve");
    expect(busOn(mock, CH.runAccepted).slice(1)).toEqual(
      Array.from({ length: 4 }, () =>
        expect.objectContaining({
          workflowRunId: "run/follow-up",
          leaseEpoch: 5,
        }),
      ),
    );
    expect(git("status", "--porcelain")).toBe("");
  } finally {
    fake.uninstall();
    bridge.teardown();
    rmSync(dir, { recursive: true, force: true });
  }
});
