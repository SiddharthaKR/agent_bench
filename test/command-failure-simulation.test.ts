import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { classifyCommandFailure } from "../src/command-failure.ts";
import { createWorkflowRun } from "../src/workflow.ts";
import type { WorkflowDeps } from "../src/workflow.ts";
import type { Workflow } from "../src/shared/api.ts";
import type { ExecResult } from "../src/types.ts";

// The output shape of a public reproducer: the bench prints mismatch rows, $fatal prints a count, then Node throws.
const rows = [
	"cycle 5: open expected 1, got 0 (en=0, digit=2, relock=1)",
	"cycle 6: open expected 1, got 0 (en=1, digit=2, relock=0)",
	"cycle 9: open expected 0, got 1 (en=1, digit=1, relock=0)",
];
const simulation = [
	...rows,
	"FATAL: checks/tb.sv:42: 3 mismatches",
	"Time: 130 Scope: public_repro",
	"file:///work/checks/factory-repro.mjs:15",
	'if (result.status !== 0) throw new Error(tool + " exited with " + result.status);',
	"^",
	"Error: vvp exited with 1",
	"    at run (file:///work/checks/factory-repro.mjs:15:30)",
	"Node.js v22.1.0",
];

describe("simulation failures are not compile errors", () => {
	const kind = (lines: string[]) => classifyCommandFailure({ lines }).kind;
	it("classifies a vvp runtime failure as behavior", () => {
		expect(kind(simulation.map((line) => line.trim()))).toBe("behavior");
		expect(kind(["FATAL: checks/tb.sv:42: 3 mismatches", "Error: vvp exited with 1"])).toBe("behavior");
		expect(kind(["Error: vvp exited with 1"])).toBe("behavior");
		expect(kind(["ERROR: checks/tb.sv:9: assertion failed at 120 ns", "Error: vvp exited with 1"])).toBe("behavior");
	});
	it("keeps genuine compile and elaboration errors", () => {
		expect(kind(["rtl/a.sv:4: syntax error", "I give up.", "Error: iverilog exited with 1"])).toBe("compiler");
		expect(kind(["Error: iverilog exited with 1"])).toBe("compiler");
		expect(kind(["board/top.sv:9: error: Unknown module type: foo", "Error: iverilog exited with 1"])).toBe("elaboration");
		expect(kind(["%Error: rtl/a.sv:3:1: syntax error, unexpected IDENTIFIER", "Error: verilator exited with 1"])).toBe("compiler");
	});
});

const ok = (changes: Partial<ExecResult>): ExecResult => ({ code: 0, stdout: "", stderr: "", notFound: false, timedOut: false, ...changes });

describe("factory retry text for a simulation mismatch", () => {
	async function retryText(retryEvidence?: "rows-first"): Promise<string> {
		const dir = await mkdtemp(join(tmpdir(), "e4-sim-"));
		try {
			await mkdir(join(dir, "checks"));
			const bench = Array.from({ length: 50 }, (_, i) => i === 41 ? "        if (errors) $fatal(1, \"%0d mismatches\", errors);" : `// bench line ${i + 1}`).join("\n");
			await writeFile(join(dir, "checks", "tb.sv"), bench);
			const tasks: string[] = [];
			const workflow: Workflow = { id: "t", name: "T", task: "", vars: {}, ...(retryEvidence ? { retryEvidence } : {}), steps: [
				{ id: "write", name: "Write", type: "agent", agent: "fpga", task: "Repair" },
				{ id: "check", name: "Check", type: "command", command: ["repro"], onFail: { goTo: "write", maxRounds: 2 } },
			] };
			const deps: WorkflowDeps = {
				workspace: dir,
				exec: vi.fn(async () => ok({ code: 1, stdout: simulation.slice(0, 5).join("\n"), stderr: simulation.slice(5).join("\n") })),
				runAgent: async (_step, task) => { tasks.push(task); return { ok: true, text: "edited" }; },
			};
			const run = createWorkflowRun("r", workflow, "", deps);
			await new Promise<void>((resolve) => { run.subscribe((event) => { if (event.type === "state" && event.state.status !== "running") resolve(); }); run.start(); });
			return tasks[1]!;
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	}
	it("with the explicit rows-first option: mismatch rows first, no testbench source and no compile label", async () => {
		const retry = await retryText("rows-first");
		expect(retry).toContain("failed in round 1");
		expect(retry).not.toMatch(/compile error/);
		expect(retry).not.toContain("Nearby code");
		expect(retry).not.toContain("$fatal");
		expect(retry).not.toContain("vvp exited");
		for (const row of rows) expect(retry).toContain(row);
		expect(retry.indexOf(rows[0]!)).toBeLessThan(retry.indexOf("3 mismatches"));
		expect(retry).toContain("3 mismatches");
	});
	it("by default the evidence keeps its old order (count line first, testbench source attached) but is still not labelled a compile error", async () => {
		const retry = await retryText();
		expect(retry).toContain("failed in round 1");
		expect(retry).not.toMatch(/compile error/);
		expect(retry).toContain("Nearby code");
		expect(retry).toContain("3 mismatches");
		const fatal = retry.indexOf("3 mismatches");
		for (const row of rows) if (retry.includes(row)) expect(retry.indexOf(row)).toBeGreaterThan(fatal);
	});
});
