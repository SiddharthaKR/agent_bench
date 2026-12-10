import { describe, expect, it } from "vitest";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRun } from "../src/autonomous/create-run.ts";
import { bootstrapRun } from "../src/autonomous/bootstrap.ts";
import { scaffoldRoleOf, validateCleanStart, validateScaffolded, takeInventory, type CleanStartManifest } from "../src/autonomous/clean-start.ts";
import { classifyRun, type RunSummary } from "../src/autonomous/labels.ts";
import { readPlanState } from "../src/autonomous/plan-state.ts";
import { loadProjectConfig } from "../src/project.ts";
import { validateWorkflow } from "../src/workflow.ts";
import { initializeFactory } from "../src/factory/supervisor.ts";
import type { Workflow } from "../src/shared/api.ts";
import type { DesignPlan } from "../src/autonomous/plan.ts";

const benchmarkDir = resolve(import.meta.dirname, "../examples/autonomous/led-pattern");
const fixture = resolve(import.meta.dirname, "fixtures/autonomous/led-pattern-plan.json");
const tools = { node: "test", iverilog: "test", vivado: "test" };
const now = new Date("2026-01-01T00:00:00Z");

async function fresh() {
	const dir = await mkdtemp(join(tmpdir(), "auto-boot-"));
	const run = await createRun({ benchmarkDir, outDir: join(dir, "run"), tools, now });
	return { dir, run, runDir: join(dir, "run") };
}
async function walk(root: string, rel = ""): Promise<string[]> {
	const out: string[] = [];
	for (const e of await readdir(join(root, rel), { withFileTypes: true })) {
		const p = rel ? `${rel}/${e.name}` : e.name;
		if (e.isDirectory()) out.push(...await walk(root, p)); else out.push(p);
	}
	return out.sort();
}
const manifestOf = async (runDir: string) => JSON.parse(await readFile(join(runDir, "manifest.json"), "utf8")) as CleanStartManifest;

describe("bootstrap from a plan", () => {
	it("creates project, workflow and ownership scaffolding and no RTL, testbench or constraints", async () => {
		const { dir, runDir } = await fresh();
		try {
			const r = await bootstrapRun({ runDir, planFile: fixture });
			expect(r.status, JSON.stringify(r.issues)).toBe("bootstrapped");
			const ws = join(runDir, "workspace");
			expect(await walk(ws)).toEqual(["design/plan.json", "factory/goal.json", "project.json", "checks/checker_contract.mjs", "checks/compile.json", "checks/compile.mjs", "checks/pending.mjs", "spec/SPEC.md", "spec/board-facts.json", "workflow-author.json", "workflow.json"].sort());
			for (const f of await walk(ws)) expect(f, f).not.toMatch(/\.(sv|v|vhd|xdc|tcl|bit)$/);
			const all = (await Promise.all((await walk(ws)).filter(f => !f.startsWith("spec/") && f !== "design/plan.json" && !["checks/checker_contract.mjs", "workflow-author.json"].includes(f) /* generic output-contract rules and the author task text mention $finish */).map(f => readFile(join(ws, f), "utf8")))).join("\n");
			expect(all).not.toMatch(/\bendmodule\b|\balways\s*@|set_property|PACKAGE_PIN|\$finish/);
		} finally { await rm(dir, { recursive: true, force: true }); }
	});

	it("loads with the existing project, workflow and factory loaders", async () => {
		const { dir, runDir } = await fresh();
		try {
			await bootstrapRun({ runDir, planFile: fixture });
			const ws = join(runDir, "workspace");
			const project = await loadProjectConfig(ws);
			expect(project.error).toBeUndefined();
			expect(project.config.commands.map(c => c.name).sort()).toEqual(["bitstream", "compile", "divider_rate", "impl", "reset_synchronizer", "sim_core", "synth", "timing"]);
			expect(project.config.commands.find(c => c.name === "compile")!.run).toBe("node checks/compile.mjs");
			expect(JSON.parse(await readFile(join(ws, "checks/compile.json"), "utf8"))).toEqual({ top: "kcu116_led_pattern", sources: ["rtl/led_pattern.sv", "rtl/reset_sync.sv", "rtl/kcu116_led_pattern.sv", "sim/ibufds_model.sv"] });
			// The factory runs only trusted node checks/<driver>.mjs commands with literal arguments.
			for (const c of project.config.commands) expect(c.run, c.name).toMatch(/^node checks\/[\w-]+\.mjs( [\w-]+)*$/);
			expect(project.config.agentTools).toEqual(["compile"]);
			const workflow = JSON.parse(await readFile(join(ws, "workflow.json"), "utf8")) as Workflow;
			expect(validateWorkflow(workflow)).toEqual([]);
			const state = await initializeFactory(ws, workflow);
			expect(state.requirements.length).toBe(14);
			expect(state.requiredChecks.sort()).toEqual(["bitstream", "divider_rate", "impl", "reset_synchronizer", "sim_core", "synth", "timing"]);
			expect(state.missingFacts).toEqual([]);
			expect(state.facts).toEqual([{ id: "part", value: "xcku5p-ffvb676-2-e", source: "spec/board-facts.json" }]);
		} finally { await rm(dir, { recursive: true, force: true }); }
	});

	it("generates modules leaves first from agent steps with no edit policy, then gates in order", async () => {
		const { dir, runDir } = await fresh();
		try {
			await bootstrapRun({ runDir, planFile: fixture });
			const wf = JSON.parse(await readFile(join(runDir, "workspace/workflow.json"), "utf8")) as Workflow;
			const goal = JSON.parse(await readFile(join(runDir, "workspace/factory/goal.json"), "utf8"));
			expect(wf.steps.map(s => s.id)).toEqual(["gen_sim_ibufds", "gen_led_pattern", "gen_reset_sync", "gen_kcu116_led_pattern", "compile", "sim_core", "reset_synchronizer", "divider_rate", "synth", "impl", "timing", "bitstream"]);
			for (const s of wf.steps.filter(x => x.type === "agent")) {
				expect((s as { editPolicy?: string }).editPolicy).toBeUndefined();
				expect((s as { tools?: string[] }).tools).toEqual(["read_file", "write_file"]);
				expect(s.outputs?.[0]).toMatchObject({ kind: "hdl_source", required: true });
			}
			for (const s of wf.steps.filter(x => x.type === "command")) expect(s).toMatchObject({ projectCommand: s.id, onFail: { goTo: "gen_sim_ibufds", routeByOutput: true } });
			// Directories carry a trailing slash: a bare name protects only a file of that name. checks/ is added when the checks freeze.
			expect(wf.protect).toEqual(["spec/", "design/", "factory/", "scaffold/", "project.json", "workflow.json", "workflow-author.json"]);
			const author = JSON.parse(await readFile(join(runDir, "workspace/workflow-author.json"), "utf8")) as Workflow;
			expect(validateWorkflow(author)).toEqual([]);
			expect(author.factory).toBeUndefined();
			expect(author.steps.map(s => s.id)).toEqual(["author_sim_core"]);
			expect(author.steps[0]).toMatchObject({ type: "agent", agent: "factory-testbench", tools: ["read_file", "write_file"], outputs: [{ path: "checks/sim_core_tb.sv", kind: "hdl_testbench", expectedModule: "sim_core_tb" }] });
			expect(author.protect).toEqual(expect.arrayContaining(["rtl/", "sim/", "board/", "project.json", "checks/pending.mjs"]));
			expect((author.steps[0] as { task: string }).task).toMatch(/CORE\.RESET-PRIORITY.*TB_DONE checks=/s);
			expect(goal.checkers).toEqual([expect.objectContaining({ gate: "sim_core", dut: "led_pattern", bench: "checks/sim_core_tb.sv", sources: ["rtl/led_pattern.sv"], requirements: expect.arrayContaining(["CORE.WRAP"]) })]);
			expect(goal.ownership["rtl/led_pattern.sv"]).toEqual({ owner: "worker-core", module: "led_pattern" });
			expect(goal.ownership["rtl/reset_sync.sv"].owner).toBe("worker-top");
			expect(Object.keys(goal.ownership).sort()).toEqual(["rtl/kcu116_led_pattern.sv", "rtl/led_pattern.sv", "rtl/reset_sync.sv", "sim/ibufds_model.sv"]);
		} finally { await rm(dir, { recursive: true, force: true }); }
	});

	it("placeholder gates fail with a pending message so no gate passes without its phase", async () => {
		const { dir, runDir } = await fresh();
		try {
			const r = await bootstrapRun({ runDir, planFile: fixture });
			expect(r.placeholders).toEqual([{ name: "sim_core", phase: "A3" }, { name: "reset_synchronizer", phase: "A3" }, { name: "divider_rate", phase: "A3" }, { name: "synth", phase: "A5" }, { name: "impl", phase: "A5" }, { name: "timing", phase: "A5" }, { name: "bitstream", phase: "A5" }]);
			const { spawnSync } = await import("node:child_process");
			const out = spawnSync(process.execPath, ["checks/pending.mjs", "sim_core", "A3"], { cwd: join(runDir, "workspace"), encoding: "utf8" });
			expect(out.status).toBe(1);
			expect(out.stderr.split(/\r?\n/)[0]).toBe("AGENT_BENCH_PENDING_PHASE A3 sim_core");
			expect(out.stderr).toContain("PENDING: sim_core has not been generated yet");
		} finally { await rm(dir, { recursive: true, force: true }); }
	});

	it("records provenance: harness scaffolding is not authorship, a copied plan is scripted", async () => {
		const { dir, runDir } = await fresh();
		try {
			await bootstrapRun({ runDir, planFile: fixture });
			const m = await manifestOf(runDir);
			expect(m.scaffold!.files.map(f => [f.path, f.provenance])).toEqual([["design/plan.json", "scripted"], ["project.json", "harness"], ["workflow.json", "harness"], ["factory/goal.json", "harness"], ["workflow-author.json", "harness"], ["checks/pending.mjs", "harness"], ["checks/checker_contract.mjs", "harness"], ["checks/compile.mjs", "harness"], ["checks/compile.json", "harness"]]);
			expect(m.inputHash).toBe((await manifestOf(runDir)).inputHash);
			const v = await validateScaffolded(join(runDir, "workspace"), m);
			expect(v.violations).toEqual([]);
			expect(v.authorship).toEqual({ model: 0, script: 1, harness: 8 });
			const base: RunSummary = { mode: "clean_start", startValid: true, termination: "completed", interventions: 0, authorship: { model: 3, script: v.authorship.script, human: 0 }, requiredGates: [], gates: [], finalRevision: "r", rebuildVerified: true, artifactsFresh: true };
			expect(classifyRun(base).label).toBe("scripted_control");
			expect(classifyRun({ ...base, authorship: { model: 3, script: 0, human: 0 } }).label).toBe("autonomous");
		} finally { await rm(dir, { recursive: true, force: true }); }
	});

	it("labels a plan the worker wrote in the workspace as model output", async () => {
		const { dir, runDir } = await fresh();
		try {
			await mkdir(join(runDir, "workspace/design"), { recursive: true });
			await copyFile(fixture, join(runDir, "workspace/design/plan.json"));
			const r = await bootstrapRun({ runDir });
			expect(r.status).toBe("bootstrapped");
			const m = await manifestOf(runDir);
			expect(m.scaffold!.files[0]).toMatchObject({ path: "design/plan.json", provenance: "model" });
			expect((await validateScaffolded(join(runDir, "workspace"), m)).authorship).toEqual({ model: 1, script: 0, harness: 8 });
		} finally { await rm(dir, { recursive: true, force: true }); }
	});

	it("keeps the A0 contamination rules: the start is still clean and extra files are still violations", async () => {
		const { dir, run, runDir } = await fresh();
		try {
			await bootstrapRun({ runDir, planFile: fixture });
			const ws = run.workspace;
			const m = await manifestOf(runDir);
			// Bare A0 start validation (no scaffold declared) flags every scaffold file, so scaffolding cannot slip in unlabelled.
			const bare = await validateCleanStart(ws, m.inventory.map(i => ({ to: i.path, sha256: i.sha256 })));
			expect(bare.violations.map(v => v.path).sort()).toEqual(["design/plan.json", "factory/goal.json", "project.json", "checks/checker_contract.mjs", "checks/compile.json", "checks/compile.mjs", "checks/pending.mjs", "workflow-author.json", "workflow.json"].sort());
			expect((await validateScaffolded(ws, m)).valid).toBe(true);
			// The start inventory is unchanged, so inputHash and repeated creation are unaffected.
			expect(m.inventory.map(i => i.path)).toEqual(["spec/SPEC.md", "spec/board-facts.json"]);
			// RTL, a testbench, a constraint file, a stale bitstream and an edited scaffold file are all rejected.
			await mkdir(join(ws, "rtl"), { recursive: true });
			await writeFile(join(ws, "rtl/led_pattern.sv"), "module led_pattern; endmodule\n");
			await writeFile(join(ws, "board.xdc"), "x");
			await writeFile(join(ws, "tb_led.sv"), "x");
			await writeFile(join(ws, "top.bit"), "x");
			await writeFile(join(ws, "workflow.json"), "{}");
			const v = await validateScaffolded(ws, m);
			expect(v.valid).toBe(false);
			expect(v.violations.map(x => `${x.kind}:${x.path}`).sort()).toEqual(["constraints:board.xdc", "modified_input:workflow.json", "rtl:rtl/led_pattern.sv", "stale_output:top.bit", "testbench:tb_led.sv"]);
		} finally { await rm(dir, { recursive: true, force: true }); }
	});

	it("never accepts RTL, testbench or constraint files declared as harness scaffolding", async () => {
		const { dir, runDir } = await fresh();
		try {
			await bootstrapRun({ runDir, planFile: fixture });
			const ws = join(runDir, "workspace");
			const m = await manifestOf(runDir);
			await mkdir(join(ws, "rtl"), { recursive: true });
			await writeFile(join(ws, "rtl/led_pattern.sv"), "module led_pattern; endmodule\n");
			await writeFile(join(ws, "board.xdc"), "x");
			const { sha256 } = await import("../src/autonomous/clean-start.ts");
			m.scaffold!.files.push({ path: "rtl/led_pattern.sv", sha256: sha256("module led_pattern; endmodule\n"), provenance: "harness", role: "script" }, { path: "board.xdc", sha256: sha256("x"), provenance: "harness", role: "project" });
			const v = await validateScaffolded(ws, m);
			expect(v.valid).toBe(false);
			expect(v.violations.map(x => `${x.kind}:${x.path}`).sort()).toEqual(["constraints:board.xdc", "unexpected_file:rtl/led_pattern.sv"]);
			expect(v.violations[0]!.detail).toMatch(/never harness scaffolding/);
			expect(scaffoldRoleOf("rtl/led_pattern.sv")).toBeUndefined();
			expect(scaffoldRoleOf("scaffold/pending.mjs")).toBe("script");
			expect(scaffoldRoleOf("checks/pending.mjs")).toBe("script");
			expect(scaffoldRoleOf("checks/sim_core_tb.sv")).toBe("check");
		} finally { await rm(dir, { recursive: true, force: true }); }
	});

	it("rejects a harness-authored plan declaration and a model-authored script declaration", async () => {
		const { dir, runDir } = await fresh();
		try {
			await bootstrapRun({ runDir, planFile: fixture });
			const m = await manifestOf(runDir);
			m.scaffold!.files[0]!.provenance = "harness";
			m.scaffold!.files[1]!.provenance = "model";
			const v = await validateScaffolded(join(runDir, "workspace"), m);
			expect(v.violations.map(x => x.path).sort()).toEqual(["design/plan.json", "project.json"]);
		} finally { await rm(dir, { recursive: true, force: true }); }
	});

	it("refuses an invalid plan with the validator's messages and writes nothing", async () => {
		const { dir, runDir } = await fresh();
		try {
			const bad = JSON.parse(await readFile(fixture, "utf8")) as DesignPlan;
			bad.connections = bad.connections.filter(c => !("tie" in c.from));
			const badFile = join(dir, "bad-plan.json");
			await writeFile(badFile, JSON.stringify(bad));
			const r = await bootstrapRun({ runDir, planFile: badFile });
			expect(r.status).toBe("blocked");
			expect(r.issues.map(i => i.code)).toEqual(["no_driver"]);
			expect(await walk(join(runDir, "workspace"))).toEqual(["spec/SPEC.md", "spec/board-facts.json"].sort());
			expect((await manifestOf(runDir)).scaffold).toBeUndefined();
			expect(existsSync(join(runDir, "plan-state.json"))).toBe(false);
		} finally { await rm(dir, { recursive: true, force: true }); }
	});

	it("blocks without a plan, and a second bootstrap", async () => {
		const { dir, runDir } = await fresh();
		try {
			expect((await bootstrapRun({ runDir })).message).toMatch(/no design\/plan\.json/);
			expect((await bootstrapRun({ runDir, planFile: fixture })).status).toBe("bootstrapped");
			expect((await bootstrapRun({ runDir, planFile: fixture })).message).toMatch(/already bootstrapped/);
		} finally { await rm(dir, { recursive: true, force: true }); }
	});

	it("persists the plan state against the requirements hash", async () => {
		const { dir, runDir } = await fresh();
		try {
			await bootstrapRun({ runDir, planFile: fixture });
			const state = await readPlanState(runDir);
			const m = await manifestOf(runDir);
			expect(state!.requirementsHash).toBe(m.scaffold!.requirementsHash);
			expect(state!.plan.modules.map(x => x.name)).toContain("led_pattern");
			expect((await takeInventory(join(runDir, "workspace"))).files.length).toBe(11);
		} finally { await rm(dir, { recursive: true, force: true }); }
	});
});
