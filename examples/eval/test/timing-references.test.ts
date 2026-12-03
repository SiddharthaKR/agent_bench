import { it, expect, describe } from "vitest";
import { mkdtemp, readFile, writeFile, mkdir, copyFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { findVivado } from "../../../src/fpga/vivado-loop.ts";
import { checkProject, validateTask } from "../src/project-tasks.ts";

// Slow: every check is a full Vivado synthesis + implementation (several minutes), twice per task.
// Runs only when Vivado and Icarus are installed and RUN_SLOW_TESTS=1 is set.
const ids = ["logic-depth", "fanout", "dsp-bram-inference", "pipeline-depth", "clock-constraint"];
const source = path.resolve("examples/eval/fixtures/timing");
const haveIcarus = spawnSync("iverilog", ["-V"], { windowsHide: true }).status === 0;
const enabled = !!findVivado() && haveIcarus && process.env.RUN_SLOW_TESTS === "1";

describe("timing tasks (slow, needs Vivado)", () => {
	for (const id of ids) {
		it.skipIf(!enabled)(`${id} fails timing at the start and passes with the reference repair`, async () => {
			const folder = await mkdtemp(path.join(os.tmpdir(), "timing-reference-"));
			const dir = path.resolve("examples/eval/tasks/timing", id);
			const task = validateTask(JSON.parse(await readFile(path.join(dir, "task.json"), "utf8")));
			for (const file of task.files) {
				await mkdir(path.dirname(path.join(folder, file)), { recursive: true });
				await copyFile(path.join(source, file), path.join(folder, file));
			}
			const check = () => checkProject(task, folder, path.join(dir, "check"), path.join(folder, "build"));
			const start = await check();
			console.log(`${id} start\n${start.text}`);
			expect(start.ok).toBe(false);
			expect(start.text).toMatch(/^FAIL timing/m);
			expect(start.text).not.toContain("COMPILE_ERROR");
			expect(start.text).not.toContain("functional regression");
			const edits: Record<string, [string, string, string?][]> = JSON.parse(await readFile(path.join(dir, "check/reference/edits.json"), "utf8"));
			for (const [file, list] of Object.entries(edits)) {
				let design = (await readFile(path.join(folder, file), "utf8")).replaceAll("\r\n", "\n");
				for (const [before, after, all] of list) {
					expect(design).toContain(before);
					design = all === "all" ? design.replaceAll(before, () => after) : design.replace(before, () => after);
				}
				await writeFile(path.join(folder, file), design);
			}
			const fixed = await check();
			console.log(`${id} reference\n${fixed.text}`);
			expect(fixed.ok, fixed.text).toBe(true);
		}, 3_600_000);
	}
});
