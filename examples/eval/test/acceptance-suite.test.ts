import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, writeFile, mkdir, copyFile, readdir } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { checkProject, validateTask } from "../src/project-tasks.ts";

// R6.3 held-out acceptance set (rtl-accept): 12 cases, two per defect family, each a mechanism that none of the 30 d2 development cases uses.
// Same controls as D2: the reference passes the public reproducer and the unseen judge, the broken input fails both, and two known-wrong
// variants fail the judge. The set is frozen once a live trial starts; do not edit cases, judges or controls afterwards.
const source = path.resolve("examples/eval/fixtures/rtl-accept");
const tasks = path.resolve("examples/eval/tasks/rtl-accept");
const hasIverilog = spawnSync("iverilog", ["-V"], { encoding: "utf8" }).status === 0;

// Every d2-* task folder is a case; check/reference/controls.json names its family and, per known-wrong
// variant, whether it slips past the public reproducer (true) or is caught by it (false).
const cases = (await readdir(tasks)).filter((name) => name.startsWith("acc-")).sort().map((id) => {
	const controls = JSON.parse(readFileSync(path.join(tasks, id, "check/reference/controls.json"), "utf8")) as { family: string; wrong: Record<string, boolean> };
	return { id, family: controls.family, wrong: controls.wrong };
});

type Edits = [string, string, string?][];
async function workspaceFor(id: string, edits?: Edits) {
	const dir = path.join(tasks, id);
	const task = validateTask(JSON.parse(await readFile(path.join(dir, "task.json"), "utf8")));
	const folder = await mkdtemp(path.join(os.tmpdir(), "acc-"));
	for (const file of [...task.files, ...(task.supportFiles ?? [])]) {
		await mkdir(path.dirname(path.join(folder, file)), { recursive: true });
		await copyFile(path.join(source, file), path.join(folder, file));
	}
	if (edits) {
		const file = path.join(folder, task.files[0]!);
		let design = (await readFile(file, "utf8")).replaceAll("\r\n", "\n");
		for (const [before, after, all] of edits) {
			expect(design).toContain(before);
			design = all === "all" ? design.replaceAll(before, () => after) : design.replace(before, () => after);
		}
		await writeFile(file, design);
	}
	const publicCheck = () => checkProject({ ...task, check: { kind: "script", file: task.publicCheck! } }, folder, folder, folder);
	const judge = () => checkProject(task, folder, path.join(dir, "check"), folder);
	return { task, folder, publicCheck, judge };
}
const editsOf = async (id: string, name: string) => JSON.parse(await readFile(path.join(tasks, id, "check/reference", name + ".json"), "utf8")) as Edits;

describe("R6.3 acceptance set shape", () => {
	it("has 12 cases, two per family, each with two known-wrong variants", () => {
		expect(cases.length).toBe(12);
		const families = ["edge timing", "reset", "valid/ready", "FSM", "arithmetic", "integration"];
		for (const family of families) expect(cases.filter((c) => c.family === family).length, family).toBe(2);
		for (const c of cases) expect(Object.keys(c.wrong).length, c.id).toBeGreaterThanOrEqual(2);
	});
});

describe.skipIf(!hasIverilog)("R6.3 acceptance fixture controls", () => {
	for (const { id, family, wrong } of cases) {
		describe(`${id} (${family})`, () => {
			it("keeps the judge and reference out of the solver workspace", async () => {
				const { task, folder } = await workspaceFor(id);
				const copied = [...task.files, ...(task.supportFiles ?? [])];
				expect(copied.some((file) => /(^|\/)(tb\.sv|reference)(\/|$)/.test(file))).toBe(false);
				expect(task.split).toBe("acceptance");
				expect((await readdir(path.join(folder, "rtl"))).length).toBe(1);
			});

			it("fails the broken input with several numbered mismatch rows", async () => {
				const { publicCheck, judge } = await workspaceFor(id);
				const reproducer = await publicCheck();
				expect(reproducer.ok).toBe(false);
				const rows = reproducer.text.split(/\r?\n/).filter((line) => /^cycle \d+: \w+ expected \S+, got \S+/.test(line));
				expect(rows.length).toBeGreaterThanOrEqual(3);
				expect((await judge()).ok).toBe(false);
			});

			it("passes the public reproducer and the unseen judge on the reference", async () => {
				const { publicCheck, judge } = await workspaceFor(id, await editsOf(id, "edits"));
				const reproducer = await publicCheck();
				expect(reproducer.ok, reproducer.text).toBe(true);
				const verdict = await judge();
				expect(verdict.ok, verdict.text).toBe(true);
			});

			for (const [name, publicPasses] of Object.entries(wrong)) {
				it(`rejects known-wrong variant ${name} in the judge (public reproducer ${publicPasses ? "passes" : "fails"})`, async () => {
					const { publicCheck, judge } = await workspaceFor(id, await editsOf(id, name));
					const verdict = await judge();
					expect(verdict.ok, verdict.text).toBe(false);
					expect(verdict.text).toMatch(/FAIL|FATAL/);
					expect((await publicCheck()).ok).toBe(publicPasses);
				});
			}
		});
	}
});
