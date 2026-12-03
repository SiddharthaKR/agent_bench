import { describe, it, expect } from "vitest";
import { mkdtemp, readFile, writeFile, mkdir, copyFile, readdir } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { checkProject, validateTask } from "../src/project-tasks.ts";

const haveIcarus = spawnSync("iverilog", ["-V"], { windowsHide: true }).status === 0;
const source = path.resolve("examples/eval/fixtures/timing");
const tasks = path.resolve("examples/eval/tasks/timing");

async function workspace(id: string) {
	const dir = path.join(tasks, id);
	const task = validateTask(JSON.parse(await readFile(path.join(dir, "task.json"), "utf8")));
	const folder = await mkdtemp(path.join(os.tmpdir(), "timing-check-"));
	for (const file of task.files) {
		await mkdir(path.dirname(path.join(folder, file)), { recursive: true });
		await copyFile(path.join(source, file), path.join(folder, file));
	}
	return { task, folder, checks: path.join(dir, "check"), build: path.join(folder, "build") };
}

describe("timing task manifests", () => {
	it("every timing task is valid, held out, and ships a testbench, clock and reference repair", async () => {
		const ids = (await readdir(tasks, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
		expect(ids.sort()).toEqual(["clock-constraint", "dsp-bram-inference", "fanout", "logic-depth", "pipeline-depth"]);
		for (const id of ids) {
			const { task, checks } = await workspace(id);
			expect(task).toMatchObject({ project: "timing", split: "heldout", check: { kind: "timing" } });
			expect(task.timing!.part).toBe("xcku3p-ffva676-1-e");
			expect(JSON.parse(await readFile(path.join(checks, "reference/edits.json"), "utf8"))).toBeTypeOf("object");
			await readFile(path.join(checks, task.check.file), "utf8");
			if (task.timing!.xdc.from === "check") expect(await readFile(path.join(checks, task.timing!.xdc.file), "utf8")).toContain(`-period ${task.timing!.clockNs.toFixed(3)}`);
		}
	});

	it("requires a timing section exactly for the timing check kind", () => {
		const base = { project: "timing", files: ["rtl/a.sv"], seconds: 60, check: { kind: "timing", file: "tb.sv" } };
		expect(() => validateTask(base)).toThrow();
		expect(() => validateTask({ ...base, check: { kind: "icarus", file: "tb.sv" }, timing: {} })).toThrow();
		expect(() => validateTask({ ...base, timing: { top: "a", part: "p", clock: "clk", clockNs: 2, latency: { min: 3, max: 2 }, xdc: { file: "c.xdc", from: "check" } } })).toThrow();
	});
});

// A change that breaks function is rejected before any Vivado time is spent.
describe.skipIf(!haveIcarus)("timing check without Vivado", () => {
	it("rejects a design that fails the testbench before synthesis", async () => {
		const { task, folder, checks, build } = await workspace("logic-depth");
		const file = path.join(folder, "rtl/popcount_gt.sv");
		await writeFile(file, (await readFile(file, "utf8")).replace("> t1", ">= t1"));
		const result = await checkProject(task, folder, checks, build);
		expect(result.ok).toBe(false);
		expect(result.text).toMatch(/^FAIL functional regression/);
	});

	it("rejects a design that does not compile", async () => {
		const { task, folder, checks, build } = await workspace("pipeline-depth");
		await writeFile(path.join(folder, "rtl/adder_tree.sv"), "module adder_tree(; endmodule\n");
		expect((await checkProject(task, folder, checks, build)).text).toMatch(/^COMPILE_ERROR/);
	});

	it("rejects a constraint file that waives timing instead of fixing it", async () => {
		const { task, folder, checks, build } = await workspace("clock-constraint");
		const xdc = path.join(folder, "constraints/crc32_word.xdc");
		await writeFile(xdc, "create_clock -period 2.500 -name clk [get_ports clk]\nset_false_path -from [get_clocks clk] -to [get_clocks clk]\n");
		const result = await checkProject(task, folder, checks, build);
		expect(result.ok).toBe(false);
		expect(result.text).toMatch(/^FAIL constraint waiver: set_false_path/);
	});
});
