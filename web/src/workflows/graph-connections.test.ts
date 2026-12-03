import { describe, expect, it } from "vitest";
import type { AgentStep, CommandStep, Workflow, WorkflowStep } from "../../../src/shared/api.ts";
import { connectWorkflowSteps, preflightWorkflowGraph } from "./graph-connections.ts";

const command = (id: string, options: Partial<CommandStep> = {}): CommandStep => ({
	id, name: id, type: "command", command: ["check"], ...options,
});
const agent = (id: string, options: Partial<AgentStep> = {}): AgentStep => ({
	id, name: id, type: "agent", agent: "coder", task: "Edit", ...options,
});
const workflow = (...steps: WorkflowStep[]): Workflow => ({
	id: "flow", name: "Workflow", task: "", vars: {}, steps,
});

describe("connecting workflow steps", () => {
	it("moves an existing parallel stage as a unit and leaves the original workflow intact", () => {
		const original = workflow(command("a"), command("b", { parallel: "checks" }), command("c", { parallel: "checks" }), command("d"));
		const result = connectWorkflowSteps(original, "d", "c");
		expect(result.ok && result.workflow.steps.map((step) => step.id)).toEqual(["a", "d", "b", "c"]);
		expect(original.steps.map((step) => step.id)).toEqual(["a", "b", "c", "d"]);
		expect(connectWorkflowSteps(original, "a", "b")).toEqual({ ok: true, workflow: original });
	});

	it("rejects a connection that would change the steps rerun by a failure route", () => {
		const conditional = { ...agent("edit"), afterFailure: true };
		const original = workflow(command("prepare"), conditional, command("check", { onFail: { goTo: "edit", maxRounds: 2 } }));
		expect(connectWorkflowSteps(original, "edit", "prepare")).toMatchObject({ ok: false, error: expect.stringContaining("failure route") });
		expect(connectWorkflowSteps(original, "check", "edit")).toMatchObject({ ok: false, error: expect.stringContaining("failure route") });
	});

	it("preserves the adjacent forward repair route", () => {
		const original = workflow(command("prepare"), command("check", { command: ["problem-check"], onFail: { goTo: "repair", maxRounds: 2 } }), agent("repair"));
		expect(connectWorkflowSteps(original, "check", "prepare")).toMatchObject({ ok: false });
		expect(preflightWorkflowGraph(original).canRun).toBe(true);
	});

	it("rejects accidentally joining two parallel stages with the same name", () => {
		const original = workflow(command("a", { parallel: "checks" }), command("b"), command("c", { parallel: "checks" }));
		expect(connectWorkflowSteps(original, "c", "b")).toMatchObject({ ok: false, error: expect.stringContaining("join") });
	});

	it("combines adjacent stages using a fresh group and checks effective model servers", () => {
		const original = workflow(agent("a"), agent("b", { server: "local" }), command("c", { parallel: "parallel-1" }));
		expect(connectWorkflowSteps(original, "b", "a", "parallel", "local")).toMatchObject({ ok: false });
		const result = connectWorkflowSteps(original, "b", "a", "parallel", "remote");
		expect(result.ok && result.workflow.steps.map((step) => step.parallel)).toEqual(["parallel-2", "parallel-2", "parallel-1"]);
		expect(connectWorkflowSteps(original, "a", "c", "parallel")).toMatchObject({ ok: false });
	});
});

describe("workflow graph preflight", () => {
	it("checks model availability and parallel conflicts among enabled agents", () => {
		const original = workflow(
			agent("a", { parallel: "checks" }),
			agent("b", { parallel: "checks", server: "local" }),
			agent("c", { parallel: "checks", server: "other", enabled: false }),
		);
		const state = preflightWorkflowGraph(original, { serverIds: ["local"], defaultServer: "local" });
		expect(state.canRun).toBe(false);
		expect(state.issues.map(({ stepId }) => stepId)).toEqual(["c", "b"]);
	});

	it("uses workflow variables and the current run task when looking up project commands", () => {
		const original = {
			...workflow(command("a", { command: [], projectCommand: "{check}-{task}" })),
			vars: { check: "run" },
		};
		expect(preflightWorkflowGraph(original, { task: "fast", projectCommandNames: ["run-fast"] }).canRun).toBe(true);
		expect(preflightWorkflowGraph(original, { task: "fast", projectCommandNames: [] })).toMatchObject({
			canRun: false, issues: [{ stepId: "a", message: expect.stringContaining("run-fast") }],
		});
	});

	it("warns about singleton groups while allowing them to run", () => {
		const original = workflow(command("a", { parallel: "checks" }), command("b", { parallel: "checks", enabled: false }));
		expect(preflightWorkflowGraph(original)).toMatchObject({
			canRun: true, issues: [{ stepId: "a", severity: "warning" }],
		});
	});

	it("detects undefined variables, wrong artifact types, concurrent writes, and missing simulation producers", () => {
		const badVars = workflow({ id: "a", name: "Agent", type: "agent", agent: "fpga", task: "Edit {missing_var}" });
		expect(preflightWorkflowGraph(badVars)).toMatchObject({
			canRun: false, issues: [{ stepId: "a", message: expect.stringContaining("{missing_var}") }],
		});

		const wrongType = workflow({ id: "p", name: "Plot", type: "csv_plot", path: "wave.vcd", columns: ["a"] });
		expect(preflightWorkflowGraph(wrongType)).toMatchObject({
			canRun: false, issues: [{ stepId: "p", message: expect.stringContaining(".csv") }],
		});

		const concurrent = workflow(
			command("c1", { parallel: "build", command: ["iverilog", "-o", ".build/sim.out", "a.sv"] }),
			command("c2", { parallel: "build", command: ["iverilog", "-o", ".build/sim.out", "b.sv"] }),
		);
		expect(preflightWorkflowGraph(concurrent)).toMatchObject({
			canRun: false, issues: [{ stepId: "c2", message: expect.stringContaining(".build/sim.out") }],
		});

		const missingSim = workflow(command("sim", { command: ["vvp", ".build/missing.out"] }));
		expect(preflightWorkflowGraph(missingSim)).toMatchObject({
			canRun: true, issues: [{ stepId: "sim", severity: "warning", message: expect.stringContaining(".build/missing.out") }],
		});
	});

	it("checks typed artifact ports, stageAs collisions, stale evidence, and module interface mismatches", () => {
		const mismatch = workflow(
			command("gen", { outputs: [{ name: "artifact", kind: "sim_log", path: "sim/out.log" }] }),
			command("use", { inputs: [{ name: "artifact", kind: "hdl_source" }] }),
		);
		expect(preflightWorkflowGraph(mismatch)).toMatchObject({
			canRun: false, issues: expect.arrayContaining([expect.objectContaining({ stepId: "use", message: expect.stringContaining("hdl_source") })]),
		});

		const unbound = workflow(command("use", { inputs: [{ name: "missing_in", kind: "hdl_source" }] }));
		expect(preflightWorkflowGraph(unbound)).toMatchObject({
			canRun: false, issues: [{ stepId: "use", message: expect.stringContaining("missing_in") }],
		});

		const stageOverlap = workflow(
			command("s1", { parallel: "p", inputs: [{ name: "a", kind: "hdl_source", path: "rtl/a.sv", stageAs: "rtl/top.sv" }] }),
			command("s2", { parallel: "p", inputs: [{ name: "b", kind: "hdl_source", path: "rtl/b.sv", stageAs: "rtl/top.sv" }] }),
		);
		expect(preflightWorkflowGraph(stageOverlap)).toMatchObject({
			canRun: false, issues: [{ stepId: "s2", message: expect.stringContaining("rtl/top.sv") }],
		});

		const staleAndIface = workflow(
			command("rtl", { outputs: [{ name: "design", kind: "hdl_source", path: "rtl/capture.sv" }] }),
			command("sim", {
				inputs: [{ name: "design", kind: "hdl_source", expectedModule: "top", expectedPorts: ["clk", "valid"] }],
				outputs: [{ name: "log", kind: "sim_log", path: "sim/run.log" }],
			}),
		);
		const result = preflightWorkflowGraph(staleAndIface, {
			artifacts: { "rtl/capture.sv": { mtimeMs: 200 }, "sim/run.log": { mtimeMs: 100 } },
			moduleInterfaces: { "rtl/capture.sv": { moduleName: "capture", ports: ["clk"] } },
		});
		expect(result.canRun).toBe(false);
		expect(result.issues.map((i) => i.message)).toEqual(expect.arrayContaining([
			expect.stringContaining("expects module “top”"),
			expect.stringContaining("expects ports [valid]"),
		]));

		const staleOnly = workflow(
			command("rtl", { outputs: [{ name: "design", kind: "hdl_source", path: "rtl/capture.sv" }] }),
			command("report", { inputs: [{ name: "design", kind: "hdl_source", path: "rtl/capture.sv" }] }),
		);
		expect(preflightWorkflowGraph(staleOnly, {
			artifacts: { "rtl/capture.sv": { mtimeMs: 500 } },
		}).canRun).toBe(true);
	});

	it("validates dependsOn cycles and bring-your-own rebinding when moved to another folder", () => {
		const cycle = workflow(
			command("a", { dependsOn: ["b"] }),
			command("b", { dependsOn: ["a"] }),
		);
		expect(preflightWorkflowGraph(cycle)).toMatchObject({
			canRun: false, issues: [{ message: expect.stringContaining("Dependency cycle") }],
		});

		const byo: Workflow = {
			id: "byo",
			name: "BYO Loopback",
			task: "",
			vars: { design: "rtl/loopback.sv" },
			steps: [
				{ id: "edit", name: "Custom Agent", type: "agent", agent: "my-fpga-agent", task: "Update {design}", inputs: [{ name: "rtl", kind: "hdl_source", path: "{design}" }] },
				{ id: "sim", name: "Run Sim", type: "command", command: [], projectCommand: "sim_loopback", dependsOn: ["edit"] },
			],
		};
		const moved = preflightWorkflowGraph(byo, {
			agentIds: ["fpga"],
			projectCommandNames: [],
			existingFiles: ["README.md"],
		});
		expect(moved.canRun).toBe(false);
		expect(moved.issues.map((i) => i.message)).toEqual(expect.arrayContaining([
			expect.stringContaining("my-fpga-agent"),
			expect.stringContaining("sim_loopback"),
			expect.stringContaining("rtl/loopback.sv"),
		]));
	});
});
