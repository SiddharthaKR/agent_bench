import { it, expect } from "vitest";
import { mkdtemp, readFile, writeFile, mkdir, copyFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { findVitisBin } from "../../../src/fpga/hls-flow.ts";
import { checkHlsTask } from "../src/hls-check.ts";

const ids = ["dot-accumulator", "float-accumulate", "window-ports"];
// Slow: two real Vitis HLS builds per task. Runs only when Vitis is installed and RUN_SLOW_TESTS=1 is set.
const enabled = process.env.RUN_SLOW_TESTS === "1" && !!findVitisBin();
const source = path.resolve("examples/eval/fixtures/hls");

for (const id of ids) {
	it.skipIf(!enabled)(`hls/${id} rejects the starting design and accepts the reference`, async () => {
		const dir = path.resolve("examples/eval/tasks/hls", id);
		const task = JSON.parse(await readFile(path.join(dir, "task.json"), "utf8")) as { files: string[]; check: { file: string } };
		const folder = await mkdtemp(path.join(os.tmpdir(), "hls-reference-"));
		for (const file of task.files) {
			await mkdir(path.dirname(path.join(folder, file)), { recursive: true });
			await copyFile(path.join(source, file), path.join(folder, file));
		}
		// Each run builds in its own folder: in the chain-11 gate the reference run reused the starting design's csim build
		// and printed its exact wrong result (dot16 got -12832).
		const check = (label: string) => checkHlsTask(task, folder, path.join(dir, "check"), path.join(folder, `build-${label}`));
		const before = await check("start");
		console.log(`hls/${id} start: ${before.text.replaceAll("\n", " | ")}`);
		expect(before.ok).toBe(false);
		const file = path.join(folder, task.files[0]!);
		let design = (await readFile(file, "utf8")).replaceAll("\r\n", "\n");
		const edits: [string, string][] = JSON.parse(await readFile(path.join(dir, "check/reference/edits.json"), "utf8"));
		for (const [from, to] of edits) {
			expect(design).toContain(from);
			design = design.replace(from, () => to);
		}
		await writeFile(file, design);
		const after = await check("reference");
		console.log(`hls/${id} reference: ${after.text}`);
		expect(after.ok, after.text).toBe(true);
	}, 600_000);
}
