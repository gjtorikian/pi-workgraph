import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, sep } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { runsRoot, workflowWorkspace } from "../src/adapters/workspace.ts";

/** A repository with one commit: its top level, and a `git` that runs there. */
function seededRepo(
  dir = mkdtempSync(join(tmpdir(), "workgraph-workspace-")),
): {
  root: string;
  git: (...args: string[]) => string;
} {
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
  return { root: git("rev-parse", "--show-toplevel"), git };
}

/** The key of a run in a folder name, as the workspace makes it. */
function runKey(workflowRunId: string): string {
  return createHash("sha256").update(workflowRunId).digest("hex").slice(0, 20);
}

describe("retained workflow workspace", () => {
  it("shares uncommitted changes across roles and never changes the source checkout", () => {
    const dir = mkdtempSync(join(tmpdir(), "workgraph-workspace-"));
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
    try {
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
      const sourceBranch = git("branch", "--show-current");
      const workspace = workflowWorkspace(dir, "run/one", "ISSUE-1", true);
      writeFileSync(
        join(workspace.path, "implementation.txt"),
        "accepted plan implementation",
      );
      expect(workflowWorkspace(dir, "run/one", "ISSUE-1", false)).toEqual(
        workspace,
      );
      expect(
        readFileSync(
          join(
            workflowWorkspace(dir, "run/one", "ISSUE-1", true).path,
            "implementation.txt",
          ),
          "utf8",
        ),
      ).toContain("accepted plan");
      expect(git("status", "--porcelain")).toBe("");
      expect(git("branch", "--show-current")).toBe(sourceBranch);
      expect(() =>
        workflowWorkspace(dir, "run/missing", "ISSUE-1", false),
      ).toThrow("no implementation worktree");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("starts from HEAD while preserving staged, unstaged, and untracked source changes", () => {
    const dir = mkdtempSync(join(tmpdir(), "workgraph-workspace-"));
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
    try {
      git("init", "-q");
      writeFileSync(join(dir, "tracked.txt"), "committed content\n");
      git("add", "tracked.txt");
      git(
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-qm",
        "test: seed repository",
      );
      const sourceBranch = git("branch", "--show-current");
      const sourceHead = git("rev-parse", "HEAD");
      writeFileSync(join(dir, "tracked.txt"), "staged content\n");
      git("add", "tracked.txt");
      writeFileSync(join(dir, "tracked.txt"), "unstaged content\n");
      writeFileSync(join(dir, "untracked.txt"), "untracked content\n");
      const sourceStatus = git("status", "--porcelain");
      const stagedDiff = git("diff", "--cached");
      const unstagedDiff = git("diff");

      const workspace = workflowWorkspace(dir, "run/dirty", "ISSUE-2", true);
      expect(workspace.baseRevision).toBe(sourceHead);
      expect(
        execFileSync("git", ["status", "--porcelain"], {
          cwd: workspace.path,
          encoding: "utf8",
        }).trim(),
      ).toBe("");
      expect(readFileSync(join(workspace.path, "tracked.txt"), "utf8")).toBe(
        "committed content\n",
      );
      expect(existsSync(join(workspace.path, "untracked.txt"))).toBe(false);

      writeFileSync(join(workspace.path, "tracked.txt"), "implementation\n");
      expect(workflowWorkspace(dir, "run/dirty", "ISSUE-2", false)).toEqual(
        workspace,
      );
      expect(git("branch", "--show-current")).toBe(sourceBranch);
      expect(git("rev-parse", "HEAD")).toBe(sourceHead);
      expect(git("status", "--porcelain")).toBe(sourceStatus);
      expect(git("diff", "--cached")).toBe(stagedDiff);
      expect(git("diff")).toBe(unstagedDiff);
      expect(readFileSync(join(dir, "tracked.txt"), "utf8")).toBe(
        "unstaged content\n",
      );
      expect(readFileSync(join(dir, "untracked.txt"), "utf8")).toBe(
        "untracked content\n",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reattaches a cleaned branch only for an implementer and only at the recorded commit", () => {
    const { root, git } = seededRepo();
    const state = realpathSync(mkdtempSync(join(tmpdir(), "state-")));
    vi.stubEnv("XDG_STATE_HOME", state);
    try {
      const run = "run/reopen";
      const open = (create = true) =>
        workflowWorkspace(root, run, "ISSUE-8", create);
      const w = open();
      const receipt = join(
        root,
        ".git",
        "workgraph",
        "runs",
        runKey(run),
        "worktree-removed.json",
      );
      writeFileSync(join(w.path, "change.txt"), "merged");
      git("-C", w.path, "add", "change.txt");
      git(
        "-C",
        w.path,
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-qm",
        "test: merged change",
      );
      const head = git("rev-parse", w.branch);
      git("worktree", "remove", w.path);
      expect(() => open()).toThrow();
      writeFileSync(
        receipt,
        JSON.stringify({ version: 1, ...w, head: w.baseRevision }),
      );
      expect(() => open()).toThrow("changed");
      expect(existsSync(w.path)).toBe(false);
      writeFileSync(receipt, JSON.stringify({ version: 1, ...w, head }));
      expect(() => open(false)).toThrow("missing");
      expect(open()).toEqual(w);
      expect(readFileSync(join(w.path, "change.txt"), "utf8")).toBe("merged");
      expect(git("rev-parse", "HEAD")).toBe(w.baseRevision);
      expect(existsSync(receipt)).toBe(false);
    } finally {
      vi.unstubAllEnvs();
      rmSync(state, { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
    }
  });

  // Earlier versions put the checkout in Git's common directory, next to the
  // manifest. A run that started there must continue there.
  it("continues a run whose checkout is in Git's common directory", () => {
    const { root, git } = seededRepo();
    try {
      const key = runKey("run/old");
      const folder = join(root, ".git", "workgraph", "runs", key);
      const checkout = join(folder, "checkout");
      const old = {
        repoPath: root,
        path: checkout,
        branch: `workgraph/ISSUE-3-${key.slice(0, 8)}`,
        baseRevision: git("rev-parse", "HEAD"),
      };
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "workspace.json"), JSON.stringify(old));
      git(
        "worktree",
        "add",
        "-q",
        "-b",
        old.branch,
        checkout,
        old.baseRevision,
      );
      writeFileSync(join(checkout, "implementation.txt"), "work in progress");

      expect(workflowWorkspace(root, "run/old", "ISSUE-3", false)).toEqual(old);
      expect(workflowWorkspace(root, "run/old", "ISSUE-3", true)).toEqual(old);
      expect(readFileSync(join(checkout, "implementation.txt"), "utf8")).toBe(
        "work in progress",
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  // Jest and Vite ignore each file that has `.git` in its path. A check that
  // ran `npm test` in a checkout below `.git/` found no tests.
  it("puts a new checkout outside the repository, with no `.git` in its path", () => {
    const { root, git } = seededRepo();
    try {
      const workspace = workflowWorkspace(root, "run/new", "ISSUE-4", true);
      expect(workspace.path.split(sep)).not.toContain(".git");
      expect(workspace.path.startsWith(runsRoot() + sep)).toBe(true);
      expect(relative(root, workspace.path).startsWith("..")).toBe(true);
      expect(basename(workspace.path)).toBe("checkout");

      // The manifest stays in the repository and names the checkout.
      const manifest = join(
        root,
        ".git",
        "workgraph",
        "runs",
        runKey("run/new"),
        "workspace.json",
      );
      expect(JSON.parse(readFileSync(manifest, "utf8"))).toEqual(workspace);
      expect(existsSync(join(dirname(manifest), "checkout"))).toBe(false);

      // Git has the checkout as a worktree of this repository.
      expect(git("worktree", "list", "--porcelain")).toContain(
        `worktree ${realpathSync(workspace.path)}\n`,
      );
      expect(workflowWorkspace(root, "run/new", "ISSUE-4", false)).toEqual(
        workspace,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("gives each repository its own folder, also when two have the same name", () => {
    const parents = [0, 1].map(() =>
      mkdtempSync(join(tmpdir(), "workgraph-workspace-")),
    );
    try {
      const [one, two] = parents.map((parent) => {
        const dir = join(parent, "app");
        mkdirSync(dir);
        const { root } = seededRepo(dir);
        return workflowWorkspace(root, "run/same", "ISSUE-5", true);
      });
      expect(one!.path).not.toBe(two!.path);
      for (const workspace of [one!, two!]) {
        // <runs root>/<repository>/<run>/checkout
        const repository = dirname(dirname(workspace.path));
        expect(dirname(repository)).toBe(runsRoot());
        expect(basename(repository)).toMatch(/^app-[0-9a-f]{12}$/);
      }
    } finally {
      for (const parent of parents)
        rmSync(parent, { recursive: true, force: true });
    }
  });

  it("refuses a manifest whose checkout belongs to a different repository", () => {
    const ours = seededRepo();
    const theirs = seededRepo();
    try {
      const other = workflowWorkspace(theirs.root, "run/x", "ISSUE-6", true);
      const folder = join(
        ours.root,
        ".git",
        "workgraph",
        "runs",
        runKey("run/x"),
      );
      mkdirSync(folder, { recursive: true });
      writeFileSync(
        join(folder, "workspace.json"),
        JSON.stringify({ ...other, repoPath: ours.root }),
      );
      expect(() =>
        workflowWorkspace(ours.root, "run/x", "ISSUE-6", false),
      ).toThrow("different repository");
    } finally {
      rmSync(ours.root, { recursive: true, force: true });
      rmSync(theirs.root, { recursive: true, force: true });
    }
  });

  it("refuses a manifest whose checkout path is not absolute", () => {
    const { root, git } = seededRepo();
    try {
      const folder = join(root, ".git", "workgraph", "runs", runKey("run/y"));
      mkdirSync(folder, { recursive: true });
      writeFileSync(
        join(folder, "workspace.json"),
        JSON.stringify({
          repoPath: root,
          path: "checkout",
          branch: "workgraph/ISSUE-7",
          baseRevision: git("rev-parse", "HEAD"),
        }),
      );
      expect(() => workflowWorkspace(root, "run/y", "ISSUE-7", true)).toThrow(
        "does not match this repository",
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("the folder for run checkouts", () => {
  const home = join(sep, "home", "dev");
  const fallback = join(home, ".local", "state", "pi-workgraph", "runs");

  it("is in the state directory of the user", () => {
    const state = join(sep, "var", "state");
    expect(runsRoot({ XDG_STATE_HOME: state }, home)).toBe(
      join(state, "pi-workgraph", "runs"),
    );
    expect(runsRoot({}, home)).toBe(fallback);
    expect(runsRoot({ XDG_STATE_HOME: "  " }, home)).toBe(fallback);
  });

  it("ignores a state directory that is not an absolute path", () => {
    expect(runsRoot({ XDG_STATE_HOME: "state" }, home)).toBe(fallback);
  });
});
