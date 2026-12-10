import { describe, it, expect } from "vitest";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { hasIverilog } from "../scripts/e2_devcheck_replay.ts";

// E2.3: the rtl-devcheck development project runs the E2.1 stronger public checks as the public reproducer, with the frozen
// private judge unchanged. The frozen reference is applied offline here only to confirm a known-good design passes.
const evalRoot = path.resolve("examples/eval");
const fixture = path.join(evalRoot, "fixtures/rtl-devcheck");
const frozenTasks = path.join(evalRoot, "tasks/rtl-debug");
const tasks = path.join(evalRoot, "tasks/rtl-devcheck");
const ids = ["d2-reset-load", "d2-vr-capture", "d2-fsm-lock", "d2-reset-pipe", "d2-edge-rise"];
const mod = (id: string) => id.replaceAll("-", "_");

type Edits = [string, string, string?][];
function applyReference(id: string, design: string): string {
	const edits = JSON.parse(readFileSync(path.join(frozenTasks, id, "check/reference/edits.json"), "utf8")) as Edits;
	design = design.replaceAll("\r\n", "\n");
	for (const [before, after, all] of edits) {
		expect(design).toContain(before);
		design = all === "all" ? design.replaceAll(before, () => after) : design.replace(before, () => after);
	}
	return design;
}

/** Copy the task's support files into a temp workspace (as the runner does), optionally replacing the RTL, then run the declared public check. */
function runPublic(id: string, rtl?: string) {
	const manifest = JSON.parse(readFileSync(path.join(tasks, id, "task.json"), "utf8"));
	const ws = mkdtempSync(path.join(os.tmpdir(), "devcheck-proj-"));
	try {
		for (const f of [...manifest.files, ...manifest.supportFiles]) { cpSync(path.join(fixture, f), path.join(ws, f), { recursive: true }); }
		if (rtl !== undefined) writeFileSync(path.join(ws, manifest.files[0]), rtl);
		const r = spawnSync(process.execPath, [manifest.publicCheck], { cwd: ws, encoding: "utf8", timeout: 60000 });
		return { status: r.status, text: (r.stdout ?? "") + (r.stderr ?? "") };
	} finally { rmSync(ws, { recursive: true, force: true }); }
}

describe("rtl-devcheck project files", () => {
	it("lists exactly the five tasks", () => {
		expect(readdirSync(tasks).sort()).toEqual([...ids].sort());
	});
	for (const id of ids) {
		it(`${id}: judge and task text identical to the frozen task, public check is the dev-check v1 bench`, () => {
			expect(readFileSync(path.join(tasks, id, "check/tb.sv")).equals(readFileSync(path.join(frozenTasks, id, "check/tb.sv")))).toBe(true);
			expect(readFileSync(path.join(tasks, id, "task.md")).equals(readFileSync(path.join(frozenTasks, id, "task.md")))).toBe(true);
			expect(readFileSync(path.join(tasks, id, "task.json")).equals(readFileSync(path.join(frozenTasks, id, "task.json")))).toBe(true);
			expect(readdirSync(path.join(tasks, id, "check"))).toEqual(["tb.sv"]);
			expect(readFileSync(path.join(fixture, "checks", mod(id) + ".sv")).equals(readFileSync(path.join(evalRoot, "dev-checks/v1", id, mod(id) + ".sv")))).toBe(true);
			expect(readFileSync(path.join(fixture, "rtl", mod(id) + ".sv")).equals(readFileSync(path.join(evalRoot, "fixtures/rtl-debug/rtl", mod(id) + ".sv")))).toBe(true);
		});
	}
	it("holds no reference or mutant files", () => {
		const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? [path.join(d, e.name) + "/", ...walk(path.join(d, e.name))] : [path.join(d, e.name)]);
		for (const p of [...walk(tasks), ...walk(fixture)]) expect(p).not.toMatch(/reference|mutants|edits\.json|wrong-\d|controls\.json/);
		for (const f of ["project.json", "factory/goal.json"]) expect(existsSync(path.join(fixture, f))).toBe(true);
	});
	it("the runner differs from the rtl-debug one only by the documented strict-port check", () => {
		const a = readFileSync(path.join(evalRoot, "fixtures/rtl-debug/checks/factory-repro.mjs"), "utf8");
		const b = readFileSync(path.join(fixture, "checks/factory-repro.mjs"), "utf8");
		expect(b).toContain("coerced to inout");
		expect(b.split("\n").length - a.split("\n").length).toBe(3);
	});
});

describe.skipIf(!hasIverilog())("rtl-devcheck public reproducer", () => {
	for (const id of ids) {
		it(`${id}: fails the buggy RTL, passes the reference-fixed RTL`, () => {
			const bad = runPublic(id);
			expect(bad.status).not.toBe(0);
			expect(bad.text).toMatch(/cycle \d+: /);
			const original = readFileSync(path.join(fixture, "rtl", mod(id) + ".sv"), "utf8");
			const good = runPublic(id, applyReference(id, original));
			expect(good.status, good.text).toBe(0);
			expect(good.text.split(/\r?\n/)).toContain("PASS");
		});
	}
	it("a changed port direction fails the strict-port check", () => {
		const id = "d2-reset-load";
		const original = readFileSync(path.join(fixture, "rtl", mod(id) + ".sv"), "utf8");
		const fixed = applyReference(id, original);
		const flipped = fixed.replace(/output\s+(?:reg\s+|logic\s+)?(?:\[[^\]]*\]\s*)?q\b/, m => m.replace(/output/, "input"));
		expect(flipped).not.toBe(fixed);
		const r = runPublic(id, flipped);
		expect(r.status).not.toBe(0);
	});
});
