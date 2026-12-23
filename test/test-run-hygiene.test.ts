import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startRunTemp } from "../scripts/test-temp.mjs";

// 2026-12-23: a full run collected 10,874 files (427 real; the rest were repository copies under runs/, .r3-* and
// .claude/), started up to nine Vivado processes in the same second and left thousands of folders in the temp folder.
async function config(slow: string) {
	vi.stubEnv("RUN_SLOW_TESTS", slow);
	vi.resetModules();
	const { default: loaded } = await import("../vitest.config.ts");
	return (loaded as { test: { include: string[]; maxWorkers: number; fileParallelism: boolean; env: Record<string, string> } }).test;
}

afterEach(() => { vi.unstubAllEnvs(); });

describe("test collection", () => {
	it("collects this checkout's own tests and never a repository copy", async () => {
		const { include } = await config("");
		const collected = (file: string) => include.some((glob) => path.matchesGlob(file, glob));
		for (const file of ["runs/zcu208-tasks/h0/rev-1/test/a.test.ts", ".r3-k/test/a.test.ts", ".claude/worktrees/x/web/src/a.test.ts", ".build/test/a.test.ts"]) expect(collected(file), file).toBe(false);
		const git = spawnSync("git", ["ls-files"], { encoding: "utf8", windowsHide: true, maxBuffer: 1 << 26 });
		if (git.status !== 0) return; // an exported copy without git history
		const tracked = git.stdout.split(/\r?\n/).filter((file) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(file) && !file.startsWith("shareable-harness-v1/"));
		expect(tracked.filter((file) => !collected(file))).toEqual([]);
	});
});

describe("hardware tools in a test run", () => {
	it("hides the installed Vivado from generated scripts and caps the workers by default", async () => {
		const normal = await config("");
		expect(normal.env.VIVADO_BIN).toBe("");
		expect(normal.maxWorkers).toBeLessThanOrEqual(6);
	});

	it("runs one test file at a time when RUN_SLOW_TESTS=1 allows real builds", async () => {
		const slow = await config("1");
		expect(slow.env).not.toHaveProperty("VIVADO_BIN");
		expect(slow.fileParallelism).toBe(false);
	});
});

describe("temporary folders of a test run", () => {
	const saved = { TEMP: process.env.TEMP, TMP: process.env.TMP, TMPDIR: process.env.TMPDIR };
	const restore = () => { for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value; };
	it("puts them in one folder, removes it afterwards and clears only a dead run's leftovers", async () => {
		const base = await mkdtemp(path.join(os.tmpdir(), "hygiene-"));
		try {
			const dead = path.join(base, "ab-vitest-999999999");
			const live = path.join(base, `ab-vitest-${process.ppid}`);
			const other = path.join(base, "someone-else");
			for (const dir of [dead, live, other]) await mkdir(dir);
			const stop = startRunTemp(base);
			const inside = await mkdtemp(path.join(os.tmpdir(), "d2-"));
			await writeFile(path.join(inside, "a.sv"), "module a; endmodule\n");
			expect(path.dirname(path.dirname(inside))).toBe(base);
			expect([dead, live, other].map((dir) => existsSync(dir))).toEqual([false, true, true]);
			stop();
			expect(existsSync(path.dirname(inside))).toBe(false);
			expect(os.tmpdir()).toBe(saved.TEMP ?? saved.TMP ?? saved.TMPDIR ?? os.tmpdir());
		} finally {
			restore();
			await rm(base, { recursive: true, force: true });
		}
	});
});
