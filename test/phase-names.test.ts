/**
 * A phase that changed its name. The review phase was first stored as
 * `judging`; a store written then must keep working, without a rewrite.
 *
 * Run via `npx vitest run test/phase-names.test.ts`.
 */
import { describe, expect, it } from "vitest";
import {
  currentPhaseName,
  escalate,
  isActivePhase,
  phaseOf,
  transition,
} from "../src/lifecycle.ts";
import { WORKGRAPH_PHASE_KEY } from "../src/types.ts";
import { makeScratchGraph } from "./helpers/scratch.ts";

describe("a phase stored under its former name", () => {
  it("reads as the current name, and nothing else is taken for a phase", () => {
    expect(currentPhaseName("judging")).toBe("reviewing");
    for (const name of ["ready", "reviewing", "verifying", "accepted"]) {
      expect(currentPhaseName(name)).toBe(name);
    }
    for (const raw of ["judged", "Judging", "constructor", "", 1, null]) {
      expect(currentPhaseName(raw)).toBeUndefined();
    }
  });

  it("is an active phase to everything that reads the issue", () => {
    const graph = makeScratchGraph({ prefix: "oldname" });
    try {
      const id = graph.createIssue("written before the rename");
      graph.op(["update", id, "--set-metadata", "workgraph_lifecycle_version=1"]);
      graph.op(["update", id, "--set-metadata", "workgraph_phase=judging"]);
      const shown = graph.showIssue(id);
      expect(shown.metadata?.[WORKGRAPH_PHASE_KEY]).toBe("judging");
      expect(phaseOf(shown)).toBe("reviewing");
      expect(isActivePhase(phaseOf(shown))).toBe(true);
    } finally {
      graph.cleanup();
    }
  });

  it("moves on by the current name, and the store then holds only current names", async () => {
    const graph = makeScratchGraph({ prefix: "oldmove" });
    try {
      const id = graph.createIssue("under review when the name changed");
      graph.op(["update", id, "--set-metadata", "workgraph_lifecycle_version=1"]);
      graph.op(["update", id, "--set-metadata", "workgraph_phase=judging"]);

      // The former name is no longer a name a caller can expect.
      await transition(graph.dir, id, "reviewing", "revising");
      expect(graph.showIssue(id).metadata?.[WORKGRAPH_PHASE_KEY]).toBe("revising");

      // The way back writes the current name.
      await transition(graph.dir, id, "revising", "reviewing");
      expect(graph.showIssue(id).metadata?.[WORKGRAPH_PHASE_KEY]).toBe("reviewing");
    } finally {
      graph.cleanup();
    }
  });

  it("escalates from the former name like from the current one", async () => {
    const graph = makeScratchGraph({ prefix: "oldesc" });
    try {
      const id = graph.createIssue("stuck under the old name");
      graph.op(["update", id, "--set-metadata", "workgraph_lifecycle_version=1"]);
      graph.op(["update", id, "--set-metadata", "workgraph_phase=judging"]);
      await escalate(graph.dir, id, "reviewing");
      expect(phaseOf(graph.showIssue(id))).toBe("escalated");
    } finally {
      graph.cleanup();
    }
  });
});
