import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { centralKey, resolveRepoRoot } from "../store.ts";

/** Retrying a claim cannot fix a broken workspace invariant. */
export class WorkspaceConflict extends Error {}

export interface WorkflowWorkspace {
  repoPath: string;
  path: string;
  branch: string;
  baseRevision: string;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    timeout: 20_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

/** Git's common directory for the checkout at `cwd`, as a canonical path. */
function commonDir(cwd: string): string {
  const raw = git(cwd, "rev-parse", "--git-common-dir");
  const path = isAbsolute(raw) ? raw : resolve(cwd, raw);
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/**
 * The folder that holds the checkouts of all runs: `pi-workgraph/runs` in
 * the state directory of the user (`XDG_STATE_HOME`, else `~/.local/state`).
 *
 * A checkout cannot be in Git's common directory. Jest and Vite ignore each
 * file that has `.git` in its path, so the tests of the project do not run
 * there. A checkout cannot be in the source checkout or in Pi's agent
 * directory either: tools read `node_modules` and configuration files from
 * the parent folders.
 */
export function runsRoot(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string {
  const state = env.XDG_STATE_HOME?.trim();
  // The XDG specification ignores a path that is not absolute.
  const base =
    state && isAbsolute(state) ? state : join(home, ".local", "state");
  return join(base, "pi-workgraph", "runs");
}

/** One retained branch per workflow, shared by every downstream role.
 * The manifest lives in Git's common directory, outside the tracked tree.
 * It records where the checkout is: a folder for the repository in
 * {@link runsRoot}. A manifest from an earlier version names a checkout in
 * Git's common directory, and that run continues there.
 * An active workgraphd host can retire a clean checkout after a confirmed
 * merge. Only an implementer may reattach its exact retained branch.
 */
export function workflowWorkspace(
  repoPath: string,
  workflowRunId: string,
  issueId: string,
  create: boolean,
  startCommit?: string,
): WorkflowWorkspace {
  const root = git(repoPath, "rev-parse", "--show-toplevel");
  const common = commonDir(root);
  const key = createHash("sha256")
    .update(workflowRunId)
    .digest("hex")
    .slice(0, 20);
  const dir = join(common, "workgraph", "runs", key);
  const file = join(dir, "workspace.json");
  const receipt = join(dir, "worktree-removed.json");
  const label = issueId.replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 60) || "issue";
  const branch = `workgraph/${label}-${key.slice(0, 8)}`;
  const managedPath = () =>
    join(runsRoot(), centralKey(resolveRepoRoot(root)), key, "checkout");
  let workspace: WorkflowWorkspace;
  if (existsSync(file)) {
    workspace = JSON.parse(readFileSync(file, "utf8")) as WorkflowWorkspace;
    if (
      workspace.repoPath !== root ||
      typeof workspace.path !== "string" ||
      !isAbsolute(workspace.path) ||
      !workspace.branch ||
      !workspace.baseRevision
    ) {
      throw new WorkspaceConflict(
        "workflow workspace manifest does not match this repository",
      );
    }
  } else {
    if (existsSync(receipt))
      throw new WorkspaceConflict("retained workflow is missing its workspace manifest");
    if (!create)
      throw new WorkspaceConflict(
        "workflow has no implementation worktree to review or publish",
      );
    // Only an exact commit object is a valid starting point. Never take
    // a ref name, an option or a revision expression from issue metadata.
    if (startCommit) {
      let found = false;
      if (/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(startCommit)) {
        try {
          found = git(root, "--no-replace-objects", "cat-file", "-t", startCommit) === "commit";
        } catch { /* unavailable object */ }
      }
      if (!found) throw new WorkspaceConflict("the pinned workspace commit is unavailable");
    }
    workspace = {
      repoPath: root,
      // The same key as the central store: all worktrees of one repository
      // share one folder.
      path: managedPath(),
      branch,
      // Start from committed history; the source index and working files stay
      // in their original checkout and are never copied into this worktree.
      baseRevision: startCommit || git(root, "rev-parse", "HEAD"),
    };
    mkdirSync(dir, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(workspace, null, 2)}\n`);
    renameSync(tmp, file);
  }
  const checkout = workspace.path;
  let restoring: string | undefined;
  if (!existsSync(checkout)) {
    if (!create)
      throw new WorkspaceConflict(
        "workflow worktree is missing; refusing to review or publish the source checkout",
      );
    if (existsSync(receipt)) {
      // Never infer cleanup from a missing directory. The receipt pins the
      // local ref independently of the PR's (possibly different) branch.
      if (!lstatSync(receipt).isFile() || !lstatSync(file).isFile())
        throw new WorkspaceConflict("invalid workflow cleanup receipt");
      const saved = JSON.parse(readFileSync(receipt, "utf8"));
      if (
        saved?.version !== 1 ||
        saved.path !== checkout ||
        saved.branch !== branch ||
        workspace.branch !== branch ||
        saved.baseRevision !== workspace.baseRevision ||
        (checkout !== managedPath() && checkout !== join(dir, "checkout")) ||
        realpathSync(dirname(checkout)) !== dirname(checkout) ||
        lstatSync(checkout, { throwIfNoEntry: false }) ||
        typeof saved.head !== "string" ||
        !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(saved.head) ||
        git(root, "rev-parse", "--verify", `refs/heads/${branch}`) !==
          saved.head
      )
        throw new WorkspaceConflict(
          "retained workflow branch or cleanup receipt changed",
        );
      git(
        root,
        "-c",
        "core.hooksPath=/dev/null",
        "worktree",
        "add",
        "--",
        checkout,
        branch,
      );
      restoring = saved.head;
    } else {
      mkdirSync(dirname(checkout), { recursive: true });
      git(
        root,
        "worktree",
        "add",
        "-b",
        workspace.branch,
        checkout,
        workspace.baseRevision,
      );
    }
  }
  // The manifest names the checkout, so make sure that the checkout is a
  // worktree of this repository before a role works in it.
  if (commonDir(checkout) !== common) {
    throw new WorkspaceConflict(
      "workflow worktree belongs to a different repository; refusing to continue",
    );
  }
  if (
    git(checkout, "rev-parse", "--symbolic-full-name", "HEAD") !==
    `refs/heads/${workspace.branch}`
  ) {
    throw new WorkspaceConflict(
      `workflow worktree changed branches. Preserve your edits and restore ${workspace.branch} before resuming.`,
    );
  }
  if (restoring) {
    if (git(checkout, "rev-parse", "HEAD") !== restoring)
      throw new WorkspaceConflict(
        "retained workflow branch changed during restore",
      );
    unlinkSync(receipt);
  }
  return workspace;
}
