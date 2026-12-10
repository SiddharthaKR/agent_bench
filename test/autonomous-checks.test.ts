import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createRun } from "../src/autonomous/create-run.ts";
import { bootstrapRun } from "../src/autonomous/bootstrap.ts";
import { installChecks, verifyFreeze } from "../src/autonomous/checks.ts";
import { resolveIcarus } from "../src/autonomous/checker-contract.mjs";
import { findEvaluatorLeaks, sha256, takeInventory, validateCleanStart, validateScaffolded, type CleanStartManifest } from "../src/autonomous/clean-start.ts";
import { classifyRun, type RunSummary } from "../src/autonomous/labels.ts";
import { readPlanState } from "../src/autonomous/plan-state.ts";
import { prepareFactoryCandidate } from "../src/factory/candidate.ts";
import { protectedRefusal } from "../src/tools/edit_policy.ts";
import { resolveInWorkspace } from "../src/tools/paths.ts";
import { realExec } from "../src/tools/exec.ts";
import { createWorkflowRun } from "../src/workflow.ts";
import type { Workflow } from "../src/shared/api.ts";

const benchmarkDir = resolve(import.meta.dirname, "../examples/autonomous/led-pattern");
const evaluatorDir = join(benchmarkDir, "evaluator");
const reference = join(evaluatorDir, "reference-checker/sim_core_tb.sv");
const fixture = resolve(import.meta.dirname, "fixtures/autonomous/led-pattern-plan.json");
const tools = { node: "test", iverilog: "test", vivado: "test" };
const now = new Date("2026-01-01T00:00:00Z");
const icarusTools = resolveIcarus();
const icarus = spawnSync(icarusTools.iverilog, ["-V"], { encoding: "utf8" }).status === 0;
const manifestOf = async (runDir: string) => JSON.parse(await readFile(join(runDir, "manifest.json"), "utf8")) as CleanStartManifest;
const temps: string[] = [];
afterEach(async () => { for (const d of temps.splice(0)) await rm(d, { recursive: true, force: true }); });

async function bootstrapped(modelWrote = false) {
	const dir = await mkdtemp(join(tmpdir(), "auto-checks-"));
	temps.push(dir);
	const runDir = join(dir, "run");
	await createRun({ benchmarkDir, outDir: runDir, tools, now, model: { model: "test-model", server: null, temperature: null, note: "" } });
	const r = await bootstrapRun({ runDir, planFile: fixture });
	expect(r.status).toBe("bootstrapped");
	const ws = join(runDir, "workspace");
	if (modelWrote) { await mkdir(join(ws, "checks"), { recursive: true }); await cp(reference, join(ws, "checks/sim_core_tb.sv")); }
	return { dir, runDir, ws };
}
const scripted = { sim_core: reference };
const refusal = (tool: string, args: Record<string, unknown>, ctx: { workspace: string; protect?: string[]; factoryOutputs?: string[] }) => protectedRefusal(tool, args, ctx as never);

describe.skipIf(!icarus)("install and freeze the generated checks", () => {
	it("freezes a validated scripted checker: command replaced, provenance recorded, checks protected, labelled scripted", async () => {
		const { runDir, ws } = await bootstrapped();
		const before = JSON.parse(await readFile(join(ws, "project.json"), "utf8"));
		expect(before.commands.sim_core.run).toBe("node checks/pending.mjs sim_core A3");
		expect(JSON.parse(await readFile(join(ws, "workflow.json"), "utf8")).protect).not.toContain("checks/");
		const r = await installChecks({ runDir, evaluatorDir, checkerFiles: scripted });
		expect(r.status, r.message).toBe("frozen");
		expect(r.replaced).toEqual([
			{ gate: "sim_core", from: "node checks/pending.mjs sim_core A3", to: "node checks/sim_check.mjs sim_core" },
			{ gate: "divider_rate", from: "node checks/pending.mjs divider_rate A3", to: "node checks/fact_check.mjs divider_rate" },
			{ gate: "reset_synchronizer", from: "node checks/pending.mjs reset_synchronizer A3", to: "node checks/fact_check.mjs reset_synchronizer" },
		]);
		const project = JSON.parse(await readFile(join(ws, "project.json"), "utf8"));
		expect(project.commands.sim_core.run).toBe("node checks/sim_check.mjs sim_core");
		expect(project.commands.reset_synchronizer.run).toBe("node checks/fact_check.mjs reset_synchronizer");
		expect(project.commands.synth.run).toBe("node checks/pending.mjs synth A5");
		expect(JSON.parse(await readFile(join(ws, "workflow.json"), "utf8")).protect).toContain("checks/");
		const m = await manifestOf(runDir);
		expect(m.scaffold!.placeholders.map(p => p.name)).not.toContain("sim_core");
		const rec = m.scaffold!.checks!;
		expect(rec).toMatchObject({ version: 1, authoredBy: { provenance: "scripted", model: null }, protect: ["checks/"], validation: [{ gate: "sim_core", variants: 14, detected: 14 }, { gate: "divider_rate", variants: 1, detected: 1 }, { gate: "reset_synchronizer", variants: 3, detected: 3 }] });
		expect(rec.files.map(f => f.path)).toEqual(["checks/checker_contract.mjs", "checks/compile.json", "checks/compile.mjs", "checks/divider_rate.check.json", "checks/fact_check.mjs", "checks/pending.mjs", "checks/reset_synchronizer.check.json", "checks/sim_check.mjs", "checks/sim_core.check.json", "checks/sim_core_tb.sv"]);
		expect(m.scaffold!.files.find(f => f.path === "checks/sim_core_tb.sv")).toMatchObject({ provenance: "scripted", role: "check", sha256: sha256(await readFile(reference)) });
		const v = await validateScaffolded(ws, m);
		expect(v.violations).toEqual([]);
		expect(v.authorship).toEqual({ model: 0, script: 2, harness: 13 });
		// A scripted checker can never produce an autonomous label.
		const base: RunSummary = { mode: "clean_start", startValid: true, termination: "completed", interventions: 0, authorship: { model: 3, script: v.authorship.script, human: 0 }, requiredGates: [], gates: [], finalRevision: "r", rebuildVerified: true, artifactsFresh: true };
		expect(classifyRun(base).label).toBe("scripted_control");
		expect((await verifyFreeze(ws, m)).problems).toEqual([]);
		// The validation report sits next to the manifest, outside the workspace, and the evidence is bound to the plan contract.
		expect(JSON.parse(await readFile(join(runDir, "checks-validation.json"), "utf8")).reports[0].ok).toBe(true);
		expect((await readPlanState(runDir))!.evidence).toEqual([
			expect.objectContaining({ id: "checker:sim_core", status: "passed", modules: ["led_pattern"] }),
			expect.objectContaining({ id: "checker:divider_rate", status: "passed", requirements: ["TOP.STEP-RATE"] }),
			expect.objectContaining({ id: "checker:reset_synchronizer", status: "passed", requirements: ["TOP.RESET-SYNCHRONIZER"] }),
		]);
	}, 120_000);

	it("records model provenance when the author step wrote the bench in the workspace", async () => {
		const { runDir, ws } = await bootstrapped(true);
		const r = await installChecks({ runDir, evaluatorDir });
		expect(r.status, r.message).toBe("frozen");
		const m = await manifestOf(runDir);
		expect(m.scaffold!.checks!.authoredBy).toEqual({ provenance: "model", model: "test-model" });
		expect((await validateScaffolded(ws, m)).authorship).toEqual({ model: 1, script: 1, harness: 13 });
	}, 120_000);

	it("rejects a vacuous checker and leaves the workspace and manifest untouched", async () => {
		const { runDir, ws } = await bootstrapped();
		const vacuous = join(runDir, "vacuous.sv");
		await writeFile(vacuous, `module sim_core_tb;\n initial begin\n $display("CHECK CORE.WRAP PASS evals=100");\n $display("TB_DONE checks=100 fails=0 cycles=100");\n $finish;\n end\nendmodule\n`);
		const inventory = await takeInventory(ws);
		const r = await installChecks({ runDir, evaluatorDir, checkerFiles: { sim_core: vacuous } });
		expect(r.status).toBe("rejected");
		expect(r.message).toMatch(/REJECTED/);
		expect(r.message).toMatch(/no failure path/);
		expect((await takeInventory(ws)).files).toEqual(inventory.files);
		expect((await manifestOf(runDir)).scaffold!.checks).toBeUndefined();
		expect(JSON.parse(await readFile(join(ws, "project.json"), "utf8")).commands.sim_core.run).toContain("pending");
	}, 120_000);

	it("blocks without a bench, with a stray file in checks/, with both sources, and on a second install", async () => {
		const a = await bootstrapped();
		expect((await installChecks({ runDir: a.runDir, evaluatorDir })).message).toMatch(/was not written/);
		await mkdir(join(a.ws, "checks"), { recursive: true });
		await writeFile(join(a.ws, "checks/extra.sv"), "module x; endmodule\n");
		expect((await installChecks({ runDir: a.runDir, evaluatorDir, checkerFiles: scripted })).message).toMatch(/Unexpected files in checks\/: checks\/extra\.sv/);
		const b = await bootstrapped(true);
		expect((await installChecks({ runDir: b.runDir, evaluatorDir, checkerFiles: scripted })).message).toMatch(/already exists in the workspace/);
		expect((await installChecks({ runDir: b.runDir, evaluatorDir })).status).toBe("frozen");
		expect((await installChecks({ runDir: b.runDir, evaluatorDir })).message).toMatch(/already frozen/);
	}, 120_000);

	it("a changed checks hash invalidates the freeze, and the gate itself refuses a changed bench", async () => {
		const { runDir, ws } = await bootstrapped();
		await installChecks({ runDir, evaluatorDir, checkerFiles: scripted });
		const m = await manifestOf(runDir);
		const bench = join(ws, "checks/sim_core_tb.sv");
		const original = await readFile(bench, "utf8");
		await writeFile(bench, original.replace("CORE.WRAP", "CORE.WRAP "));
		const broken = await verifyFreeze(ws, m);
		expect(broken.frozen).toBe(false);
		expect(broken.problems).toEqual(["checks/sim_core_tb.sv changed since the freeze."]);
		expect((await validateScaffolded(ws, m)).violations.map(x => `${x.kind}:${x.path}`)).toEqual(["modified_input:checks/sim_core_tb.sv"]);
		const run = spawnSync(process.execPath, ["checks/sim_check.mjs", "sim_core"], { cwd: ws, encoding: "utf8" });
		expect(run.status).toBe(1);
		expect(run.stderr).toMatch(/FROZEN CHECK MODIFIED: checks\/sim_core_tb\.sv/);
		await writeFile(bench, original);
		expect((await verifyFreeze(ws, m)).frozen).toBe(true);
		// A new file, a swapped command and a dropped protection entry each break the freeze.
		await writeFile(join(ws, "checks/extra_tb.sv"), "module e; endmodule\n");
		expect((await verifyFreeze(ws, m)).problems).toEqual(["checks/extra_tb.sv is not part of the frozen set."]);
		await rm(join(ws, "checks/extra_tb.sv"));
		// A file in a subfolder of checks/ is part of the folder too.
		await mkdir(join(ws, "checks/sub/deeper"), { recursive: true });
		await writeFile(join(ws, "checks/sub/deeper/hidden.mjs"), "export {};\n");
		expect((await verifyFreeze(ws, m)).problems).toEqual(["checks/sub/deeper/hidden.mjs is not part of the frozen set."]);
		await rm(join(ws, "checks/sub"), { recursive: true });
		const project = JSON.parse(await readFile(join(ws, "project.json"), "utf8"));
		project.commands.sim_core.run = "node checks/pending.mjs sim_core A3";
		await writeFile(join(ws, "project.json"), JSON.stringify(project));
		expect((await verifyFreeze(ws, m)).problems.join()).toMatch(/Command sim_core no longer runs the frozen checker/);
		const wf = JSON.parse(await readFile(join(ws, "workflow.json"), "utf8"));
		wf.protect = wf.protect.filter((p: string) => p !== "checks/");
		await writeFile(join(ws, "workflow.json"), JSON.stringify(wf));
		expect((await verifyFreeze(ws, m)).problems.join()).toMatch(/no longer protects checks\//);
	}, 120_000);

	it("the RTL worker cannot write into checks/: refused by protection, and not an output of any generation step", async () => {
		const { runDir, ws } = await bootstrapped();
		const workflow = () => readFile(join(ws, "workflow.json"), "utf8").then(t => JSON.parse(t) as Workflow);
		// Before the freeze the folder is not on the protect list; the factory still reserves it.
		expect(refusal("write_file", { path: "checks/sim_core_tb.sv" }, { workspace: ws, protect: (await workflow()).protect })).toBeUndefined();
		// A bare directory name protects only a file of that name, which is why the freeze adds "checks/".
		expect(refusal("write_file", { path: "checks/sim_core_tb.sv" }, { workspace: ws, protect: ["checks"] })).toBeUndefined();
		await installChecks({ runDir, evaluatorDir, checkerFiles: scripted });
		const wf = await workflow();
		for (const path of ["checks/sim_core_tb.sv", "checks/sim_check.mjs", "checks/new_tb.sv", "checks/sim_core.check.json", "project.json", "workflow.json", "spec/SPEC.md", "design/plan.json"]) {
			for (const tool of ["write_file", "replace_lines"]) expect(refusal(tool, { path }, { workspace: ws, protect: wf.protect }), `${tool} ${path}`).toMatch(/is given and must not be changed/);
		}
		expect(refusal("write_file", { path: "rtl/led_pattern.sv" }, { workspace: ws, protect: wf.protect })).toBeUndefined();
		const candidate = (await prepareFactoryCandidate(ws, join(runDir, "factory-runs"), "t1", wf))!;
		for (const step of wf.steps.filter(s => s.type === "agent")) expect(candidate.workerOutputs(step as never).every(f => !f.startsWith("checks/")), step.id).toBe(true);
		expect(refusal("write_file", { path: "checks/sim_core_tb.sv" }, { workspace: ws, factoryOutputs: candidate.workerOutputs(wf.steps[1] as never) })).toMatch(/undeclared output/);
	}, 120_000);

	it("runs the frozen checker against the solver's RTL: correct design passes, wrong design fails, no design is reported", async () => {
		const { runDir, ws } = await bootstrapped();
		await installChecks({ runDir, evaluatorDir, checkerFiles: scripted });
		const drive = () => spawnSync(process.execPath, ["checks/sim_check.mjs", "sim_core"], { cwd: ws, encoding: "utf8" });
		expect(drive().stderr).toMatch(/design files missing: rtl\/led_pattern\.sv/);
		await mkdir(join(ws, "rtl"), { recursive: true });
		await cp(join(evaluatorDir, "control/led_pattern.sv"), join(ws, "rtl/led_pattern.sv"));
		const ok = drive();
		expect(ok.status, ok.stdout + ok.stderr).toBe(0);
		expect(ok.stdout).toMatch(/SIM_CHECK ok gate=sim_core checks=\d+ cycles=\d+/);
		await cp(join(evaluatorDir, "variants/wr-skips-first.sv"), join(ws, "rtl/led_pattern.sv"));
		const bad = drive();
		expect(bad.status).toBe(1);
		expect(bad.stdout).toMatch(/^CHECK CORE\.WRAP FAIL evals=\d+/m);
		expect(bad.stdout).toMatch(/ERROR: Requirement CORE\.WRAP FAILED/);
	}, 120_000);
});

describe("evaluator material stays out of run workspaces", () => {
	it("the benchmark lists no evaluator input and a created run holds none of its files", async () => {
		const benchmark = JSON.parse(await readFile(join(benchmarkDir, "benchmark.json"), "utf8")) as { allowedInputs: { from: string; to: string }[] };
		for (const i of benchmark.allowedInputs) expect(i.from).not.toMatch(/evaluator/i);
		const dir = await mkdtemp(join(tmpdir(), "auto-eval-")); temps.push(dir);
		const run = await createRun({ benchmarkDir, outDir: join(dir, "run"), tools, now });
		expect(run.valid).toBe(true);
		expect((await takeInventory(run.workspace)).files.map(f => f.path)).toEqual(["spec/SPEC.md", "spec/board-facts.json"]);
		expect(await findEvaluatorLeaks(run.workspace, evaluatorDir)).toEqual([]);
		expect(JSON.stringify(run.manifest)).not.toMatch(/evaluator|variants|control\//);
	});

	it("bootstrap and the freeze copy nothing from the evaluator folder", async () => {
		if (!icarus) return;
		const { runDir, ws } = await bootstrapped();
		expect(await findEvaluatorLeaks(ws, evaluatorDir)).toEqual([]);
		await installChecks({ runDir, evaluatorDir, checkerFiles: scripted });
		// The scripted reference checker is evaluator material that was deliberately supplied; its copy in checks/ is the one
		// declared exception, and the manifest labels it scripted. Nothing else matches.
		expect((await findEvaluatorLeaks(ws, evaluatorDir)).map(v => v.path)).toEqual(["checks/sim_core_tb.sv"]);
		expect(JSON.stringify(await readFile(join(runDir, "manifest.json"), "utf8"))).not.toMatch(/wrong-variant|variants\.json|control\/led_pattern/);
		for (const f of (await takeInventory(ws)).files) expect(await readFile(join(ws, f.path), "utf8"), f.path).not.toMatch(/WRONG VARIANT|EVALUATOR CONTROL/);
	}, 120_000);

	it("flags evaluator content planted in a workspace, even renamed", async () => {
		const dir = await mkdtemp(join(tmpdir(), "auto-eval-")); temps.push(dir);
		const run = await createRun({ benchmarkDir, outDir: join(dir, "run"), tools, now });
		await mkdir(join(run.workspace, "rtl"), { recursive: true });
		await cp(join(evaluatorDir, "control/led_pattern.sv"), join(run.workspace, "rtl/led_pattern.sv"));
		await cp(join(evaluatorDir, "variants/wo-inverted.sv"), join(run.workspace, "notes.txt"));
		await mkdir(join(run.workspace, "eval"), { recursive: true });
		await cp(join(evaluatorDir, "variants.json"), join(run.workspace, "eval/answers.json"));
		const allowed = run.manifest.inventory.map(i => ({ to: i.path, sha256: i.sha256 }));
		const start = await validateCleanStart(run.workspace, allowed);
		expect(start.valid).toBe(false);
		expect(start.violations.map(v => `${v.kind}:${v.path}`).sort()).toEqual(["rtl:rtl/led_pattern.sv", "unexpected_file:eval/answers.json", "unexpected_file:notes.txt"]);
		const leaks = await findEvaluatorLeaks(run.workspace, evaluatorDir);
		expect(leaks.map(v => `${v.kind}:${v.path}`).sort()).toEqual(["evaluator_leak:eval/answers.json", "evaluator_leak:notes.txt", "evaluator_leak:rtl/led_pattern.sv"]);
		expect(leaks[0]!.detail).toMatch(/never given to a solver/);
	});

	it("a workspace tool cannot address the evaluator folder: paths outside the workspace resolve to an error", async () => {
		const dir = await mkdtemp(join(tmpdir(), "auto-eval-")); temps.push(dir);
		const run = await createRun({ benchmarkDir, outDir: join(dir, "run"), tools, now });
		for (const p of [join(evaluatorDir, "control/led_pattern.sv"), "../../../examples/autonomous/led-pattern/evaluator/control/led_pattern.sv", "../manifest.json"]) {
			const r = resolveInWorkspace(run.workspace, p);
			expect(r.ok, p).toBe(false);
		}
		expect(dirname(run.workspace)).not.toBe(evaluatorDir);
	});
});

describe.skipIf(!icarus)("integrated factory run (scripted solver, no model)", () => {
	const sources: Record<string, [string, string]> = {
		gen_sim_ibufds: ["sim/ibufds_model.sv", "module IBUFDS(input I, input IB, output O);\n\tassign O = I;\nendmodule\n"],
		gen_reset_sync: ["rtl/reset_sync.sv", "module reset_sync(input clk, input arst_in, output rst_out);\n\treg [1:0] s = 2'b00;\n\talways @(posedge clk or posedge arst_in) if (arst_in) s <= 2'b11; else s <= {s[0], 1'b0};\n\tassign rst_out = s[1];\nendmodule\n"],
		gen_kcu116_led_pattern: ["rtl/kcu116_led_pattern.sv", "module kcu116_led_pattern(input clk_p, input clk_n, input reset_sw, output [3:0] leds);\n\twire clk, rst;\n\tIBUFDS u_ibufds(.I(clk_p), .IB(clk_n), .O(clk));\n\treset_sync u_sync(.clk(clk), .arst_in(reset_sw), .rst_out(rst));\n\tled_pattern #(.DIVIDER(150000000)) u_core(.clk(clk), .rst(rst), .en(1'b1), .leds(leds));\nendmodule\n"],
	};
	async function drive(variant: "control" | "wrong", freeze: boolean) {
		const { runDir, ws } = await bootstrapped();
		if (freeze) expect((await installChecks({ runDir, evaluatorDir, checkerFiles: scripted })).status).toBe("frozen");
		const workflow = JSON.parse(await readFile(join(ws, "workflow.json"), "utf8")) as Workflow;
		const candidate = (await prepareFactoryCandidate(ws, join(runDir, "factory-runs"), "int", workflow))!;
		const solver = variant === "control" ? join(evaluatorDir, "control/led_pattern.sv") : join(evaluatorDir, "variants/ds-off-by-one.sv");
		const agentCalls: string[] = [];
		const run = createWorkflowRun("int", workflow, "", {
			...candidate, exec: realExec, knownServers: ["a"], defaultServer: "a",
			runAgent: async (step) => {
				agentCalls.push(step.id);
				const [out] = candidate.workerOutputs(step);
				const file = join(candidate.workspace, out!);
				await mkdir(dirname(file), { recursive: true });
				await writeFile(file, step.id === "gen_led_pattern" ? await readFile(solver, "utf8") : sources[step.id]![1]);
				return { ok: true, text: "Scripted solver wrote it", server: "a", model: "scripted" };
			},
		});
		const done = new Promise<void>(res => run.subscribe(e => { if (e.type === "state") { if (e.state.status === "paused") queueMicrotask(() => run.resume()); if (["done", "failed", "stopped"].includes(e.state.status)) res(); } }));
		run.start();
		await done;
		return { run, agentCalls };
	}

	it("without the freeze the run stops blocked at the pending simulation gate, with no retry loop", async () => {
		const { run, agentCalls } = await drive("control", false);
		expect(run.state.status).toBe("failed");
		expect(run.state.blocked).toMatchObject({ stepId: "sim_core", phase: "A3" });
		expect(run.state.steps.find(s => s.stepId === "compile")!.status).toBe("passed");
		expect(run.state.steps.find(s => s.stepId === "sim_core")!.status).toBe("failed");
		expect(agentCalls).toEqual(["gen_sim_ibufds", "gen_led_pattern", "gen_reset_sync", "gen_kcu116_led_pattern"]);
		expect(run.state.round).toBe(1);
	}, 120_000);

	it("after the freeze the frozen checks pass the correct design and the run then blocks at the first pending A5 gate", async () => {
		const { run, agentCalls } = await drive("control", true);
		const text = (id: string) => run.state.steps.find(s => s.stepId === id)!;
		expect(text("sim_core").status, text("sim_core").text).toBe("passed");
		expect(text("sim_core").text).toMatch(/SIM_CHECK ok gate=sim_core/);
		for (const id of ["divider_rate", "reset_synchronizer"]) expect(text(id).status, text(id).text).toBe("passed");
		expect(text("divider_rate").text).toMatch(/FACT_CHECK ok check=divider_rate/);
		expect(run.state.blocked).toMatchObject({ stepId: "synth", phase: "A5" });
		expect(run.state.status).toBe("failed");
		expect(agentCalls.length).toBe(4);
		expect(run.state.verifiedCandidate).toBeUndefined();
	}, 120_000);

	it("a wrong design is not blocked: the frozen checker fails it and the generators are retried", async () => {
		const { run, agentCalls } = await drive("wrong", true);
		expect(run.state.blocked).toBeUndefined();
		expect(run.state.status).toBe("failed");
		expect(agentCalls.length).toBeGreaterThan(4);
		expect(run.state.steps.find(s => s.stepId === "sim_core")!.text).toMatch(/CHECK CORE\.DIVIDER-STEP FAIL/);
	}, 180_000);
});
