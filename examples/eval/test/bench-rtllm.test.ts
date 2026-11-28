import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import {
	discoverRtllmTasks,
	parseRtllmVerdict,
	runRtllmTask,
	judgeRtllmTask,
} from "../src/bench/rtllm.ts";
import { formatRtllmReport, loadResultsTsv } from "../scripts/bench/report.mjs";

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length) {
		fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
	}
});

function hasIverilog(): boolean {
	const res = spawnSync("iverilog", ["-V"], { encoding: "utf8", windowsHide: true });
	return res.status === 0;
}

describe("RTLLM task discovery", () => {
	it("finds every valid task folder and skips folders missing testbench or spec", () => {
		const root = makeTempDir("rtllm-disc-");
		const good = path.join(root, "Arithmetic", "Adder", "adder_8bit");
		fs.mkdirSync(good, { recursive: true });
		fs.writeFileSync(path.join(good, "design_description.txt"), "spec");
		fs.writeFileSync(path.join(good, "testbench.v"), "module tb; endmodule");
		fs.writeFileSync(path.join(good, "verified_adder_8bit.v"), "module adder_8bit; endmodule");

		const noTb = path.join(root, "Control", "Counter", "no_tb");
		fs.mkdirSync(noTb, { recursive: true });
		fs.writeFileSync(path.join(noTb, "design_description.txt"), "spec");

		const noSpec = path.join(root, "Memory", "FIFO", "no_spec");
		fs.mkdirSync(noSpec, { recursive: true });
		fs.writeFileSync(path.join(noSpec, "testbench.v"), "module tb; endmodule");

		const tasks = discoverRtllmTasks(root);
		expect(tasks.map((t) => t.name)).toEqual(["adder_8bit"]);
		expect(tasks[0]!.category).toBe("Arithmetic/Adder");
		expect(tasks[0]!.referenceFile).toContain("verified_adder_8bit.v");
	});
});

describe("RTLLM isolation during model step", () => {
	it("never places testbench or verified_* files in the run folder while the model works", async () => {
		const ext = makeTempDir("rtllm-ext-");
		const taskDir = path.join(ext, "Arithmetic", "Adder", "adder_tiny");
		fs.mkdirSync(taskDir, { recursive: true });
		fs.writeFileSync(path.join(taskDir, "design_description.txt"), "Module name: adder_tiny\n");
		fs.writeFileSync(
			path.join(taskDir, "testbench.v"),
			'module tb; wire y; adder_tiny dut(.y(y)); initial begin #1; if (y === 1\'b1) $display("===========Your Design Passed==========="); else $display("===========Failed==========="); $finish; end endmodule\n',
		);
		fs.writeFileSync(path.join(taskDir, "verified_adder_tiny.v"), "module adder_tiny(output y); assign y = 1'b1; endmodule\n");

		const runsDir = makeTempDir("rtllm-runs-");
		const resultsTsv = path.join(runsDir, "results.tsv");
		let filesDuringModel: string[] = [];

		const tasks = discoverRtllmTasks(ext);
		const row = await runRtllmTask({
			task: tasks[0]!,
			runDir: path.join(runsDir, "bench", "rtllm", "run-1", "adder_tiny"),
			mode: "raw",
			serverName: "local-fast",
			server: { baseUrl: "http://localhost:11434/v1", model: "fake-model" },
			commands: { compile: ["iverilog", "-g2012", "-o", "{out}", "{files}"], simulate: ["vvp", "{out}"] },
			resultsTsv,
			runId: "run-1",
			rawRunner: async ({ workDir }) => {
				filesDuringModel = fs.readdirSync(workDir);
				fs.writeFileSync(path.join(workDir, "adder_tiny.v"), "module adder_tiny(output y); assign y = 1'b1; endmodule\n");
				return { modelCalls: 1, tokens: 42 };
			},
		});

		expect(filesDuringModel).toEqual(["task.md"]);
		expect(row.suite).toBe("rtllm");
		expect(row.task).toBe("adder_tiny");
		expect(row.mode).toBe("raw");
		expect(row.modelCalls).toBe(1);
		expect(row.tokens).toBe(42);
		expect(fs.existsSync(resultsTsv)).toBe(true);
		if (hasIverilog()) {
			expect(row.verdict).toBe("PASS");
			expect(row.pass).toBe(true);
		}
	});
});

describe("RTLLM verdict parsing", () => {
	it.each([
		[{ compile: { status: 0 }, simulate: { status: 0 }, output: "===========Your Design Passed===========\n" }, "PASS"],
		[{ compile: { status: 0 }, simulate: { status: 0 }, output: "=========== Your Design Passed ===========\n" }, "PASS"],
		[{ compile: { status: 0 }, simulate: { status: 0 }, output: "===========Test completed with 3 /100 failures===========\n" }, "MISMATCH"],
		[{ compile: { status: 0 }, simulate: { status: 0 }, output: "===========Failed===========\n" }, "MISMATCH"],
		[{ compile: { status: 1 }, output: "syntax error" }, "COMPILE_ERROR"],
		[{ noFile: true }, "NO_FILE"],
		[{ noFile: true, timedOut: true }, "TIME"],
		[{ compile: { status: 0 }, simulate: { status: 0 }, output: "", timedOut: true }, "TIME"],
		[{ compile: { status: 0 }, simulate: { status: 0 }, output: "random output" }, "MISMATCH"],
	])("parses verdict for %j", (input, expected) => {
		expect(parseRtllmVerdict(input)).toBe(expected);
	});
});

describe("RTLLM reference verification with Icarus", () => {
	const cloneRoot = path.resolve(process.cwd(), "external", "rtllm");
	const knownBadPath = path.resolve(process.cwd(), "examples", "eval", "scripts", "bench", "rtllm-known-bad.json");

	it("uses the dataset in this checkout", () => {
		expect(path.relative(process.cwd(), cloneRoot)).toBe(path.join("external", "rtllm"));
	});

	it.skipIf(!hasIverilog() || !fs.existsSync(cloneRoot))(
		"passes every verified_*.v reference against its testbench (excluding known-bad)",
		() => {
			const knownBad: Record<string, string> = fs.existsSync(knownBadPath)
				? JSON.parse(fs.readFileSync(knownBadPath, "utf8"))
				: {};
			const tasks = discoverRtllmTasks(cloneRoot);
			expect(tasks.length).toBeGreaterThanOrEqual(45);

			const workRoot = makeTempDir("rtllm-ref-");
			const failures: string[] = [];
			for (const task of tasks) {
				if (knownBad[task.name]) continue;
				const folder = path.join(workRoot, task.name);
				fs.mkdirSync(folder, { recursive: true });
				if (!task.referenceFile) {
					failures.push(`${task.name}: missing verified_*.v`);
					continue;
				}
				const candidate = path.join(folder, `${task.name}.v`);
				const refText = fs.readFileSync(task.referenceFile, "utf8").replace(
					/\bmodule\s+verified_[A-Za-z0-9_]+\b/,
					`module ${task.name}`,
				);
				fs.writeFileSync(candidate, refText, "utf8");
				const verdict = judgeRtllmTask({
					candidateFiles: [candidate],
					testbenchFile: task.testbenchFile,
					judgeDir: path.join(folder, "judge"),
					commands: { compile: ["iverilog", "-g2012", "-o", "{out}", "{files}"], simulate: ["vvp", "{out}"] },
				});
				if (verdict !== "PASS") {
					failures.push(`${task.name}: ${verdict}`);
				}
			}
			expect(failures).toEqual([]);
		},
		30_000,
	);
});

describe("RTLLM report", () => {
	it("formats raw vs harness side by side from newest runs in results.tsv", () => {
		const dir = makeTempDir("rtllm-rep-");
		const tsv = path.join(dir, "results.tsv");
		fs.writeFileSync(
			tsv,
			[
				"when\trun\tsuite\ttask\tserver\tmodel\tmode\tverdict\tpass\tseconds\tmodel_calls\ttokens",
				"2026-11-28T01:00:00Z\trun-old\trtllm\tadder_8bit\tmac-qwen\tqwen\traw\tMISMATCH\tfalse\t10.0\t1\t100",
				"2026-11-28T02:00:00Z\trun-new-raw\trtllm\tadder_8bit\tmac-qwen\tqwen\traw\tPASS\ttrue\t5.0\t1\t120",
				"2026-11-28T02:01:00Z\trun-new-raw\trtllm\tcounter_12\tmac-qwen\tqwen\traw\tMISMATCH\tfalse\t7.0\t1\t150",
				"2026-11-28T03:00:00Z\trun-new-har\trtllm\tadder_8bit\tmac-qwen\tqwen\tharness\tPASS\ttrue\t12.0\t3\t400",
				"2026-11-28T03:01:00Z\trun-new-har\trtllm\tcounter_12\tmac-qwen\tqwen\tharness\tPASS\ttrue\t14.0\t4\t500",
			].join("\n") + "\n",
		);
		const rows = loadResultsTsv(tsv, "rtllm");
		expect(rows.length).toBe(5);
		const text = formatRtllmReport(rows);
		expect(text).toContain("mac-qwen");
		expect(text).toContain("1 / 2 (50.0%)");
		expect(text).toContain("2 / 2 (100.0%)");
		expect(text).not.toContain("run-old");
	});
});
