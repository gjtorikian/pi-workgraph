/**
 * Global test setup: point Pi's agent dir at an empty temp dir so no suite
 * reads the developer's real ~/.pi/agent/settings.json or workgraph.json —
 * a `workgraph` block there would silently change plan-approval and tier
 * behavior under test. Suites that need settings write their own files (src/settings.test.ts).
 *
 * The state directory is a temp dir too, so that no suite puts the checkout
 * of a run in the developer's real state directory. The checkouts are
 * removed when the test process exits.
 */
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "pi-workgraph-agent-"));

const stateDir = realpathSync(mkdtempSync(join(tmpdir(), "pi-workgraph-state-")));
process.env.XDG_STATE_HOME = stateDir;
process.on("exit", () => rmSync(stateDir, { recursive: true, force: true }));
