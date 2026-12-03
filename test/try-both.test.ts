import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	copyProjectSources,
	createTryBothRun,
	discardTryBoth,
	keepTryBoth,
} from "../src/try-both.ts";
import type { Session } from "../src/shared/engine.ts";
import type { SessionEvent } from "../src/shared/api.ts";
import { listCheckpoints, restoreFilesToTurn } from "../src/checkpoints.ts";
import { execFileSync } from "node:child_process";

const tempDirs: string[] = [];

function makeTempDir(prefix = "ab-try-"): string {
	const dir = mkdtempSync(path.join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function makeFakeSession(id: string, folder: string, onSend: (folder: string, text: string) => Promise<void>): Session {
	const events: SessionEvent[] = [{ type: "status", state: "idle" }];
	const listeners = new Set<(e: SessionEvent) => void>();
	const emit = (e: SessionEvent) => {
		events.push(e);
		for (const l of listeners) l(e);
	};
	return {
		id,
		events,
		subscribe(fn) {
			listeners.add(fn);
			return () => listeners.delete(fn);
		},
		send(text) {
			emit({ type: "user", id: "u1", text });
			emit({ type: "status", state: "working" });
			void onSend(folder, text).then(() => {
				emit({ type: "agent", id: "a1", text: "Done." });
				emit({ type: "status", state: "idle" });
			});
		},
		stop() {},
		resolve() { return true; },
		setAskFirst() {},
	};
}

describe("try on both", () => {
	it("refuses the same server twice with the exact guard message", async () => {
		const project = makeTempDir("ab-proj-");
		const runsDir = makeTempDir("ab-runs-");
		await expect(createTryBothRun({
			agent: "fpga",
			folder: project,
			serverA: "s1",
			serverB: "s1",
			text: "fix it",
			runsDir,
			createSession: async () => { throw new Error("should not create"); },
		})).rejects.toThrow("Pick two different servers; one server runs one agent at a time");
	});

	it("skips excluded folders and enforces the 200 MB cap", async () => {
		const project = makeTempDir("ab-proj-");
		writeFileSync(path.join(project, "top.v"), "module top; endmodule\n", "utf8");
		mkdirSync(path.join(project, "node_modules", "pkg"), { recursive: true });
		writeFileSync(path.join(project, "node_modules", "pkg", "x.js"), "x", "utf8");
		mkdirSync(path.join(project, "proj.runs", "impl_1"), { recursive: true });
		writeFileSync(path.join(project, "proj.runs", "impl_1", "big.log"), "log", "utf8");
		mkdirSync(path.join(project, ".Xil"), { recursive: true });
		writeFileSync(path.join(project, ".Xil", "tmp"), "xil", "utf8");
		writeFileSync(path.join(project, "huge.bin"), Buffer.alloc(6 * 1024 * 1024, 1));

		const dest = makeTempDir("ab-dest-");
		await copyProjectSources(project, dest);
		expect(existsSync(path.join(dest, "top.v"))).toBe(true);
		expect(existsSync(path.join(dest, "node_modules"))).toBe(false);
		expect(existsSync(path.join(dest, "proj.runs"))).toBe(false);
		expect(existsSync(path.join(dest, ".Xil"))).toBe(false);
		expect(existsSync(path.join(dest, "huge.bin"))).toBe(false);

		const destCap = makeTempDir("ab-cap-");
		await expect(copyProjectSources(project, destCap, 10)).rejects.toThrow(/200 MB/i);
	});

	it("runs both sessions overlapping in time, keeps A with a checkpoint, and discards both", async () => {
		const project = makeTempDir("ab-proj-");
		const runsDir = makeTempDir("ab-runs-");
		writeFileSync(path.join(project, "top.v"), "module top; endmodule\n", "utf8");
		writeFileSync(path.join(project, "keep.v"), "module keep; endmodule\n", "utf8");

		let active = 0;
		let maxActive = 0;
		const run = await createTryBothRun({
			agent: "fpga",
			folder: project,
			serverA: "s1",
			serverB: "s2",
			text: "edit top.v",
			runsDir,
			createSession: async (req) => {
				return makeFakeSession(`sess-${req.server}`, req.folder, async (folder) => {
					active++;
					maxActive = Math.max(maxActive, active);
					await new Promise((r) => setTimeout(r, 80));
					if (req.server === "s1") {
						writeFileSync(path.join(folder, "top.v"), "module top; wire a; endmodule\n", "utf8");
						writeFileSync(path.join(folder, "added_a.v"), "module added_a; endmodule\n", "utf8");
					} else {
						writeFileSync(path.join(folder, "top.v"), "module top; wire b; endmodule\n", "utf8");
					}
					active--;
				});
			},
		});

		await run.done;
		expect(maxActive).toBe(2);
		expect(existsSync(run.copyA)).toBe(true);
		expect(existsSync(run.copyB)).toBe(true);

		const kept = await keepTryBoth(run, "a");
		expect(kept.copied).toEqual(expect.arrayContaining(["top.v", "added_a.v"]));
		expect(readFileSync(path.join(project, "top.v"), "utf8")).toContain("wire a;");
		expect(existsSync(path.join(project, "added_a.v"))).toBe(true);
		expect(existsSync(run.copyA)).toBe(false);
		expect(existsSync(run.copyB)).toBe(false);

		const cps = await listCheckpoints(kept.checkpointDir);
		expect(cps.length).toBe(1);
		await restoreFilesToTurn(kept.checkpointDir, project, 1);
		expect(readFileSync(path.join(project, "top.v"), "utf8")).toBe("module top; endmodule\n");
		expect(existsSync(path.join(project, "added_a.v"))).toBe(false);

		// Also test discard removes both copies
		const run2 = await createTryBothRun({
			agent: "fpga",
			folder: project,
			serverA: "s1",
			serverB: "s2",
			text: "noop",
			runsDir,
			createSession: async (req) => makeFakeSession(`sess2-${req.server}`, req.folder, async () => {}),
		});
		await run2.done;
		expect(existsSync(run2.copyA)).toBe(true);
		expect(existsSync(run2.copyB)).toBe(true);
		await discardTryBoth(run2);
		expect(existsSync(run2.copyA)).toBe(false);
		expect(existsSync(run2.copyB)).toBe(false);
	});

	it("in a repo with uncommitted edits, works on a copy of the current files so Keep never loses them", async () => {
		const project = makeTempDir("ab-dirty-");
		const runsDir = makeTempDir("ab-runs-");
		const git = (...args: string[]) => execFileSync("git", args, { cwd: project, stdio: "ignore" });
		try { git("init", "-q"); } catch { return; /* git missing */ }
		git("config", "user.email", "t@t"); git("config", "user.name", "t");
		writeFileSync(path.join(project, "top.v"), "module top; endmodule\n", "utf8");
		git("add", "-A"); git("commit", "-q", "-m", "init");
		writeFileSync(path.join(project, "top.v"), "module top; wire mine; endmodule\n", "utf8");

		const seen: string[] = [];
		const run = await createTryBothRun({
			agent: "fpga", folder: project, serverA: "s1", serverB: "s2", text: "x", runsDir,
			createSession: async (req) => makeFakeSession(`sess-${req.server}`, req.folder, async (folder) => {
				seen.push(readFileSync(path.join(folder, "top.v"), "utf8"));
			}),
		});
		await run.done;
		expect(run.isGit).toBe(false);
		expect(seen).toEqual(["module top; wire mine; endmodule\n", "module top; wire mine; endmodule\n"]);
		await discardTryBoth(run);
	});
});
