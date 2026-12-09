import { describe, it, expect } from "vitest";
import { mkdtemp, readFile, writeFile, mkdir, copyFile, readdir } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { checkProject, validateTask } from "../src/project-tasks.ts";

// D2 diagnostic suite, first stage: one development case per defect family.
// Fixture controls: the reference passes the public reproducer and the unseen judge, the broken input fails both,
// and known-wrong variants fail the judge. `publicPasses` records which wrong variants slip past the public reproducer,
// which is what makes the judge independent. The judge and the reference edits stay in check/, outside the workspace.
const source = path.resolve("examples/eval/fixtures/rtl-debug");
const tasks = path.resolve("examples/eval/tasks/rtl-debug");
const hasIverilog = spawnSync("iverilog", ["-V"], { encoding: "utf8" }).status === 0;

const cases = [
	{ id: "d2-edge-timing", family: "edge timing", wrong: { "wrong-1": true, "wrong-2": false } },
	{ id: "d2-reset", family: "reset", wrong: { "wrong-1": true, "wrong-2": false } },
	{ id: "d2-valid-ready", family: "valid/ready", wrong: { "wrong-1": false, "wrong-2": true } },
	{ id: "d2-fsm", family: "fsm", wrong: { "wrong-1": true, "wrong-2": true } },
	{ id: "d2-arithmetic", family: "arithmetic", wrong: { "wrong-1": true, "wrong-2": false } },
	{ id: "d2-integration", family: "integration", wrong: { "wrong-1": true, "wrong-2": false } },
] as const;

type Edits = [string, string, string?][];
async function workspaceFor(id: string, edits?: Edits) {
	const dir = path.join(tasks, id);
	const task = validateTask(JSON.parse(await readFile(path.join(dir, "task.json"), "utf8")));
	const folder = await mkdtemp(path.join(os.tmpdir(), "d2-"));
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

describe.skipIf(!hasIverilog)("D2 fixture controls", () => {
	for (const { id, family, wrong } of cases) {
		describe(`${id} (${family})`, () => {
			it("keeps the judge and reference out of the solver workspace", async () => {
				const { task, folder } = await workspaceFor(id);
				const copied = [...task.files, ...(task.supportFiles ?? [])];
				expect(copied.some((file) => /(^|\/)(tb\.sv|reference)(\/|$)/.test(file))).toBe(false);
				expect(task.split).toBe("dev");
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
