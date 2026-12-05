import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createEvalRun, evalProblems } from "../src/eval-run.ts";
import { createWorkflowRun, validateWorkflow } from "../../../src/workflow.ts";
import type { Workflow, WorkflowStep } from "../../../src/shared/api.ts";
import type { WorkflowRun } from "../../../src/shared/engine.ts";
import type { EvalEvent, EvalRunState } from "../src/eval-types.ts";
import { dataset } from "../scripts/verilog_eval_report.mjs";
import { comparisonWorkflow } from "../src/eval-variants.ts";
import { pairedResults } from "../web/eval-logic.ts";

const judge: WorkflowStep = { id: "judge", name: "Harness", type: "judge" };
const raw: WorkflowStep = { id: "raw", name: "Raw", type: "raw" };
const workflow = (steps: WorkflowStep[]): Workflow => ({ id: "t", name: "T", task: "", vars: {}, steps });
const benchmark = existsSync(dataset);
const iverilog = existsSync("C:/iverilog/bin/iverilog.exe") || !!process.env.PATH?.split(path.delimiter).some((dir) => existsSync(path.join(dir, "iverilog")) || existsSync(path.join(dir, "iverilog.exe")));
const repair = { id: "repair", name: "Repair", type: "agent", agent: "fpga", task: "Write RTL" } as const;

it("changes just one step for frozen reference comparisons", () => {
	for (const kind of ["rag", "memory"] as const) {
		const original = workflow([repair, judge]);
		const change = { kind, stepId: "repair", source: "Approved snippet", text: "Clocked logic uses the rising edge." };
		expect(comparisonWorkflow(original, change, "baseline")).toEqual(original);
		const candidate = comparisonWorkflow(original, change, "candidate");
		expect(candidate.steps[0]).toMatchObject({ referenceContext: { kind, source: change.source, text: change.text } });
		expect(candidate.steps[1]).toEqual(judge);
		expect(original.steps[0]).not.toHaveProperty("referenceContext");
	}
});

it("omits only the chosen MCP server and refuses to attribute an unconnected candidate", () => {
	const original = workflow([{ ...repair, excludedMcpServers: ["other"] }, judge]);
	const comparison = { kind: "mcp", stepId: repair.id, serverName: "docs" } as const;
	expect(comparisonWorkflow(original, comparison, "baseline").steps[0]).toMatchObject({ excludedMcpServers: ["other", "docs"] });
	expect(comparisonWorkflow(original, comparison, "candidate")).toEqual(original);
	const entries: EvalRunState["problems"] = [
		{ key: "case · baseline", problem: "case", attempt: 1, variant: "baseline", status: "done", verdicts: { judge: "NO_FILE" }, seconds: 1 },
		{ key: "case · candidate", problem: "case", attempt: 1, variant: "candidate", status: "done", verdicts: { judge: "PASS" }, seconds: 2 },
	];
	expect(pairedResults(entries, "judge", { kind: "mcp", stepId: repair.id, label: "docs" })[0]?.change).toBe("Incomplete");
});

function settle(run: WorkflowRun): Promise<string> {
	return new Promise((resolve) => {
		run.subscribe((event) => { if (event.type === "state" && event.state.status !== "running") resolve(event.state.status); });
		run.start();
	});
}

describe("judge and raw steps", () => {
	it("refuses 'if it fails' on a judge step", () => {
		expect(validateWorkflow(workflow([{ ...raw }, { ...judge, onFail: { goTo: "raw", maxRounds: 2 } }])).join()).toMatch(/never sends its result back/);
		expect(validateWorkflow(workflow([raw, judge]))).toEqual([]);
	});

	it("fails outside a VerilogEval run", async () => {
		const run = createWorkflowRun("r", workflow([judge]), "x", { workspace: process.cwd(), exec: vi.fn(), runAgent: vi.fn() });
		expect(await settle(run)).toBe("failed");
		expect(run.state.steps[0]?.text).toBe("This step type needs the eval example.");
	});

	it("carries on past a failing verdict and a failing agent in a VerilogEval run", async () => {
		const runSpecial = vi.fn(async () => ({ ok: false, text: "MISMATCH" }));
		const runAgent = vi.fn(async () => ({ ok: false, text: "ran out of time", limit: "time" as const }));
		const run = createWorkflowRun("r", workflow([{ id: "a", name: "A", type: "agent", agent: "fpga", task: "t" }, judge, raw]), "x", { workspace: process.cwd(), exec: vi.fn(), runAgent, runSpecial });
		expect(await settle(run)).toBe("done");
		expect(runSpecial).toHaveBeenCalledTimes(2);
		expect(run.state.steps.map((step) => step.status)).toEqual(["failed", "failed", "failed"]);
	});
});

describe.skipIf(!benchmark || !iverilog)("VerilogEval run in the app", () => {
	it("pairs a skill comparison through the same real judge in isolated workspaces", async () => {
		const runsDir = await mkdtemp(path.join(tmpdir(), "eval-pairs-"));
		try {
			const name = evalProblems().dev[0]!;
			const reference = (await readFile(path.join(dataset, `${name}_ref.sv`), "utf8")).replace(/\bmodule\s+RefModule\b/, "module TopModule");
			const seen: string[] = [];
			const evalRun = createEvalRun("pair", workflow([{ ...repair, skills: ["axis"], retry: { skills: ["axis"] } }, judge]), [name], 1, {
				runsDir, serverId: "test", server: { baseUrl: "http://unused", model: "m" }, commands: {} as never,
				comparison: { kind: "skill", stepId: "repair", skill: "axis" },
				makeRun: async (workspace, wired, task, runSpecial) => {
					seen.push(workspace);
					expect((await readdir(workspace)).sort()).toEqual(["rtl", "spec.md"]);
					return createWorkflowRun("w", wired, task, { workspace, exec: vi.fn(), runSpecial, runAgent: async (step) => {
						if (step.skills?.includes("axis")) {
							expect(step.retry?.skills).toContain("axis");
							await writeFile(path.join(workspace, "rtl/TopModule.sv"), reference);
							return { ok: true, text: "Candidate", agentContext: { traceDir: "candidate-trace", skills: [{ name: "axis", status: "preloaded" }] } };
						}
						expect(step.excludedSkills).toContain("axis");
						expect(step.retry?.skills).toEqual([]);
						return { ok: true, text: "Baseline", agentContext: { traceDir: "baseline-trace", skills: [] } };
					} });
				},
			});
			const state = await new Promise<EvalRunState>((resolve) => {
				evalRun.subscribe((event) => { if (event.type === "eval" && event.state.status !== "running") resolve(event.state); });
				evalRun.start();
			});
			expect(state.status, state.error).toBe("done");
			expect(seen[0]).not.toBe(seen[1]);
			expect(pairedResults(state.problems, "judge")).toMatchObject([{
				change: "Improved",
				baseline: { verdicts: { judge: "NO_FILE" }, evidence: [{ stepId: "repair", context: { skills: [] } }] },
				candidate: { verdicts: { judge: "PASS" }, evidence: [{ stepId: "repair", context: { skills: [{ name: "axis", status: "preloaded" }] } }] },
			}]);
			expect(existsSync(path.join(state.folder, "variants.json"))).toBe(true);
		} finally {
			await rm(runsDir, { recursive: true, force: true });
		}
	}, 60_000);
	it("applies a run's seconds per problem to every agent and raw step, over the workflow's own limits", async () => {
		const runsDir = await mkdtemp(path.join(tmpdir(), "eval-seconds-"));
		try {
			const agentSeconds: (number | undefined)[] = [];
			const rawSeconds: number[] = [];
			const evalRun = createEvalRun("s", workflow([{ ...repair, maxSeconds: 120, retry: { maxSeconds: 60 } }, judge, { ...raw, maxSeconds: 120 }]), [evalProblems().dev[0]!], 1, {
				runsDir, serverId: "test", server: { baseUrl: "http://unused", model: "m", seconds: 1800 }, commands: {} as never, seconds: 300, setup: { note: "what ran" },
				askRaw: async (_server, _prompt, seconds) => { rawSeconds.push(seconds); return { text: "" }; },
				makeRun: async (workspace, wired, task, runSpecial) => createWorkflowRun("w", wired, task, { workspace, exec: vi.fn(), runSpecial, runAgent: async (step) => {
					agentSeconds.push(step.maxSeconds, step.retry?.maxSeconds);
					return { ok: false, text: "none" };
				} }),
			});
			const state = await new Promise<EvalRunState>((resolve) => {
				evalRun.subscribe((event) => { if (event.type === "eval" && event.state.status !== "running") resolve(event.state); });
				evalRun.start();
			});
			expect(state.status, state.error).toBe("done");
			expect(agentSeconds).toEqual([300, 300]);
			expect(rawSeconds).toEqual([300]);
			expect(JSON.parse(await readFile(path.join(state.folder, "setup.json"), "utf8"))).toEqual({ note: "what ran" });
		} finally {
			await rm(runsDir, { recursive: true, force: true });
		}
	}, 60_000);

	async function runOn(steps: WorkflowStep[], problems: string[], reply: string, before?: (workspace: string) => Promise<void>) {
		const runsDir = await mkdtemp(path.join(tmpdir(), "eval-run-"));
		const seen: string[][] = [];
		const evalRun = createEvalRun("e", workflow(steps), problems, 1, {
			runsDir, serverId: "test", server: { baseUrl: "http://unused", model: "m" }, commands: {} as never,
			askRaw: async () => ({ text: reply }),
			makeRun: async (workspace, wired, task, runSpecial) => {
				seen.push((await readdir(workspace)).sort());
				await before?.(workspace);
				return createWorkflowRun("w", wired, task, { workspace, exec: vi.fn(), runAgent: vi.fn(), runSpecial });
			},
		});
		const state = await new Promise<EvalRunState>((resolve) => {
			evalRun.subscribe((event: EvalEvent) => { if (event.type === "eval" && event.state.status !== "running") resolve(event.state); });
			evalRun.start();
		});
		return { state, runsDir, seen };
	}

	it("judges a reference as PASS, a raw reply, and a missing file as NO_FILE; the folder holds only spec.md", async () => {
		const name = evalProblems().dev[0]!;
		const reference = (await readFile(path.join(dataset, `${name}_ref.sv`), "utf8")).replace(/\bmodule\s+RefModule\b/, "module TopModule");
		const { state, runsDir, seen } = await runOn([raw, { ...judge, id: "j1", name: "Raw" }], [name], `[BEGIN]\n${reference}\n[DONE]`);
		expect(seen[0]).toEqual(["rtl", "spec.md"]);
		expect(state.problems[0]?.verdicts).toEqual({ j1: "PASS" });
		const rows = (await readFile(path.join(runsDir, "results.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line));
		expect(rows[0]).toMatchObject({ suite: "verilog-eval", task: name, verdict: "PASS", pass: true, source: "app", workflow: "t", judge: "Raw" });
		expect(existsSync(path.join(state.folder, "summary.json"))).toBe(true);
		// The judge works beside the agent's folder, never inside it.
		expect(await readdir(path.join(state.folder, name, "work"))).not.toContain("judge-j1");
		await rm(runsDir, { recursive: true, force: true });

		const broken = await runOn([judge], [name], "", async (workspace) => { await writeFile(path.join(workspace, "rtl/TopModule.sv"), reference.replace(/assign\s+(\w+)\s*=\s*/, "assign $1 = ~")); });
		expect(["MISMATCH", "COMPILE_ERROR"]).toContain(broken.state.problems[0]?.verdicts.judge);
		await rm(broken.runsDir, { recursive: true, force: true });

		const missing = await runOn([raw, judge], [name], "I cannot help with that.");
		expect(missing.state.problems[0]?.verdicts.judge).toBe("NO_FILE");
		await rm(missing.runsDir, { recursive: true, force: true });
	}, 60_000);

	it("rejects unknown problems", () => {
		expect(() => createEvalRun("e", workflow([judge]), ["NoSuchProblem"], 1, {} as never)).toThrow(/Unknown problems/);
	});
});
