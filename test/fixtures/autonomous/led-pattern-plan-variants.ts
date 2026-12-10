// VALIDATOR FIXTURE ONLY. These are deliberately broken copies of led-pattern-plan.json, one per validator rule.
// Never copy the plan or any of these variants into a run workspace: a plan a model did not write makes the run a scripted control.
import type { DesignPlan } from "../../../src/autonomous/plan.ts";

export interface Variant { name: string; expect: string; messageIncludes: string; mutate: (p: DesignPlan) => void }
const mod = (p: DesignPlan, name: string) => p.modules.find(m => m.name === name)!;

export const VARIANTS: Variant[] = [
	{ name: "cycle", expect: "dependency_cycle", messageIncludes: "led_pattern -> reset_sync -> led_pattern", mutate: p => {
		p.instances.push({ parent: "reset_sync", name: "u_loop", module: "led_pattern" }, { parent: "led_pattern", name: "u_back", module: "reset_sync" });
	} },
	{ name: "missing driver", expect: "no_driver", messageIncludes: "u_core.en in kcu116_led_pattern has no driver", mutate: p => {
		p.connections = p.connections.filter(c => !("tie" in c.from));
	} },
	{ name: "multiple drivers", expect: "multiple_drivers", messageIncludes: "u_core.en in kcu116_led_pattern has 2 drivers", mutate: p => {
		p.connections.push({ parent: "kcu116_led_pattern", from: { tie: "1'b0" }, to: { instance: "u_core", port: "en" } });
	} },
	{ name: "width conflict", expect: "width_conflict", messageIncludes: "u_core.leds is 8 bits but kcu116_led_pattern.leds is 4", mutate: p => {
		mod(p, "led_pattern").ports.find(x => x.name === "leds")!.width = 8;
	} },
	{ name: "reset polarity", expect: "reset_inconsistent", messageIncludes: "Domain board_clk mixes reset conventions: led_pattern.rst is active low sync", mutate: p => {
		mod(p, "led_pattern").ports.find(x => x.name === "rst")!.reset = { polarity: "low", style: "sync" };
	} },
	{ name: "reset style", expect: "reset_inconsistent", messageIncludes: "reset_sync.rst_out is active high async", mutate: p => {
		mod(p, "reset_sync").ports.find(x => x.name === "rst_out")!.reset = { polarity: "high", style: "async" };
	} },
	{ name: "direct crossing", expect: "unplanned_crossing", messageIncludes: "reset_sw (domain async_in) drives u_core.rst (domain board_clk)", mutate: p => {
		const c = p.connections.find(x => "instance" in x.to && x.to.instance === "u_core" && x.to.port === "rst")!;
		c.from = { port: "reset_sw" };
	} },
	{ name: "undeclared synchronizer", expect: "unplanned_crossing", messageIncludes: "Module reset_sync has ports in domains async_in and board_clk but no declared crossing", mutate: p => { p.crossings = []; } },
	{ name: "bad crossing", expect: "crossing_invalid", messageIncludes: "but its ports are in domains board_clk", mutate: p => { p.crossings[0]!.module = "led_pattern"; } },
	{ name: "unknown module", expect: "unresolved_module", messageIncludes: "Instance kcu116_led_pattern.u_ibufds is of module IBUFDS, which is neither a planned module nor a declared vendor primitive", mutate: p => {
		p.vendor = [];
	} },
	{ name: "top port missing", expect: "top_port_mismatch", messageIncludes: "Top port reset_sw is required by the requirements", mutate: p => {
		const t = mod(p, "kcu116_led_pattern"); t.ports = t.ports.filter(x => x.name !== "reset_sw");
	} },
	{ name: "extra top port", expect: "top_port_mismatch", messageIncludes: "Top port debug is not in the requirements", mutate: p => {
		mod(p, "kcu116_led_pattern").ports.push({ name: "debug", direction: "output", width: 1, domain: "board_clk" });
	} },
	{ name: "wrong pin", expect: "top_pin_mismatch", messageIncludes: "uses pins [led0_pin, led1_pin, led2_pin, led2_pin]", mutate: p => {
		mod(p, "kcu116_led_pattern").ports.find(x => x.name === "leds")!.pins = ["led0_pin", "led1_pin", "led2_pin", "led2_pin"];
	} },
	{ name: "untraced requirement", expect: "untraced_requirement", messageIncludes: "Mandatory requirement CORE.WRAP is not traced to any module or check", mutate: p => {
		p.traceability = p.traceability.filter(t => t.requirement !== "CORE.WRAP");
	} },
	{ name: "trace without acceptance check", expect: "acceptance_not_traced", messageIncludes: "CORE.WRAP is accepted by gate:sim_core", mutate: p => {
		p.traceability.find(t => t.requirement === "CORE.WRAP")!.checks = [{ gate: "synth" }];
	} },
	{ name: "sim model in synthesis", expect: "sim_only_in_synthesis", messageIncludes: "sim/ibufds_model.sv is a simulation-only file", mutate: p => { p.sources.synthesis.push("sim/ibufds_model.sv"); } },
	{ name: "sim-model module in synthesis", expect: "sim_only_in_synthesis", messageIncludes: "sim/ref_model.sv", mutate: p => {
		p.modules.push({ name: "ref_model", file: "sim/ref_model.sv", owner: "worker-core", role: "sim-model", ports: [], contract: { obligations: [] } });
		p.sources.synthesis.push("sim/ref_model.sv");
	} },
	{ name: "synthesis set incomplete", expect: "source_set_incomplete", messageIncludes: "core module reset_sync (rtl/reset_sync.sv) is missing from the synthesis source set", mutate: p => {
		p.sources.synthesis = p.sources.synthesis.filter(f => f !== "rtl/reset_sync.sv");
	} },
	{ name: "two owners one file", expect: "ownership_conflict", messageIncludes: "File rtl/led_pattern.sv has two owners", mutate: p => { mod(p, "reset_sync").file = "rtl/led_pattern.sv"; } },
	{ name: "stale plan", expect: "plan_stale", messageIncludes: "The plan was written for requirements", mutate: p => { p.requirementsHash = "0".repeat(64); } },
	{ name: "stale trace", expect: "stale_trace", messageIncludes: "Requirement CORE.WRAP changed since it was traced", mutate: p => {
		p.traceability.find(t => t.requirement === "CORE.WRAP")!.contentHash = "000000000000";
	} },
	{ name: "core reset convention vs requirements", expect: "reset_mismatch", messageIncludes: "led_pattern.rst is active low sync, but requirement reset core_reset says active high sync", mutate: p => {
		mod(p, "led_pattern").ports.find(x => x.name === "rst")!.reset = { polarity: "low", style: "sync" };
	} },
	{ name: "bad endpoint", expect: "bad_endpoint", messageIncludes: "is an input of led_pattern, so it cannot drive a net", mutate: p => {
		p.connections.push({ parent: "kcu116_led_pattern", from: { instance: "u_core", port: "en" }, to: { instance: "u_sync", port: "clk" } });
	} },
	{ name: "unknown domain", expect: "domain_unknown", messageIncludes: "is in domain fast_clk, which is not declared", mutate: p => {
		mod(p, "led_pattern").ports.find(x => x.name === "en")!.domain = "fast_clk";
	} },
];
