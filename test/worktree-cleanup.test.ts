import type { ExecFileOptions } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { acquireLease, renewLease, resetLeasesForTest } from "../src/lease.ts";
import { withWorktree } from "../src/snapshot.ts";
import { newWorkflowRunId } from "../src/types.ts";
import { makeScratchRepo } from "./helpers/scratch.ts";

// Simulate Git timing out on the first removal without waiting 20 seconds.
// Use real Git for the add and retry, and a real store for the heartbeat.
const cleanup = vi.hoisted(() => ({
  attempts: 0,
  heartbeat: () => {},
}));

vi.mock("node:child_process", async (original) => {
  const child = await original<typeof import("node:child_process")>();
  return {
    ...child,
    execFile(cmd: string, args: string[], opts: ExecFileOptions, done: (err: Error | null) => void) {
      if (cmd === "git" && args.includes("remove") && ++cleanup.attempts === 1) {
        setImmediate(cleanup.heartbeat);
        done(Object.assign(new Error("timeout"), { killed: true }));
        return;
      }
      return child.execFile(cmd, args, opts, done);
    },
  };
});

it("keeps the lease renewable while cleaning up an interrupted worktree removal", async () => {
  const repo = makeScratchRepo({ prefix: "cleanup" });
  try {
    const actor = { holder: newWorkflowRunId(), bdActor: "test" };
    const claim = await acquireLease(repo.dir, {
      actor,
      ttlMs: 300_000,
      issueId: repo.createIssue("Review changes"),
    });
    if (claim.kind !== "acquired") throw new Error("expected a lease");
    let duringCleanup = false;
    let heartbeat: ReturnType<typeof renewLease> | undefined;
    cleanup.heartbeat = () => {
      duringCleanup = cleanup.attempts === 1;
      heartbeat = renewLease(repo.dir, claim.lease, {
        actor,
        ttlMs: 300_000,
        now: () => Date.now() + 60_000,
      });
    };
    let temp = "";
    const result = await withWorktree(repo.dir, repo.head, async (root) => {
      temp = root;
      const deps = join(root, "node_modules", "example");
      mkdirSync(deps, { recursive: true });
      writeFileSync(join(deps, "index.js"), "export {}");
      return "checked";
    });
    expect(duringCleanup).toBe(true);
    if (!heartbeat) throw new Error("cleanup blocked the heartbeat");
    const renewed = await heartbeat;
    expect(Date.parse(renewed.expiresAt)).toBeGreaterThan(Date.parse(claim.lease.expiresAt));
    expect(cleanup.attempts).toBe(2);
    expect(result).toBe("checked");
    expect(existsSync(temp)).toBe(false);
    expect(repo.git("worktree", "list").split("\n")).toHaveLength(1);
  } finally {
    resetLeasesForTest();
    repo.cleanup();
  }
});
