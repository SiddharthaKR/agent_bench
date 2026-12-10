import { describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { analyzeBenchmark } from "../src/autonomous/analyze.ts";
import { dependencyOrder, planHash, requirementsContext, validatePlan, validatePlanShape, type DesignPlan } from "../src/autonomous/plan.ts";
import { applyChange, createPlanState, invalidate, readPlanState, recordEvidence, renderInvalidation, writePlanState } from "../src/autonomous/plan-state.ts";
import type { RequirementsDoc } from "../src/autonomous/requirements.ts";
import { parseRequirements } from "../src/autonomous/requirements.ts";
import { VARIANTS } from "./fixtures/autonomous/led-pattern-plan-variants.ts";

const benchmarkDir = resolve(import.meta.dirname, "../examples/autonomous/led-pattern");
const fixtureFile = resolve(import.meta.dirname, "fixtures/autonomous/led-pattern-plan.json");
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
const load = async () => clone(JSON.parse(await readFile(fixtureFile, "utf8")) as DesignPlan);
const analysis = () => analyzeBenchmark(benchmarkDir);
const GATES = ["sim_core", "synth", "impl", "timing", "bitstream"];

async function reparse(edit: (doc: RequirementsDoc) => void) {
	const a = await analysis();
	const doc = clone(a.parsed!.doc);
	edit(doc);
	const spec = (await readFile(join(benchmarkDir, "SPEC.md"), "utf8")).replace(/```requirements\r?\n[\s\S]*?\r?\n```/, () => "```requirements\n" + JSON.stringify(doc) + "\n```");
	const parsed = parseRequirements(spec, GATES);
	if (parsed.status !== "parsed") throw new Error(JSON.stringify(parsed));
	return parsed;
}

describe("design plan validator", () => {
	it("accepts the hand-written led-pattern fixture and keeps it in step with the specification", async () => {
		const a = await analysis();
		const plan = await load();
		expect(validatePlanShape(plan)).toEqual([]);
		const r = validatePlan(plan, { parsed: a.parsed!, status: a.status });
		expect(r.errors, "if this fails after a spec edit, regenerate the fixture hashes").toEqual([]);
		expect(r.warnings).toEqual([]);
		expect(plan.requirementsHash).toBe(a.parsed!.requirementsHash);
		expect(plan.context).toEqual(requirementsContext(a.parsed!.doc));
	});

	it("contains no RTL, testbench or constraint text", async () => {
		const text = await readFile(fixtureFile, "utf8");
		expect(text).not.toMatch(/\balways\b|\bassign\b|\bendmodule\b|set_property|PACKAGE_PIN/);
	});

	for (const v of VARIANTS) {
		it(`rejects: ${v.name}`, async () => {
			const a = await analysis();
			const plan = await load();
			v.mutate(plan);
			const r = validatePlan(plan, { parsed: a.parsed!, status: a.status });
			expect(r.ok).toBe(false);
			const hit = r.errors.filter(e => e.code === v.expect);
			expect(hit.length, `${v.expect} missing from: ${r.errors.map(e => e.code + " " + e.message).join(" | ")}`).toBeGreaterThan(0);
			expect(hit.map(h => h.message).join("\n")).toContain(v.messageIncludes);
		});
	}

	it("covers every rule the plan names", () => {
		const covered = new Set(VARIANTS.map(v => v.expect));
		for (const code of ["dependency_cycle", "no_driver", "multiple_drivers", "width_conflict", "reset_inconsistent", "unplanned_crossing", "unresolved_module", "top_port_mismatch", "top_pin_mismatch", "untraced_requirement", "sim_only_in_synthesis"]) expect(covered, code).toContain(code);
	});

	it("rejects a malformed plan before running semantic rules", () => {
		const issues = validatePlanShape({ schema: 1, modules: [{ name: "a" }] });
		expect(issues.length).toBeGreaterThan(3);
		expect(issues.every(i => i.code === "schema")).toBe(true);
		expect(validatePlanShape("nope")[0]!.message).toMatch(/JSON object/);
	});

	it("reports a missing simulation model for a primitive in a simulated file as a warning", async () => {
		const a = await analysis();
		const plan = await load();
		delete plan.vendor[0]!.simModel;
		plan.sources.simulation = plan.sources.simulation.filter(f => !f.startsWith("sim/"));
		const r = validatePlan(plan, { parsed: a.parsed!, status: a.status });
		expect(r.ok).toBe(true);
		expect(r.warnings.map(w => w.code)).toEqual(["vendor_no_sim_model"]);
	});

	it("rejects a plan when the requirements are blocked", async () => {
		const a = await analysis();
		const r = validatePlan(await load(), { parsed: a.parsed!, status: "blocked" });
		expect(r.errors.map(e => e.code)).toContain("requirements_not_ready");
	});

	it("rolls the resource budget up the hierarchy against the requirement limit", async () => {
		const parsed = await reparse(d => { d.resourceLimits = { ff: 41 }; });
		const plan = await load();
		plan.requirementsHash = parsed.requirementsHash;
		const r = validatePlan(plan, { parsed, status: "ready" });
		expect(r.errors.filter(e => e.code === "budget_exceeded").map(e => e.message)).toEqual(["Planned FF budget 42 (summed over the hierarchy under kcu116_led_pattern) exceeds the requirement limit 41."]);
	});

	it("orders modules leaves first for generation", async () => {
		const order = dependencyOrder(await load());
		expect(order.indexOf("led_pattern")).toBeLessThan(order.indexOf("kcu116_led_pattern"));
		expect(order.indexOf("reset_sync")).toBeLessThan(order.indexOf("kcu116_led_pattern"));
		expect(order.at(-1)).toBe("kcu116_led_pattern");
	});
});

describe("invalidation", () => {
	function seeded() {
		const state = createPlanState(clone(requireSync()));
		return state;
	}
	let cached: DesignPlan | undefined;
	function requireSync(): DesignPlan { return cached!; }

	async function withState() {
		cached = await load();
		const state = seeded();
		recordEvidence(state, { id: "core-sim", check: "sim_core", modules: ["led_pattern"], requirements: ["CORE.WRAP"], passed: true });
		recordEvidence(state, { id: "sync-sim", check: "reset_synchronizer", modules: ["reset_sync"], requirements: ["TOP.RESET-SYNCHRONIZER"], passed: true });
		recordEvidence(state, { id: "top-synth", check: "synth", modules: ["kcu116_led_pattern", "led_pattern", "reset_sync"], requirements: ["TOP.TARGET-PART"], passed: true });
		return state;
	}

	it("a changed port invalidates the module, its parent and the evidence bound to them; unrelated modules stay valid", async () => {
		const state = await withState();
		const next = clone(state.plan);
		next.modules.find(m => m.name === "led_pattern")!.ports.find(p => p.name === "leds")!.width = 8;
		const r = invalidate(state.plan, { plan: next }, state.evidence);
		expect(r.invalidated.map(x => x.module)).toEqual(["led_pattern"]);
		expect(r.invalidated[0]!.reason).toBe("port leds width 4 -> 8");
		expect(r.consumers.map(x => x.module)).toEqual(["kcu116_led_pattern"]);
		expect(r.evidence.map(e => e.id).sort()).toEqual(["core-sim", "top-synth"]);
		expect(r.valid).toEqual(["reset_sync"]);
	});

	it("a changed port invalidates a sibling wired to it", async () => {
		const state = await withState();
		const next = clone(state.plan);
		next.modules.find(m => m.name === "reset_sync")!.ports.find(p => p.name === "rst_out")!.width = 2;
		const r = invalidate(state.plan, { plan: next }, state.evidence);
		expect(r.invalidated.map(x => x.module)).toEqual(["reset_sync"]);
		expect(r.consumers.map(x => x.module).sort()).toEqual(["kcu116_led_pattern", "led_pattern"]);
		expect(r.evidence.map(e => e.id).sort()).toEqual(["core-sim", "sync-sim", "top-synth"]);
		expect(r.valid).toEqual([]);
	});

	it("an internal obligation change invalidates the module and its evidence but not its consumers", async () => {
		const state = await withState();
		const next = clone(state.plan);
		next.modules.find(m => m.name === "led_pattern")!.contract.obligations[0]!.text = "changed";
		const r = invalidate(state.plan, { plan: next }, state.evidence);
		expect(r.invalidated.map(x => x.module)).toEqual(["led_pattern"]);
		expect(r.consumers).toEqual([]);
		expect(r.evidence.map(e => e.id).sort()).toEqual(["core-sim", "top-synth"]);
		expect(r.valid).toEqual(["kcu116_led_pattern", "reset_sync"]);
	});

	it("a changed requirement invalidates the modules traced to it and evidence bound to the requirement", async () => {
		const state = await withState();
		const parsed = await reparse(d => { d.requirements.find(r => r.title === "wrap")!.statement = "The step after idx 3 is idx 0 and stays there for DIVIDER edges."; });
		const r = invalidate(state.plan, { requirements: parsed }, state.evidence);
		expect(r.changedRequirements).toEqual([{ id: "CORE.WRAP", change: "changed" }]);
		expect(r.invalidated.map(x => x.module)).toEqual(["led_pattern"]);
		expect(r.evidence.map(e => e.id).sort()).toEqual(["core-sim", "top-synth"]);
		expect(r.valid).toEqual(["kcu116_led_pattern", "reset_sync"]);
		expect(renderInvalidation(r)).toContain("INVALID   led_pattern: requirement CORE.WRAP changed");
	});

	it("a changed requirement port reaches the top module and the core modules that declare it", async () => {
		const state = await withState();
		const parsed = await reparse(d => { for (const p of d.ports) if (p.scope === "core" && p.name === "leds") p.width = 8; });
		const r = invalidate(state.plan, { requirements: parsed }, state.evidence);
		expect(r.contextChanged).toEqual(["port core:leds"]);
		expect(r.invalidated.map(x => x.module)).toEqual(["led_pattern"]);
		expect(r.consumers.map(x => x.module)).toEqual(["kcu116_led_pattern"]);
		expect(r.valid).toEqual(["reset_sync"]);
	});

	it("a changed clock invalidates everything and all evidence", async () => {
		const state = await withState();
		const parsed = await reparse(d => { d.clocks[0]!.periodFact = "clk_period_ns2"; });
		const r = invalidate(state.plan, { requirements: parsed }, state.evidence);
		expect(r.invalidated.map(x => x.module).sort()).toEqual(["kcu116_led_pattern", "led_pattern", "reset_sync"]);
		expect(r.evidence).toHaveLength(3);
		expect(r.valid).toEqual([]);
	});

	it("flags a new requirement as untraced and an unchanged specification as invalidating nothing", async () => {
		const state = await withState();
		const a = await analysis();
		const quiet = invalidate(state.plan, { requirements: a.parsed! }, state.evidence);
		expect(quiet.invalidated).toEqual([]);
		expect(quiet.evidence).toEqual([]);
		expect(quiet.valid).toHaveLength(3);
		const parsed = await reparse(d => { d.requirements.push({ section: "core", title: "saturate", kind: "behavior", statement: "New.", acceptance: { gate: "sim_core" } }); });
		expect(invalidate(state.plan, { requirements: parsed }, state.evidence).untraced).toEqual(["CORE.SATURATE"]);
	});

	it("marks evidence stale, keeps the pending list and survives a save and load", async () => {
		const state = await withState();
		const next = clone(state.plan);
		next.modules.find(m => m.name === "led_pattern")!.ports.find(p => p.name === "leds")!.width = 8;
		applyChange(state, { plan: next });
		expect(state.evidence.find(e => e.id === "sync-sim")!.status).toBe("passed");
		expect(state.evidence.find(e => e.id === "core-sim")).toMatchObject({ status: "stale", staleReason: expect.stringContaining("led_pattern") });
		expect(state.planHash).toBe(planHash(next));
		const dir = await mkdtemp(join(tmpdir(), "plan-state-"));
		try {
			await writePlanState(dir, state);
			const back = await readPlanState(dir);
			expect(back!.pending.invalidated.map(x => x.module)).toEqual(["led_pattern"]);
			expect(back!.evidence.filter(e => e.status === "stale").map(e => e.id).sort()).toEqual(["core-sim", "top-synth"]);
			expect(await readPlanState(join(dir, "none"))).toBeUndefined();
		} finally { await rm(dir, { recursive: true, force: true }); }
	});
});
