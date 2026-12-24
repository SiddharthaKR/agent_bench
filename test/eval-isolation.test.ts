import { execFile } from "node:child_process";
import { cp, mkdtemp, stat, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { childTracker, removeTestDir } from "./child-cleanup.ts";
import type { Workflow } from "../src/shared/api.ts";
import { createWorkflowRun } from "../src/workflow.ts";

const execFileAsync = promisify(execFile);
// Children of the isolation copy test, stopped before its folder is removed (see child-cleanup.ts).
const children = childTracker();
const tempDirs: string[] = [];

afterEach(async () => {
	await children.stop();
	for (const dir of tempDirs.splice(0)) {
		await removeTestDir(dir);
	}
});

describe("core without examples/eval", () => {
	it("fails a special step cleanly with 'This step type needs the eval example.' when no plugin is registered", async () => {
		const workflow: Workflow = {
			id: "special-only",
			name: "Special only",
			task: "Check special step",
			vars: {},
			steps: [{ id: "j1", name: "Judge", type: "judge" }],
		};
		const run = createWorkflowRun("r1", workflow, "task", {
			workspace: process.cwd(),
			exec: async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false }),
			runAgent: async () => ({ ok: true, text: "done" }),
		});
		const done = new Promise<void>((resolve) => {
			run.subscribe((event) => {
				if (event.type === "state" && (event.state.status === "failed" || event.state.status === "done")) resolve();
			});
		});
		run.start();
		await done;
		expect(run.state.status).toBe("failed");
		expect(run.state.steps[0]?.status).toBe("failed");
		expect(run.state.steps[0]?.text).toContain("This step type needs the eval example");
	});

	if (!process.env.EVAL_ISOLATION_CHILD) {
		it("passes root tsc, web tsc, web:build, and core vitest in a temporary copy with examples/eval deleted", async () => {
			const copyDir = await mkdtemp(path.join(os.tmpdir(), "core-no-eval-"));
			tempDirs.push(copyDir);
			const root = process.cwd();
			const copyTargets = ["package.json", "tsconfig.json", "vitest.config.ts", "config.json", "src", "web", "agents", "workflows", "library", "test", "examples", "scripts", "desktop", "evals"];
			const evalEx = path.join(root, "examples", "eval");
			for (const entry of copyTargets) {
				await cp(path.join(root, entry), path.join(copyDir, entry), {
					recursive: true,
					filter: (src) => {
						if (src === evalEx || src.startsWith(evalEx + path.sep)) return false;
						if (src.includes(`${path.sep}node_modules`) || src.endsWith(`${path.sep}dist`)) return false;
						return true;
					},
				});
			}
			const linkType = process.platform === "win32" ? "junction" : "dir";
			await symlink(path.join(root, "node_modules"), path.join(copyDir, "node_modules"), linkType);
			try {
				await stat(path.join(root, "web", "node_modules"));
				await symlink(path.join(root, "web", "node_modules"), path.join(copyDir, "web", "node_modules"), linkType);
			} catch {
				// web uses root node_modules if web/node_modules does not exist
			}

			await expect(stat(path.join(copyDir, "examples", "eval"))).rejects.toThrow();

			const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
			const env = { ...process.env, EVAL_ISOLATION_CHILD: "1", STARTERS_ISOLATION_CHILD: "1" };
			const started = Date.now();

			// Root checking and the web pipeline are independent. Join both before
			// cleanup, including on failure, so neither compiler holds the copy open.
			const checks = await Promise.allSettled([
				children.run(process.execPath, [path.join(copyDir, "node_modules/typescript/bin/tsc"), "--noEmit"], { cwd: copyDir, env }).then(() => console.log("isolation root check ms", Date.now() - started)),
				// web:build already runs the web tsc before Vite; do not run it twice.
				children.run(npmCmd, ["run", "web:build"], { cwd: copyDir, env, shell: process.platform === "win32" }).then(() => console.log("isolation web build ms", Date.now() - started)),
			]);
			for (const check of checks) if (check.status === "rejected") throw check.reason;
			await children.run(
				process.execPath,
				[path.join(copyDir, "node_modules/vitest/vitest.mjs"), "run", "--testTimeout=60000", "--hookTimeout=60000", "test/eval-isolation.test.ts", "test/workflow.test.ts", "test/server.test.ts"],
				{ cwd: copyDir, env },
			);
			console.log("isolation nested tests ms", Date.now() - started);
		}, 120_000);
	}
});
