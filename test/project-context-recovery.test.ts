import { expect, it } from "vitest";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildProjectContext } from "../src/project-context.ts";
import type { ExecFn } from "../src/fpga/project-facts-vivado.ts";

it.each(["timeout", "exit", "exception", "exit-after-done", "null-after-done", "fatal-after-done"])("retries %s inspection without input changes and deduplicates successful recovery", async failure => {
	const root = await mkdtemp(path.join(os.tmpdir(), "inspection-retry-"));
	try {
		await cp(path.resolve("test/fixtures/projects/xpr-real"), root, { recursive: true });
		let calls = 0;
		const exec: ExecFn = async (_bin, _args, _cwd, timeoutMs) => {
			expect(timeoutMs).toBe(17);
			calls++;
			if (calls === 1) {
				if (failure === "exception") throw new Error("temporary launch failure");
				return { code: failure.startsWith("exit") ? 1 : failure === "fatal-after-done" ? 0 : null, timedOut: failure === "timeout", output: failure.endsWith("after-done") ? "AB_ORDER sources_1 top.v\nAB_DONE\nERROR: temporary unavailable\n" : "ERROR: temporary unavailable\n" };
			}
			return { code: 0, timedOut: false, output: "AB_ORDER sources_1 top.v\nAB_DONE\n" };
		};
		const options = { inspection: { vivado: "fixture", scratchDir: path.join(root, "runs/inspection"), timeoutMs: 17, exec } };
		const first = await buildProjectContext(root, options);
		expect(first.facts?.vivado?.ran).toBe(false);
		const recovered = await Promise.all(Array.from({ length: 6 }, () => buildProjectContext(root, options)));
		for (const profile of recovered) {
			expect(profile.facts?.hash).toBe(first.facts?.hash);
			expect(profile.facts?.vivado?.ran).toBe(true);
			expect(profile.facts?.unknowns.join("\n")).not.toContain("temporary");
		}
		expect(calls).toBe(2);
		await buildProjectContext(root, options);
		expect(calls).toBe(2);
	} finally { await rm(root, { recursive: true, force: true }); }
});

it("shares a pending inspection across concurrent requests and retains successful caching", async () => {
	const root = await mkdtemp(path.join(os.tmpdir(), "inspection-pending-"));
	let release!: () => void, entered!: () => void;
	const gate = new Promise<void>(r => { release = r; });
	const started = new Promise<void>(r => { entered = r; });
	try {
		await cp(path.resolve("test/fixtures/projects/xpr-real"), root, { recursive: true });
		let calls = 0;
		const exec: ExecFn = async () => { calls++; entered(); await gate; return { code: 0, timedOut: false, output: "AB_DONE\n" }; };
		const options = { inspection: { vivado: "fixture", scratchDir: path.join(root, "runs/inspection"), exec } };
		const pending = Promise.all(Array.from({ length: 6 }, () => buildProjectContext(root, options)));
		await started; release();
		for (const result of await pending) expect(result.facts?.vivado?.ran).toBe(true);
		expect(calls).toBe(1);
		await buildProjectContext(root, options); expect(calls).toBe(1);
	} finally { release(); await rm(root, { recursive: true, force: true }); }
});

it("an older failed inspection cannot evict a newer successful revision", async () => {
	const root = await mkdtemp(path.join(os.tmpdir(), "inspection-revision-"));
	let release!: () => void, entered!: () => void;
	const gate = new Promise<void>(r => { release = r; });
	const started = new Promise<void>(r => { entered = r; });
	try {
		await cp(path.resolve("test/fixtures/projects/xpr-real"), root, { recursive: true });
		let calls = 0;
		const exec: ExecFn = async () => {
			calls++;
			if (calls === 1) { entered(); await gate; return { code: null, timedOut: true, output: "" }; }
			return { code: 0, timedOut: false, output: "AB_DONE\n" };
		};
		const options = { inspection: { vivado: "fixture", scratchDir: path.join(root, "runs/inspection"), exec } };
		const old = buildProjectContext(root, options); await started;
		await writeFile(path.join(root, "rtl/top.v"), "module top; wire revision_changed; endmodule\n");
		const current = await buildProjectContext(root, options);
		expect(current.facts?.vivado?.ran).toBe(true);
		release(); expect((await old).facts?.vivado?.ran).toBe(false);
		const cached = await buildProjectContext(root, options);
		expect(cached.facts?.hash).toBe(current.facts?.hash);
		expect(cached.facts?.vivado?.ran).toBe(true);
		expect(calls).toBe(2);
	} finally { release(); await rm(root, { recursive: true, force: true }); }
});
