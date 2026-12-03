import { describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import type { Workflow } from "../../../src/shared/api.ts";
import { buildRossGridReport, compareWorkflowFairness } from "../src/ross-grid-report.ts";

async function writeResult(cellDir: string, task: string, attempt: number, row: Record<string, unknown>) {
	const dir = path.join(cellDir, "rtl-debug", attempt === 1 ? task : `${task}-${attempt}`);
	await mkdir(dir, { recursive: true });
	await writeFile(path.join(dir, "result.json"), JSON.stringify({ task, attempt, ...row }));
}

describe("Ross 2x2 grid report", () => {
	it("prints the cell summary table and task differences B vs A and D vs C", async () => {
		const root = await mkdtemp(path.join(os.tmpdir(), "ross-grid-"));
		try {
			const [a, b, c, d] = ["A", "B", "C", "D"].map((name) => path.join(root, name));
			await writeResult(a!, "t1", 1, { setup: "opencode", workflow: "built-in", agents: [], verdict: "FAIL", pass: false });
			await writeResult(a!, "t2", 1, { setup: "opencode", workflow: "built-in", agents: [], verdict: "PASS", pass: true });

			await writeResult(b!, "t1", 1, { setup: "opencode+ross", workflow: "built-in", agents: [], verdict: "PASS", pass: true });
			await writeResult(b!, "t2", 1, { setup: "opencode+ross", workflow: "built-in", agents: [], verdict: "PASS", pass: true });

			await writeResult(c!, "t1", 1, { setup: "harness", workflow: "flow-plain", agents: ["fpga"], verdict: "FAIL", pass: false });
			await writeResult(c!, "t2", 1, { setup: "harness", workflow: "flow-plain", agents: ["fpga"], verdict: "PASS", pass: true });

			await writeResult(d!, "t1", 1, { setup: "harness", workflow: "flow-ross", agents: ["fpga-ross"], verdict: "PASS", pass: true });
			await writeResult(d!, "t2", 1, { setup: "harness", workflow: "flow-ross", agents: ["fpga-ross"], verdict: "FAIL", pass: false });

			const baseFlow: Workflow = {
				id: "flow-plain",
				name: "Plain",
				task: "Fix",
				vars: {},
				steps: [
					{ id: "rep", type: "agent", agent: "fpga", name: "Fix", task: "{task}" },
					{ id: "sim", type: "command", name: "Sim", command: ["vvp", "a.out"] },
				],
			};
			const rossFlow: Workflow = {
				...baseFlow,
				id: "flow-ross",
				name: "Ross",
				steps: [
					{ id: "rep", type: "agent", agent: "fpga-ross", name: "Fix", task: "{task}" },
					{ id: "sim", type: "command", name: "Sim", command: ["vvp", "a.out"] },
				],
			};

			const report = await buildRossGridReport({
				folders: [a!, b!, c!, d!],
				workflowC: baseFlow,
				workflowD: rossFlow,
			});

			expect(report).toMatch(/A\s+opencode\s+built-in\s+-\s+1\/2/);
			expect(report).toMatch(/B\s+opencode\+ross\s+built-in\s+-\s+2\/2/);
			expect(report).toMatch(/C\s+harness\s+flow-plain\s+fpga\s+1\/2/);
			expect(report).toMatch(/D\s+harness\s+flow-ross\s+fpga-ross\s+1\/2/);
			expect(report).toContain("Tasks where B differs from A:\n  t1: FAIL -> PASS");
			expect(report).not.toContain("t2: PASS -> PASS");
			expect(report).toContain("Tasks where D differs from C:\n  t1: FAIL -> PASS\n  t2: PASS -> FAIL");
			expect(report).not.toContain("Warning:");
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	it("warns in one line when C and D workflows differ in anything besides agents", () => {
		const c: Workflow = {
			id: "c",
			name: "C",
			task: "x",
			vars: {},
			steps: [
				{ id: "s1", type: "agent", agent: "fpga", name: "Fix", task: "Fix {design}" },
				{ id: "s2", type: "command", name: "Sim", command: ["vvp", "sim.out"] },
			],
		};
		expect(compareWorkflowFairness(c, {
			...c,
			id: "d",
			steps: [{ id: "s1", type: "agent", agent: "fpga-ross", name: "Fix", task: "Fix {design}" }, c.steps[1]!],
		})).toBeUndefined();

		const diffCount = compareWorkflowFairness(c, { ...c, steps: [c.steps[0]!] });
		expect(diffCount).toMatch(/^Warning:.*step count: 2 vs 1/);
		expect(diffCount?.split("\n")).toHaveLength(1);

		const diffType = compareWorkflowFairness(c, {
			...c,
			steps: [c.steps[0]!, { id: "s2", type: "agent", agent: "fpga-ross", name: "Check", task: "Check" }],
		});
		expect(diffType).toMatch(/^Warning:.*type command vs agent/);

		const diffTask = compareWorkflowFairness(c, {
			...c,
			steps: [{ id: "s1", type: "agent", agent: "fpga-ross", name: "Fix", task: "Use Ross first" }, c.steps[1]!],
		});
		expect(diffTask).toMatch(/^Warning:.*task differs/);

		const diffCmd = compareWorkflowFairness(c, {
			...c,
			steps: [c.steps[0]!, { id: "s2", type: "command", name: "Sim", command: ["vvp", "other.out"] }],
		});
		expect(diffCmd).toMatch(/^Warning:.*command differs/);
	});

	it("CLI --check rejects missing or identical workflows before running", () => {
		const same = spawnSync(
			process.execPath,
			["--import", "tsx", "examples/eval/scripts/ross_grid_report.ts", "--check", "--workflow", "cheap-first", "--workflow-ross", "cheap-first"],
			{ encoding: "utf8" },
		);
		expect(same.status).not.toBe(0);
		expect(same.stderr).toContain("must be different");
	});
});
