/**
 * The lifecycle and judgment gate (spec-phase-3): guarded phase
 * transitions, the policy/independence table, failure fingerprints, and
 * the coordinator's full judgment loop driven through the per-role
 * scriptable fake executor — clean accept, same-author rejection,
 * fingerprint escalation, revision rounds, revision bounds, and advisory
 * tiers — plus the approved-only claiming rule the gate rests on.
 *
 * Timer discipline follows the repo convention (no fake timers anywhere):
 * huge poll/heartbeat intervals so timers never fire mid-test, tiny REAL
 * discovery/accept timeouts, event-driven ticks via `agent_settled`, and
 * mock-pi's `flushEvents()` draining the completion handler's promise —
 * which spans the whole judgment chain by construction.
 *
 * Run via `npm run test:judgment`.
 */
import { afterEach, describe, expect, it } from "vitest";
import { listComments, getOpLog, resetOpLog } from "../src/store.ts";
import type { WorkgraphConfig } from "../src/config.ts";
import {
  registerCoordinator,
  type CoordinatorController,
} from "../src/coordinator.ts";
import { resetIdentityForTest, setWorkerIdOverride } from "../src/identity.ts";
import { reclaimAndLeaveReady } from "../src/sweep.ts";
import { heldLeases, resetLeasesForTest } from "../src/lease.ts";
import {
  escalate,
  LifecycleError,
  lifecycleVersionOf,
  phaseOf,
  transition,
} from "../src/lifecycle.ts";
import {
  checkIndependence,
  DEFAULT_POLICY,
  resolvePolicy,
} from "../src/policy.ts";
import {
  artifactDigest,
  canonicalFindings,
  failureFingerprint,
  MAX_SUMMARY_CHARS,
  parseVerdict,
  TRUNCATION_MARKER,
  VerdictError,
  verdictSummary,
} from "../src/verdict.ts";
import {
  WORKGRAPH_ATTEMPT_KEY,
  WORKGRAPH_LAST_VERDICT_KEY,
  WORKGRAPH_PHASE_KEY,
  WORKGRAPH_WORKFLOW_CLASS_KEY,
  type VerdictT,
} from "../src/types.ts";
import { preProofConfig } from "./helpers/config.ts";
import { installFakeExecutor } from "./helpers/fake-executor.ts";
import { registerWorkgraphTools } from "../src/tools.ts";
import { registerPiSubagentsExecutor } from "../src/adapters/pi-subagents.ts";
import { installFakeSubagents } from "./helpers/fake-subagents.ts";
import {
  asExtensionAPI,
  makeEventContext,
  makeMockPi,
  makeToolContext,
  type MockPi,
} from "./helpers/mock-pi.ts";
import {
  makeScratchGraph,
  makeScratchRepo,
  type ScratchGraph,
} from "./helpers/scratch.ts";

const WORKER = "judgment-test-worker";

/** The shared timers — huge scheduling timers (event-driven ticks only),
 *  tiny REAL protocol timeouts (bounded discovery/accept waits resolve
 *  fast). */
const CONFIG = preProofConfig({ workerIdOverride: WORKER });

/** Distinct author/reviewer provenance — independent under every policy. */
const IMPL_PROV = {
  harness: "fake",
  model: "impl-model",
  provider: "prov-impl",
};
const REV_PROV = { harness: "fake", model: "rev-model", provider: "prov-rev" };

const CLEAN_VERDICT: VerdictT = { findings: [] };

function blockingVerdict(criterion: string): VerdictT {
  return {
    findings: [{ criterion, severity: "blocking", note: "does not hold" }],
  };
}

/**
 * The reviewer's answer to the recheck every blocking verdict gets: it keeps
 * its one blocker. (These suites run with tree binding off, so no citation
 * is checked; the recheck is asked for either way.) A recheck is a reviewer
 * request, so it takes the next entry of a reviewer array.
 */
const KEEP_BLOCKER = {
  answers: [{ n: 1, decision: "keep", reason: "it still does not hold" }],
};

function advisoryVerdict(criterion: string): VerdictT {
  return {
    findings: [{ criterion, severity: "advisory", note: "could be tighter" }],
  };
}

interface Harness {
  mock: MockPi;
  coordinator: CoordinatorController;
  config: WorkgraphConfig;
}

function makeHarness(overrides: Partial<WorkgraphConfig> = {}): Harness {
  const mock = makeMockPi();
  // A `policy` override merges over the pre-proof pin per tier and per gate:
  // `{ high: { maxRevisions: 1 } }` changes one knob and keeps the pin.
  const config = preProofConfig({ ...CONFIG, ...overrides });
  setWorkerIdOverride(WORKER);
  const coordinator = registerCoordinator(asExtensionAPI(mock), {
    getConfig: () => config,
  });
  return { mock, coordinator, config };
}

function settle(mock: MockPi, ctx: unknown): Promise<unknown[]> {
  return mock.emit(
    "agent_settled",
    { type: "agent_settled" },
    ctx as Parameters<MockPi["emit"]>[2],
  );
}

function metadataOf(graph: ScratchGraph, id: string): Record<string, unknown> {
  return (graph.showIssue(id).metadata ?? {}) as Record<string, unknown>;
}

/** Approve an issue the way workgraph_approve does, from outside this
 *  process (setup writes go through scratch's synchronous bd). */
function approve(
  graph: ScratchGraph,
  id: string,
  opts: {
    riskTier?: string;
    acceptance?: string;
    workflowClass?: "oneshot" | "reviewed" | "planned";
  } = {},
): void {
  const args = [
    "update",
    id,
    "--set-metadata",
    "workgraph_lifecycle_version=1",
    "--set-metadata",
    "workgraph_phase=ready",
    "--set-metadata",
    `workgraph_risk_tier=${opts.riskTier ?? "medium"}`,
    "--set-metadata",
    `workgraph_workflow_class=${opts.workflowClass ?? "reviewed"}`,
  ];
  if (opts.acceptance) args.push("--acceptance", opts.acceptance);
  args.push("--actor", "approver");
  graph.op(args);
}

async function auditCount(
  dir: string,
  id: string,
  kind: string,
): Promise<number> {
  const comments = await listComments(dir, id);
  return comments.filter((c) => c.text.startsWith(`workgraph-lease ${kind} `))
    .length;
}

async function verdictCount(dir: string, id: string): Promise<number> {
  const comments = await listComments(dir, id);
  return comments.filter((c) => c.text.startsWith("workgraph-verdict verdict "))
    .length;
}

afterEach(() => {
  resetLeasesForTest();
  resetIdentityForTest();
});

// ---------------------------------------------------------------------------
// lifecycle: the transition table
// ---------------------------------------------------------------------------

describe("lifecycle transitions", () => {
  it("walks every legal edge, stamping lifecycle v1 lazily at the entry edges", async () => {
    const mock = makeMockPi();
    const graph = makeScratchGraph({ prefix: "lcwalk" });
    try {
      // Legacy entry: <none> → ready stamps v1 (workgraph_approve's edge).
      const id = graph.createIssue("full lifecycle walk");
      expect(lifecycleVersionOf(graph.showIssue(id))).toBeUndefined();
      await transition(graph.dir, id, undefined, "ready");
      let shown = graph.showIssue(id);
      expect(phaseOf(shown)).toBe("ready");
      expect(lifecycleVersionOf(shown)).toBe(1);

      // The full happy path plus the revision cycle, edge by edge.
      const walk: [
        expect: Parameters<typeof transition>[2],
        to: Parameters<typeof transition>[3],
      ][] = [
        ["ready", "implementing"],
        ["implementing", "reviewing"],
        ["reviewing", "revising"],
        ["revising", "revising"], // new execution accepted
        ["revising", "reviewing"], // implementation completed
        ["reviewing", "verifying"],
        ["verifying", "accepted"],
      ];
      for (const [from, to] of walk) {
        await transition(graph.dir, id, from, to);
        expect(phaseOf(graph.showIssue(id)), `${from} → ${to}`).toBe(to);
      }

      // Companion fields ride the SAME write as the phase.
      const second = graph.createIssue("draft entry");
      graph.op(["update", second, "--set-metadata", "workgraph_phase=draft"]);
      await transition(graph.dir, second, "draft", "ready", {
        fields: { workgraph_risk_tier: "high" },
      });
      shown = graph.showIssue(second);
      expect(phaseOf(shown)).toBe("ready");
      expect(lifecycleVersionOf(shown)).toBe(1); // draft entry stamps v1 too
      expect(shown.metadata?.workgraph_risk_tier).toBe("high");
    } finally {
      graph.cleanup();
    }
  }, 60_000);

  it("throws LifecycleError on every illegal edge", async () => {
    const mock = makeMockPi();
    const graph = makeScratchGraph({ prefix: "lcbad" });
    try {
      const id = graph.createIssue("illegal edges");
      graph.op([
        "update",
        id,
        "--set-metadata",
        "workgraph_lifecycle_version=1",
        "--set-metadata",
        "workgraph_phase=implementing",
      ]);
      // implementing → accepted skips the whole gate.
      await expect(
        transition(graph.dir, id, "implementing", "accepted"),
      ).rejects.toThrow(LifecycleError);
      // reviewing → accepted skips verification.
      graph.op(["update", id, "--set-metadata", "workgraph_phase=reviewing"]);
      await expect(
        transition(graph.dir, id, "reviewing", "accepted"),
      ).rejects.toThrow(LifecycleError);
      // accepted is terminal as a phase (close is a status change).
      graph.op(["update", id, "--set-metadata", "workgraph_phase=accepted"]);
      await expect(
        transition(graph.dir, id, "accepted", "ready"),
      ).rejects.toThrow(LifecycleError);
      // A LEGACY issue can only enter at ready (approve) or implementing
      // (compat claim), never mid-lifecycle.
      const legacy = graph.createIssue("legacy mid-entry");
      await expect(
        transition(graph.dir, legacy, undefined, "reviewing"),
      ).rejects.toThrow(LifecycleError);
      // Nothing above wrote a phase to the legacy issue.
      expect(phaseOf(graph.showIssue(legacy))).toBeUndefined();
    } finally {
      graph.cleanup();
    }
  }, 60_000);

  it("loses the compare-and-set race: a stale expect throws and writes nothing", async () => {
    const mock = makeMockPi();
    const graph = makeScratchGraph({ prefix: "lccas" });
    try {
      const id = graph.createIssue("raced transition");
      graph.op([
        "update",
        id,
        "--set-metadata",
        "workgraph_lifecycle_version=1",
        "--set-metadata",
        "workgraph_phase=reviewing", // a concurrent writer got here first
      ]);
      await expect(
        transition(graph.dir, id, "implementing", "reviewing"),
      ).rejects.toThrow(LifecycleError);
      // No partial metadata landed.
      expect(phaseOf(graph.showIssue(id))).toBe("reviewing");
      expect(metadataOf(graph, id)[WORKGRAPH_ATTEMPT_KEY]).toBeUndefined();
    } finally {
      graph.cleanup();
    }
  }, 30_000);

  it("escalate() is guarded to active phases with the same CAS discipline", async () => {
    const mock = makeMockPi();
    const graph = makeScratchGraph({ prefix: "lcesc" });
    try {
      const id = graph.createIssue("escalation");
      graph.op([
        "update",
        id,
        "--set-metadata",
        "workgraph_lifecycle_version=1",
        "--set-metadata",
        "workgraph_phase=reviewing",
      ]);
      await escalate(graph.dir, id, "reviewing");
      expect(phaseOf(graph.showIssue(id))).toBe("escalated");
      // Escalated is terminal: the stale expect now loses the CAS.
      await expect(escalate(graph.dir, id, "reviewing")).rejects.toThrow(
        LifecycleError,
      );
      // Non-active phases never escalate at all (a runtime guard — the
      // type admits any phase).
      await expect(escalate(graph.dir, id, "accepted")).rejects.toThrow(
        LifecycleError,
      );
    } finally {
      graph.cleanup();
    }
  }, 30_000);
});

// ---------------------------------------------------------------------------
// policy: gate modes, independence, fingerprints
// ---------------------------------------------------------------------------

describe("policy and independence", () => {
  it("resolvePolicy: tier defaults, per-knob merge, conservative fallback", () => {
    expect(resolvePolicy("low")).toEqual(DEFAULT_POLICY.low);
    expect(resolvePolicy("low").gates.review).toBe("observe");
    expect(resolvePolicy("medium").gates.review).toBe("enforce");
    expect(resolvePolicy("high").requireAuthorIndependence).toEqual({
      model: true,
    });
    // Unknown/missing tier falls back to medium (enforce — conservative).
    expect(resolvePolicy(undefined).gates.review).toBe("enforce");
    expect(resolvePolicy("bogus").gates.review).toBe("enforce");
    // A partial override changes ONE knob and drops none.
    const merged = resolvePolicy("high", { high: { maxRevisions: 1 } });
    expect(merged.maxRevisions).toBe(1);
    expect(merged.gates.review).toBe("enforce");
    expect(merged.requireAuthorIndependence).toEqual({
      model: true,
    });
  });

  it("checkIndependence fails closed and floors on executionId equality", () => {
    const blocking = resolvePolicy("medium");
    const advisory = resolvePolicy("low");
    // Same model+provider under a requiring policy → non-independent.
    expect(
      checkIndependence({ author: IMPL_PROV, reviewer: IMPL_PROV }, blocking)
        .independent,
    ).toBe(false);
    // Differing on every required axis → independent.
    expect(
      checkIndependence({ author: IMPL_PROV, reviewer: REV_PROV }, blocking)
        .independent,
    ).toBe(true);
    expect(
      checkIndependence(
        {
          author: IMPL_PROV,
          reviewer: { ...REV_PROV, provider: IMPL_PROV.provider },
        },
        blocking,
      ).independent,
    ).toBe(true);
    expect(
      checkIndependence(
        {
          author: IMPL_PROV,
          reviewer: { ...REV_PROV, model: IMPL_PROV.model },
        },
        blocking,
      ).independent,
    ).toBe(false);
    // FAIL CLOSED: missing provenance on a required axis counts as a match.
    expect(
      checkIndependence(
        { author: IMPL_PROV, reviewer: { harness: "fake" } },
        blocking,
      ).independent,
    ).toBe(false);
    expect(
      checkIndependence({ author: undefined, reviewer: undefined }, blocking)
        .independent,
    ).toBe(false);
    // No requirement (low tier) → provenance is not consulted…
    expect(
      checkIndependence({ author: IMPL_PROV, reviewer: IMPL_PROV }, advisory)
        .independent,
    ).toBe(true);
    // …but the executionId floor applies under EVERY policy.
    expect(
      checkIndependence(
        {
          author: IMPL_PROV,
          reviewer: REV_PROV,
          authorExecutionId: "exec-1",
          reviewerExecutionId: "exec-1",
        },
        advisory,
      ).independent,
    ).toBe(false);
  });

  it("failure fingerprints canonicalize findings and track the artifact digest", () => {
    const a = { criterion: "b-crit", severity: "blocking" as const };
    const b = { criterion: "a-crit", severity: "blocking" as const };
    const digest = artifactDigest(["src/x.ts", "src/y.ts"]);
    // Order-insensitive: canonicalization sorts by criterion+severity.
    expect(failureFingerprint([a, b], digest)).toBe(
      failureFingerprint([b, a], digest),
    );
    expect(artifactDigest(["src/y.ts", "src/x.ts"])).toBe(digest);
    // Different findings or a different artifact digest change the print.
    expect(failureFingerprint([a], digest)).not.toBe(
      failureFingerprint([a, b], digest),
    );
    expect(failureFingerprint([a], digest)).not.toBe(
      failureFingerprint([a], artifactDigest(["src/z.ts"])),
    );
    // The degenerate-but-deliberate case: empty artifact lists digest to a
    // constant, so identical findings on empty artifacts repeat exactly.
    expect(failureFingerprint([a], artifactDigest([]))).toBe(
      failureFingerprint([a], artifactDigest([])),
    );
  });

  it("parseVerdict rejects malformed payloads; summaries and evidence are capped", () => {
    expect(() => parseVerdict(undefined)).toThrow(VerdictError);
    expect(() => parseVerdict({ findings: "nope" })).toThrow(VerdictError);
    expect(() =>
      parseVerdict({ findings: [{ criterion: "x", severity: "fatal" }] }),
    ).toThrow(VerdictError);
    const ok = parseVerdict(blockingVerdict("criterion-x"));
    expect(ok.findings).toHaveLength(1);

    const huge = "e".repeat(5_000);
    const capped = canonicalFindings([
      { criterion: "c", severity: "advisory", evidence: huge },
    ]);
    expect(capped[0]!.evidence!.length).toBeLessThan(huge.length);
    expect(capped[0]!.evidence!.endsWith(TRUNCATION_MARKER)).toBe(true);

    const summary = verdictSummary({
      findings: [
        {
          criterion: "c".repeat(500),
          severity: "blocking",
        },
      ],
    });
    expect(summary.startsWith("reject blocking=1 advisory=0")).toBe(true);
    expect(summary.length).toBeLessThanOrEqual(
      MAX_SUMMARY_CHARS + TRUNCATION_MARKER.length,
    );
    expect(verdictSummary(CLEAN_VERDICT)).toBe("pass blocking=0 advisory=0");
  });
});

// ---------------------------------------------------------------------------
// the judgment gate, end to end
// ---------------------------------------------------------------------------

describe("judgment gate flows", () => {
  it("a clean independent verdict verifies, accepts, and closes the issue", async () => {
    resetLeasesForTest();
    const graph = makeScratchGraph({ prefix: "jgok", seed: 1 });
    const id = graph.seededIds[0]!;
    approve(graph, id, { acceptance: "does the thing" });
    const { mock, coordinator } = makeHarness();
    const fake = installFakeExecutor(mock.events, {
      roles: ["implementer", "reviewer"],
      roleScripts: {
        implementer: { provenance: IMPL_PROV, artifacts: ["src/thing.ts"] },
        reviewer: { provenance: REV_PROV, verdict: CLEAN_VERDICT },
      },
    });
    const ectx = makeEventContext(graph.dir);
    try {
      await settle(mock, ectx.ctx);
      await mock.flushEvents();

      const shown = graph.showIssue(id);
      expect(shown.status).toBe("closed");
      const metadata = metadataOf(graph, id);
      expect(metadata[WORKGRAPH_PHASE_KEY]).toBe("accepted");
      expect(String(metadata[WORKGRAPH_LAST_VERDICT_KEY])).toMatch(/^pass/);
      // The reviewer saw the acceptance criteria and the artifacts.
      const review = fake.requests.find((r) => r.role === "reviewer")!;
      expect(review.issue.acceptanceCriteria).toBe("does the thing");
      expect(
        (review as typeof review & { artifacts?: string[] }).artifacts,
      ).toEqual(["src/thing.ts"]);
      // Verdict persisted; close audited; nothing left held or supervised.
      expect(await verdictCount(graph.dir, id)).toBe(1);
      expect(await auditCount(graph.dir, id, "judgment-closed")).toBe(1);
      expect(heldLeases(graph.dir)).toHaveLength(0);
      expect(coordinator.current()).toBeNull();
    } finally {
      fake.uninstall();
      await coordinator.teardown(ectx.ctx);
      graph.cleanup();
    }
  }, 60_000);

  it("a same-author review is rejected as non-independent; nobody else offers → escalated", async () => {
    resetLeasesForTest();
    const graph = makeScratchGraph({ prefix: "jgsa", seed: 1 });
    const id = graph.seededIds[0]!;
    approve(graph, id); // medium: independence required
    const { mock, coordinator } = makeHarness();
    const fake = installFakeExecutor(mock.events, {
      roles: ["implementer", "reviewer"],
      roleScripts: {
        implementer: { provenance: IMPL_PROV },
        // The "review" comes from the SAME model+provider as the author.
        reviewer: { provenance: IMPL_PROV, verdict: CLEAN_VERDICT },
      },
    });
    const ectx = makeEventContext(graph.dir);
    try {
      await settle(mock, ectx.ctx);
      await mock.flushEvents();

      const shown = graph.showIssue(id);
      expect(shown.status).toBe("blocked");
      expect(metadataOf(graph, id)[WORKGRAPH_PHASE_KEY]).toBe("escalated");
      expect(await auditCount(graph.dir, id, "review-rejected")).toBe(1);
      expect(await auditCount(graph.dir, id, "escalated")).toBe(1);
      // The non-independent verdict was never persisted as judgment.
      expect(await verdictCount(graph.dir, id)).toBe(0);
      expect(heldLeases(graph.dir)).toHaveLength(0);
    } finally {
      fake.uninstall();
      await coordinator.teardown(ectx.ctx);
      graph.cleanup();
    }
  }, 60_000);

  it("two identical blocking verdicts promote reviewed work to planned — no third revision", async () => {
    resetLeasesForTest();
    const graph = makeScratchGraph({ prefix: "jgfp", seed: 1 });
    const id = graph.seededIds[0]!;
    approve(graph, id);
    const { mock, coordinator } = makeHarness();
    const fake = installFakeExecutor(mock.events, {
      roles: ["implementer", "reviewer", "revision"],
      roleScripts: {
        implementer: { provenance: IMPL_PROV },
        revision: { provenance: IMPL_PROV }, // artifacts stay [] — same digest
        // A single script repeats: byte-identical blocking verdict each
        // round, kept on each recheck.
        reviewer: {
          provenance: REV_PROV,
          verdict: blockingVerdict("criterion-x"),
          recheck: KEEP_BLOCKER,
        },
      },
    });
    const ectx = makeEventContext(graph.dir);
    try {
      await settle(mock, ectx.ctx);
      await mock.flushEvents();

      const shown = graph.showIssue(id);
      expect(shown.status).toBe("open");
      const metadata = metadataOf(graph, id);
      expect(metadata[WORKGRAPH_PHASE_KEY]).toBe("ready");
      expect(metadata[WORKGRAPH_WORKFLOW_CLASS_KEY]).toBe("planned");
      // Exactly ONE revision ran (the repeat escalated instead of a second).
      expect(await auditCount(graph.dir, id, "revision-requested")).toBe(1);
      // The promoted planned workflow starts a fresh attempt sequence.
      expect(Number(metadata[WORKGRAPH_ATTEMPT_KEY])).toBe(1);
      // Both verdicts were persisted before the gate decided.
      expect(await verdictCount(graph.dir, id)).toBe(2);
      expect(await auditCount(graph.dir, id, "workflow-promoted")).toBe(1);
      expect(heldLeases(graph.dir)).toHaveLength(0);
    } finally {
      fake.uninstall();
      await coordinator.teardown(ectx.ctx);
      graph.cleanup();
    }
  }, 60_000);

  it("blocking findings then a clean verdict: revising → reviewing → accepted and closed", async () => {
    resetLeasesForTest();
    const graph = makeScratchGraph({ prefix: "jgrev", seed: 1 });
    const id = graph.seededIds[0]!;
    approve(graph, id);
    const { mock, coordinator } = makeHarness();
    const fake = installFakeExecutor(mock.events, {
      roles: ["implementer", "reviewer", "revision"],
      roleScripts: {
        implementer: { provenance: IMPL_PROV },
        revision: { provenance: IMPL_PROV, artifacts: ["src/fixed.ts"] },
        // The review, the recheck of its blocker, the second review.
        reviewer: [
          { provenance: REV_PROV, verdict: blockingVerdict("criterion-x") },
          { provenance: REV_PROV, recheck: KEEP_BLOCKER },
          { provenance: REV_PROV, verdict: CLEAN_VERDICT },
        ],
      },
    });
    const ectx = makeEventContext(graph.dir);
    try {
      await settle(mock, ectx.ctx);
      await mock.flushEvents();

      const shown = graph.showIssue(id);
      expect(shown.status).toBe("closed");
      const metadata = metadataOf(graph, id);
      expect(metadata[WORKGRAPH_PHASE_KEY]).toBe("accepted");
      expect(Number(metadata[WORKGRAPH_ATTEMPT_KEY])).toBe(2);
      expect(String(metadata[WORKGRAPH_LAST_VERDICT_KEY])).toMatch(/^pass/);
      expect(await auditCount(graph.dir, id, "revision-requested")).toBe(1);
      expect(await verdictCount(graph.dir, id)).toBe(2);
      // The revision request carried the structured findings, serialized
      // one canonical-JSON finding per entry (protocol v1's string array).
      const revision = fake.requests.find((r) => r.role === "revision")!;
      expect(revision.priorFindings).toHaveLength(1);
      expect(JSON.parse(revision.priorFindings![0]!)).toMatchObject({
        criterion: "criterion-x",
        severity: "blocking",
      });
      expect(revision.attempt).toBe(2);
    } finally {
      fake.uninstall();
      await coordinator.teardown(ectx.ctx);
      graph.cleanup();
    }
  }, 60_000);

  it("maxRevisions exhausted promotes reviewed work to planned", async () => {
    resetLeasesForTest();
    const graph = makeScratchGraph({ prefix: "jgmax", seed: 1 });
    const id = graph.seededIds[0]!;
    approve(graph, id, { riskTier: "high" });
    const { mock, coordinator } = makeHarness({
      policy: { high: { maxRevisions: 1 } },
    });
    const fake = installFakeExecutor(mock.events, {
      roles: ["implementer", "reviewer", "revision"],
      roleScripts: {
        implementer: { provenance: IMPL_PROV },
        revision: { provenance: IMPL_PROV, artifacts: ["src/attempt2.ts"] },
        // DIFFERENT criteria each round: the fingerprint changes, so the
        // revision BOUND (not the fingerprint) is what escalates.
        reviewer: [
          { provenance: REV_PROV, verdict: blockingVerdict("criterion-a") },
          { provenance: REV_PROV, recheck: KEEP_BLOCKER },
          { provenance: REV_PROV, verdict: blockingVerdict("criterion-b") },
          { provenance: REV_PROV, recheck: KEEP_BLOCKER },
        ],
      },
    });
    const ectx = makeEventContext(graph.dir);
    try {
      await settle(mock, ectx.ctx);
      await mock.flushEvents();

      const shown = graph.showIssue(id);
      expect(shown.status).toBe("open");
      expect(metadataOf(graph, id)[WORKGRAPH_PHASE_KEY]).toBe("ready");
      expect(metadataOf(graph, id)[WORKGRAPH_WORKFLOW_CLASS_KEY]).toBe(
        "planned",
      );
      expect(await auditCount(graph.dir, id, "revision-requested")).toBe(1);
      expect(await auditCount(graph.dir, id, "workflow-promoted")).toBe(1);
      expect(await verdictCount(graph.dir, id)).toBe(2);
    } finally {
      fake.uninstall();
      await coordinator.teardown(ectx.ctx);
      graph.cleanup();
    }
  }, 60_000);

  it("advisory findings on a low tier pass the gate and are persisted anyway", async () => {
    resetLeasesForTest();
    const graph = makeScratchGraph({ prefix: "jgadv", seed: 1 });
    const id = graph.seededIds[0]!;
    approve(graph, id, { riskTier: "low" });
    const { mock, coordinator } = makeHarness();
    const fake = installFakeExecutor(mock.events, {
      roles: ["implementer", "reviewer"],
      roleScripts: {
        // Low tier: no independence requirement — the default bare
        // provenance is fine (the executionId floor still applies).
        reviewer: { verdict: advisoryVerdict("style-nit") },
      },
    });
    const ectx = makeEventContext(graph.dir);
    try {
      await settle(mock, ectx.ctx);
      await mock.flushEvents();

      const shown = graph.showIssue(id);
      expect(shown.status).toBe("closed");
      const metadata = metadataOf(graph, id);
      expect(metadata[WORKGRAPH_PHASE_KEY]).toBe("accepted");
      expect(String(metadata[WORKGRAPH_LAST_VERDICT_KEY])).toContain(
        "advisory=1",
      );
      // Advisory findings are persisted even when continuation is allowed.
      const comments = await listComments(graph.dir, id);
      const verdicts = comments.filter((c) =>
        c.text.startsWith("workgraph-verdict verdict "),
      );
      expect(verdicts).toHaveLength(1);
      expect(verdicts[0]!.text).toContain("style-nit");
      expect(await auditCount(graph.dir, id, "revision-requested")).toBe(0);
    } finally {
      fake.uninstall();
      await coordinator.teardown(ectx.ctx);
      graph.cleanup();
    }
  }, 60_000);

  it("low-risk one-shot work verifies and closes without requesting review", async () => {
    resetLeasesForTest();
    const graph = makeScratchGraph({ prefix: "jgones", seed: 1 });
    const id = graph.seededIds[0]!;
    approve(graph, id, { riskTier: "low", workflowClass: "oneshot" });
    const { mock, coordinator } = makeHarness();
    const fake = installFakeExecutor(mock.events, {
      roles: ["implementer", "reviewer"],
      roleScripts: { implementer: { provenance: IMPL_PROV } },
    });
    const ectx = makeEventContext(graph.dir);
    try {
      await settle(mock, ectx.ctx);
      await mock.flushEvents();

      expect(fake.requests.map((r) => r.role)).toEqual(["implementer"]);
      expect(fake.requests[0]!.issue.workflowClass).toBe("oneshot");
      expect(graph.showIssue(id).status).toBe("closed");
      expect(metadataOf(graph, id)[WORKGRAPH_PHASE_KEY]).toBe("accepted");
      expect(await auditCount(graph.dir, id, "oneshot-closed")).toBe(1);
      expect(heldLeases(graph.dir)).toHaveLength(0);
    } finally {
      fake.uninstall();
      await coordinator.teardown(ectx.ctx);
      graph.cleanup();
    }
  }, 60_000);

  it("failed one-shot work is promoted to reviewed and returned ready", async () => {
    resetLeasesForTest();
    const graph = makeScratchGraph({ prefix: "jgprom", seed: 1 });
    const id = graph.seededIds[0]!;
    approve(graph, id, { riskTier: "low", workflowClass: "oneshot" });
    const { mock, coordinator } = makeHarness();
    const fake = installFakeExecutor(mock.events, {
      roles: ["implementer", "reviewer"],
      roleScripts: {
        implementer: { provenance: IMPL_PROV, outcome: "failure" },
      },
    });
    const ectx = makeEventContext(graph.dir);
    try {
      await settle(mock, ectx.ctx);
      await mock.flushEvents();

      expect(fake.requests.map((r) => r.role)).toEqual(["implementer"]);
      const shown = graph.showIssue(id);
      expect(shown.status).toBe("open");
      expect(metadataOf(graph, id)[WORKGRAPH_PHASE_KEY]).toBe("ready");
      expect(metadataOf(graph, id)[WORKGRAPH_WORKFLOW_CLASS_KEY]).toBe(
        "reviewed",
      );
      expect(await auditCount(graph.dir, id, "workflow-promoted")).toBe(1);
      expect(heldLeases(graph.dir)).toHaveLength(0);
    } finally {
      fake.uninstall();
      await coordinator.teardown(ectx.ctx);
      graph.cleanup();
    }
  }, 60_000);
});

// ---------------------------------------------------------------------------
// approved-only claiming (what the gate rests on)
// ---------------------------------------------------------------------------

describe("approved-only claiming", () => {
  it("legacy issues are skipped by default — no claim without the compat opt-in", async () => {
    resetLeasesForTest();
    const graph = makeScratchGraph({ prefix: "jgleg", seed: 1 });
    const { mock, coordinator } = makeHarness(); // compatLegacyIssues unset → false
    const fake = installFakeExecutor(mock.events, {
      behavior: "accept-complete",
    });
    const ectx = makeEventContext(graph.dir);
    try {
      resetOpLog();
      await settle(mock, ectx.ctx);
      await mock.flushEvents();

      expect(coordinator.current()).toBeNull();
      expect(heldLeases(graph.dir)).toHaveLength(0);
      const shown = graph.showIssue(graph.seededIds[0]!);
      expect(shown.status).toBe("open");
      expect(shown.assignee ?? "").toBe("");
      const log = getOpLog();
      expect(log.some((e) => (e.op === "claim" || e.op === "claimNext"))).toBe(false);
      expect(log.some((e) => e.op === "ready")).toBe(true);
    } finally {
      fake.uninstall();
      await coordinator.teardown(ectx.ctx);
      graph.cleanup();
    }
  }, 30_000);

  it("approved issues are claimed atomically BY ID (update --claim), lifecycle stamped in one write", async () => {
    resetLeasesForTest();
    const graph = makeScratchGraph({ prefix: "jgapv", seed: 2 });
    const approved = graph.seededIds[1]!;
    approve(graph, approved); // the other seed stays legacy
    const { mock, coordinator } = makeHarness();
    // Implementer-only: the run parks in reviewing (the default production
    // path until phase 5) — which is exactly the state we assert.
    const fake = installFakeExecutor(mock.events, {
      roles: ["implementer"],
      roleScripts: { implementer: { provenance: IMPL_PROV } },
    });
    const ectx = makeEventContext(graph.dir);
    try {
      resetOpLog();
      await settle(mock, ectx.ctx);
      await mock.flushEvents();

      // The APPROVED issue was claimed; the legacy one was left alone.
      const shown = graph.showIssue(approved);
      expect(shown.status).toBe("in_progress");
      const metadata = metadataOf(graph, approved);
      expect(metadata[WORKGRAPH_PHASE_KEY]).toBe("reviewing");
      expect(Number(metadata[WORKGRAPH_ATTEMPT_KEY])).toBe(1);
      expect(graph.showIssue(graph.seededIds[0]!).status).toBe("open");

      // Claim-by-id: atomic `update <id> --claim`, zero bare assignee writes.
      const log = getOpLog();
      const claims = log.filter((e) => (e.op === "claim" || e.op === "claimNext"));
      expect(claims).toHaveLength(1);
      expect(claims[0]!.op).toBe("claim");
      expect(claims[0]!.issueId).toBe(approved);
      expect(log.some((e) => e.op === "overwriteAssignee")).toBe(false);

      // Parked in reviewing with the lease heartbeat-held until shutdown.
      expect(heldLeases(graph.dir)).toHaveLength(1);
      expect(coordinator.current()?.phase).toBe("reviewing");
      await coordinator.teardown(ectx.ctx);
      expect(heldLeases(graph.dir)).toHaveLength(0);
    } finally {
      fake.uninstall();
      await coordinator.teardown(ectx.ctx);
      graph.cleanup();
    }
  }, 60_000);
});

describe("executor failure diagnostics", () => {
  it("queues a second issue behind an active review and completes both workflows", async () => {
    const { mock, coordinator, config } = makeHarness({
      subagentsExecutor: { enabled: true },
    });
    const bridge = registerPiSubagentsExecutor(asExtensionAPI(mock), {
      getConfig: () => config,
      probeVersion: () => "0.34.8",
    });
    // A git repository: the bridge cuts a worktree for every implementer.
    const graph = makeScratchRepo({ prefix: "serial", seed: 2 });
    for (const id of graph.seededIds) approve(graph, id);
    const fake = installFakeSubagents(mock.events, {
      singleForeground: true,
      script: [
        { model: "provider/implementer" },
        {
          model: "provider/reviewer",
          mode: "stall",
          structuredOutput: CLEAN_VERDICT,
        },
        { model: "provider/implementer" },
        { model: "provider/reviewer", structuredOutput: CLEAN_VERDICT },
      ],
    });
    const ectx = makeEventContext(graph.dir);
    try {
      await settle(mock, ectx.ctx);
      await expect
        .poll(() => fake.requests.length, { timeout: 30_000 })
        .toBe(2);
      await settle(mock, ectx.ctx);
      expect(bridge.activeRunCount()).toBe(2);
      expect(fake.requests).toHaveLength(2);
      fake.respond();
      await mock.flushEvents();
      for (const id of graph.seededIds) {
        expect(graph.showIssue(id).status).toBe("closed");
        expect(await auditCount(graph.dir, id, "escalated")).toBe(0);
      }
      expect(fake.requests.map((r) => r.params.agent)).toEqual([
        "worker",
        "reviewer",
        "worker",
        "reviewer",
      ]);
    } finally {
      await coordinator.teardown(ectx.ctx);
      fake.uninstall();
      bridge.teardown();
      graph.cleanup();
    }
  }, 90_000);

  it.each(["implementer", "reviewer", "finalizer"] as const)(
    "reports the %s executor error without masking it as missing structured output",
    async (role) => {
      const { mock, coordinator } = makeHarness({
        finalization: { instructions: "Export verified work" },
      });
      const graph = makeScratchGraph({ prefix: "execerr" });
      const id = graph.createIssue("preserve execution failures");
      approve(graph, id);
      const reason = "Rejected: a subagent call is already in progress.";
      const fake = installFakeExecutor(mock.events, {
        roles: ["implementer", "reviewer", "finalizer"],
        roleScripts: {
          implementer: { provenance: IMPL_PROV },
          reviewer: { provenance: REV_PROV, verdict: CLEAN_VERDICT },
          [role]: {
            provenance: role === "reviewer" ? REV_PROV : IMPL_PROV,
            outcome: "failure",
            executionError: reason,
          },
        },
      });
      const ectx = makeEventContext(graph.dir);
      try {
        await settle(mock, ectx.ctx);
        await mock.flushEvents();
        expect(graph.showIssue(id).status).toBe("blocked");
        expect(fake.requests.map((r) => r.role)).toEqual(
          role === "implementer"
            ? ["implementer"]
            : role === "reviewer"
              ? ["implementer", "reviewer"]
              : ["implementer", "reviewer", "finalizer"],
        );
        const comments = await listComments(graph.dir, id);
        const escalation = comments.find((c) =>
          c.text.startsWith("workgraph-lease escalated "),
        );
        expect(escalation?.text).toContain(`${role} execution failed`);
        expect(escalation?.text).toContain(reason);
        expect(comments.some((c) => c.text.includes("verdict-invalid"))).toBe(
          false,
        );
        expect(heldLeases(graph.dir)).toHaveLength(0);
        expect(coordinator.current()).toBeNull();
      } finally {
        fake.uninstall();
        await coordinator.teardown(ectx.ctx);
        graph.cleanup();
      }
    },
    60_000,
  );

  it.each(["ack", "ignore"] as const)(
    "parks a detached decision request without review and records cancellation %s",
    async (cancel) => {
      const { mock, coordinator } = makeHarness();
      const graph = makeScratchGraph({ prefix: "decision" });
      const id = graph.createIssue("choose password compatibility policy");
      approve(graph, id);
      const fake = installFakeExecutor(mock.events, {
        roles: ["implementer", "reviewer"],
        supportsCancellation: true,
        cancel,
        roleScripts: {
          implementer: {
            outcome: "blocked",
            decisionQuestion: "Allow a breaking change?",
            workerPending: true,
          },
        },
      });
      const ectx = makeEventContext(graph.dir);
      try {
        await settle(mock, ectx.ctx);
        await mock.flushEvents();
        expect(graph.showIssue(id).status).toBe("blocked");
        const metadata = metadataOf(graph, id);
        expect(metadata.workgraph_decision_pending).toBe(true);
        expect(metadata.workgraph_decision_question).toBe(
          "Allow a breaking change?",
        );
        expect(metadata.workgraph_halt_unconfirmed).toBe(cancel === "ignore");
        expect(metadata.workgraph_workspace_run_id).toBe(
          fake.requests[0]!.workflowRunId,
        );
        expect(fake.requests.map((r) => r.role)).toEqual(["implementer"]);
        expect(await auditCount(graph.dir, id, "decision-needed")).toBe(1);
        expect(await auditCount(graph.dir, id, "revision-requested")).toBe(0);
        expect(heldLeases(graph.dir)).toHaveLength(0);
        expect(coordinator.current()).toBeNull();
        await settle(mock, ectx.ctx);
        expect(fake.requests).toHaveLength(1);
      } finally {
        fake.uninstall();
        await coordinator.teardown(ectx.ctx);
        graph.cleanup();
      }
    },
    60_000,
  );

  it("stops the revision loop when a revisor requests a human decision", async () => {
    const { mock, coordinator } = makeHarness();
    const graph = makeScratchGraph({ prefix: "revdecision" });
    const id = graph.createIssue("revision needs a policy choice");
    approve(graph, id);
    const fake = installFakeExecutor(mock.events, {
      roles: ["implementer", "reviewer", "revision"],
      roleScripts: {
        implementer: { provenance: IMPL_PROV },
        reviewer: {
          provenance: REV_PROV,
          verdict: blockingVerdict("compatibility"),
          recheck: KEEP_BLOCKER,
        },
        revision: {
          outcome: "blocked",
          decisionQuestion: "Keep the legacy API?",
        },
      },
    });
    const ectx = makeEventContext(graph.dir);
    try {
      await settle(mock, ectx.ctx);
      await mock.flushEvents();
      // The review, the recheck of its blocker, then the revision.
      expect(fake.requests.map((r) => r.role)).toEqual([
        "implementer",
        "reviewer",
        "reviewer",
        "revision",
      ]);
      expect(metadataOf(graph, id).workgraph_decision_pending).toBe(true);
      expect(await auditCount(graph.dir, id, "decision-needed")).toBe(1);
      expect(graph.showIssue(id).status).toBe("blocked");
    } finally {
      fake.uninstall();
      await coordinator.teardown(ectx.ctx);
      graph.cleanup();
    }
  }, 60_000);

  it("an answered decision re-approves into a run that carries the answer and the retained workspace", async () => {
    const { mock, coordinator } = makeHarness();
    registerWorkgraphTools(asExtensionAPI(mock));
    const runTool = (name: string, params: unknown, cwd: string) =>
      mock.tools.get(name)!.execute(`call-${name}`, params, undefined, undefined, makeToolContext(cwd));
    const graph = makeScratchGraph({ prefix: "answered" });
    const id = graph.createIssue("choose password compatibility policy");
    approve(graph, id);
    const fake = installFakeExecutor(mock.events, {
      roles: ["implementer", "reviewer"],
      roleScripts: {
        implementer: [
          { outcome: "blocked", decisionQuestion: "Allow a breaking change?" },
          { provenance: IMPL_PROV },
        ],
        reviewer: { provenance: REV_PROV, verdict: CLEAN_VERDICT },
      },
    });
    const ectx = makeEventContext(graph.dir);
    try {
      await settle(mock, ectx.ctx);
      await mock.flushEvents();
      expect(metadataOf(graph, id).workgraph_decision_pending).toBe(true);
      await expect(runTool("workgraph_approve", { id }, graph.dir)).rejects.toThrow(
        /workgraph_answer_decision/,
      );

      await expect(
        runTool("workgraph_answer_decision", { id: graph.createIssue("other"), answer: "yes" }, graph.dir),
      ).rejects.toThrow(/no pending decision/);
      await runTool("workgraph_answer_decision", { id, answer: "Yes, bump the major." }, graph.dir);
      expect(metadataOf(graph, id).workgraph_decision_pending).toBe(false);
      expect(metadataOf(graph, id).workgraph_decision_answer).toBe("Yes, bump the major.");
      expect(await auditCount(graph.dir, id, "decision-answered")).toBe(1);

      // Tools read the shipped policy, where medium-risk work needs a check.
      await runTool("workgraph_approve", { id, check: "npm test" }, graph.dir);
      expect(phaseOf(graph.showIssue(id))).toBe("ready");
      await settle(mock, ectx.ctx);
      await mock.flushEvents();
      expect(fake.requests.map((r) => r.role)).toEqual(["implementer", "implementer", "reviewer"]);
      expect(fake.requests[0]!.decision).toBeUndefined();
      for (const request of fake.requests.slice(1)) {
        expect(request.decision).toEqual({
          question: "Allow a breaking change?",
          answer: "Yes, bump the major.",
        });
        expect(request.workspace.sourceWorkflowRunId).toBe(fake.requests[0]!.workflowRunId);
      }
      expect(phaseOf(graph.showIssue(id))).toBe("accepted");
      expect(graph.showIssue(id).status).toBe("closed");
    } finally {
      fake.uninstall();
      await coordinator.teardown(ectx.ctx);
      graph.cleanup();
    }
  }, 60_000);

  it("never accepts a failed review even when it includes a valid clean verdict", async () => {
    const { mock, coordinator } = makeHarness();
    const graph = makeScratchGraph({ prefix: "failrev" });
    const id = graph.createIssue("require successful review execution");
    approve(graph, id);
    const fake = installFakeExecutor(mock.events, {
      roles: ["implementer", "reviewer"],
      roleScripts: {
        implementer: { provenance: IMPL_PROV },
        reviewer: {
          provenance: REV_PROV,
          outcome: "failure",
          verdict: CLEAN_VERDICT,
          evidence: ["review process exited with code 1"],
        },
      },
    });
    const ectx = makeEventContext(graph.dir);
    try {
      await settle(mock, ectx.ctx);
      await mock.flushEvents();
      expect(graph.showIssue(id).status).toBe("blocked");
      expect(await verdictCount(graph.dir, id)).toBe(0);
      const comments = await listComments(graph.dir, id);
      expect(
        comments.find((c) => c.text.startsWith("workgraph-lease escalated "))
          ?.text,
      ).toContain("review process exited with code 1");
    } finally {
      fake.uninstall();
      await coordinator.teardown(ectx.ctx);
      graph.cleanup();
    }
  }, 60_000);
});

describe("caller-defined finalization", () => {
  it("reserves delivery for the operator even with a configured publisher", async () => {
    const { mock, coordinator } = makeHarness({
      finalization: { instructions: "Publish the result" },
      outcome: { instructions: "Notify others" },
    });
    const graph = makeScratchGraph({ prefix: "manual" });
    const id = graph.createIssue("Fix the test");
    approve(graph, id);
    graph.op(["update", id, "--set-metadata", "workgraph_delivery=manual"]);
    const fake = installFakeExecutor(mock.events, {
      roles: ["implementer", "reviewer", "finalizer"],
      roleScripts: {
        implementer: { provenance: IMPL_PROV },
        reviewer: {
          provenance: { ...REV_PROV, provider: IMPL_PROV.provider },
          verdict: CLEAN_VERDICT,
        },
      },
    });
    const ectx = makeEventContext(graph.dir);
    try {
      await settle(mock, ectx.ctx);
      await mock.flushEvents();
      expect(graph.showIssue(id).status).toBe("closed");
      expect(fake.requests.map((r) => r.role)).toEqual(["implementer", "reviewer"]);
      for (const r of fake.requests) {
        expect(r.issue.description).toContain("Do not push");
      }
      expect(graph.showIssue(id).description ?? "").not.toContain("Do not push");
    } finally {
      fake.uninstall();
      await coordinator.teardown(ectx.ctx);
      graph.cleanup();
    }
  }, 60_000);

  it.each([
    {
      workflow: "reviewed" as const,
      receipt: {
        outcome: "success",
        summary: "Export complete",
        data: { exportId: "opaque-123" },
      },
      expected: "closed",
    },
    {
      workflow: "oneshot" as const,
      receipt: { outcome: "success", summary: "Export complete" },
      expected: "closed",
    },
    {
      workflow: "reviewed" as const,
      receipt: { outcome: "blocked", summary: "Destination unavailable" },
      expected: "blocked",
    },
    {
      workflow: "reviewed" as const,
      receipt: { summary: "No outcome" },
      expected: "blocked",
    },
  ])(
    "$workflow finalization ends $expected only from a validated result",
    async ({ workflow, receipt, expected }) => {
      const { mock, coordinator } = makeHarness({
        finalization: {
          instructions:
            "Export the verified result to the configured destination",
          timeoutMs: 1000,
        },
      });
      const graph = makeScratchGraph({ prefix: "finalize" });
      const id = graph.createIssue("finalize verified work");
      approve(graph, id, {
        workflowClass: workflow,
        riskTier: workflow === "oneshot" ? "low" : "medium",
      });
      const fake = installFakeExecutor(mock.events, {
        roles: ["implementer", "reviewer", "finalizer"],
        roleScripts: {
          implementer: { provenance: IMPL_PROV },
          reviewer: {
            provenance: { ...REV_PROV, provider: IMPL_PROV.provider },
            verdict: CLEAN_VERDICT,
          },
          finalizer: { finalization: receipt },
        },
      });
      const ectx = makeEventContext(graph.dir);
      try {
        await settle(mock, ectx.ctx);
        await mock.flushEvents();
        expect(graph.showIssue(id).status).toBe(expected);
        expect(fake.requests.map((r) => r.role)).toEqual(
          workflow === "oneshot"
            ? ["implementer", "finalizer"]
            : ["implementer", "reviewer", "finalizer"],
        );
        expect(fake.requests.at(-1)?.instructions).toContain(
          "Export the verified result",
        );
        expect(fake.requests.at(-1)?.outputSchema).toHaveProperty(
          "properties.outcome",
        );
        if (expected === "closed")
          expect(metadataOf(graph, id).workgraph_finalization_status).toBe(
            "success",
          );
        expect(heldLeases(graph.dir)).toHaveLength(0);
      } finally {
        fake.uninstall();
        await coordinator.teardown(ectx.ctx);
        graph.cleanup();
      }
    },
    60_000,
  );

  it("blocks instead of silently closing when no finalizer is available", async () => {
    const { mock, coordinator } = makeHarness({
      finalization: { instructions: "Export the result" },
    });
    const graph = makeScratchGraph({ prefix: "nofinal" });
    const id = graph.createIssue("requires finalization");
    approve(graph, id);
    const fake = installFakeExecutor(mock.events, {
      roles: ["implementer", "reviewer"],
      roleScripts: {
        implementer: { provenance: IMPL_PROV },
        reviewer: { provenance: REV_PROV, verdict: CLEAN_VERDICT },
      },
    });
    const ectx = makeEventContext(graph.dir);
    try {
      await settle(mock, ectx.ctx);
      await mock.flushEvents();
      expect(graph.showIssue(id).status).toBe("blocked");
      expect(metadataOf(graph, id).workgraph_finalization_status).toBe(
        "blocked",
      );
    } finally {
      fake.uninstall();
      await coordinator.teardown(ectx.ctx);
      graph.cleanup();
    }
  }, 60_000);
});

it.each(["ack", "ignore"] as const)(
  "finalizer timeout cancels first (%s)",
  async (cancel) => {
    const { mock, coordinator } = makeHarness({
      finalization: { instructions: "Export verified work", timeoutMs: 10 },
    });
    const graph = makeScratchGraph({ prefix: "finalcancel" });
    const id = graph.createIssue("bounded finalization");
    approve(graph, id, { workflowClass: "oneshot", riskTier: "low" });
    const fake = installFakeExecutor(mock.events, {
      roles: ["implementer", "finalizer"],
      supportsCancellation: true,
      cancel,
      roleScripts: {
        implementer: { provenance: IMPL_PROV },
        finalizer: { behavior: "accept-stall" },
      },
    });
    const ectx = makeEventContext(graph.dir);
    try {
      await settle(mock, ectx.ctx);
      await mock.flushEvents();
      expect(fake.cancels).toHaveLength(1);
      expect(fake.cancels[0]?.executionId).toBeDefined();
      const issue = graph.showIssue(id);
      expect(issue.status).toBe(cancel === "ack" ? "blocked" : "in_progress");
      if (cancel === "ignore") {
        expect(issue.metadata?.lease_holder).toBeTruthy();
        await reclaimAndLeaveReady(graph.dir, issue, {
          ttlMs: 300_000,
          now: () => Date.now() + 600_000,
        });
        const recovered = graph.showIssue(id);
        expect(recovered.status).toBe("blocked");
        expect(recovered.metadata?.workgraph_phase).toBe("escalated");
      }
      expect(heldLeases(graph.dir)).toHaveLength(0);
    } finally {
      fake.uninstall();
      await coordinator.teardown(ectx.ctx);
      graph.cleanup();
    }
  },
  60_000,
);
