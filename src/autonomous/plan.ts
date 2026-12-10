import { canonicalJson, type Acceptance, type ParsedRequirements, type RequirementsDoc } from "./requirements.ts";
import type { Analysis } from "./board-facts.ts";
import { sha256 } from "./clean-start.ts";

/**
 * Design plan: the artifact a model authors from the A1 requirements and a deterministic validator checks.
 * The plan never contains RTL. It says which modules exist, what their interfaces promise, how clock and reset
 * domains are organised, and which requirement each module or check answers for.
 */

export type ModuleRole = "core" | "top" | "sim-model";
export type PortKind = "clock" | "reset" | "data";
export const CROSSING_KINDS = ["reset_synchronizer", "two_flop_synchronizer", "pulse_synchronizer", "handshake", "async_fifo", "gray_counter"] as const;
export type CrossingKind = typeof CROSSING_KINDS[number];
/** A domain whose source is `async` has no clock. Inputs from the outside world live there. */
export const ASYNC_SOURCE = "async";

export interface ResetConvention { polarity: "high" | "low"; style: "sync" | "async" }
export interface PlanPort {
	name: string;
	direction: "input" | "output";
	width: number;
	/** Defaults to data. */
	kind?: PortKind;
	domain?: string;
	/** Required for reset ports. */
	reset?: ResetConvention;
	/** Top ports: one pin fact id per bit, LSB first. Must equal the A1 port. */
	pins?: string[];
	ioStandard?: string;
}
export interface Obligation { id: string; text: string; /** Requirement IDs this obligation serves. */ requirements: string[] }
export interface Resources { lut?: number; ff?: number; bram?: number; dsp?: number }
export interface PlanModule {
	name: string;
	file: string;
	/** One owner per file. The owner label is what a repair routes to. */
	owner: string;
	role: ModuleRole;
	ports: PlanPort[];
	contract: { obligations: Obligation[] };
	latency?: { minCycles: number; maxCycles: number; note?: string };
	resources?: Resources;
	/** Dependencies beyond instantiation, for example a shared definition. */
	dependsOn?: string[];
}
export interface VendorPrimitive {
	name: string;
	kind: "primitive" | "ip";
	library: string;
	ports: PlanPort[];
	/** Behavioural stand-in for public simulation. Never part of the synthesis set. */
	simModel?: { file: string; owner: string };
}
export interface Instance { parent: string; name: string; module: string; params?: Record<string, string | number> }
export type Endpoint = { instance?: string; port: string } | { tie: string };
export interface Connection { parent: string; from: Endpoint; to: Endpoint }
export interface ClockDomain { name: string; /** An A1 clock name, or `async`. */ source: string; reset?: ResetConvention }
export interface Crossing { name: string; from: string; to: string; kind: CrossingKind; /** The module whose ports sit in both domains. */ module: string }
export interface TraceEntry { requirement: string; contentHash: string; modules: string[]; checks: Acceptance[] }
export interface PlanContext { target: string; clocks: string; resets: string; rates: string; resourceLimits: string; checks: string; ports: Record<string, string> }
export interface DesignPlan {
	schema: 1;
	spec: string;
	requirementsHash: string;
	/** Hashes of the non-requirement parts of the specification, so a changed port or clock is visible. */
	context: PlanContext;
	target: { board: string; boardRevision: string; part: string };
	top: string;
	modules: PlanModule[];
	vendor: VendorPrimitive[];
	instances: Instance[];
	connections: Connection[];
	domains: ClockDomain[];
	crossings: Crossing[];
	sources: { synthesis: string[]; simulation: string[] };
	traceability: TraceEntry[];
}

export interface PlanIssue { code: string; severity: "error" | "warning"; path: string; message: string }
export type ValidationResult = { ok: boolean; errors: PlanIssue[]; warnings: PlanIssue[] };

// ---------- hashes ----------

export function requirementsContext(doc: RequirementsDoc): PlanContext {
	const h = (v: unknown) => sha256(canonicalJson(v)).slice(0, 12);
	return {
		target: h(doc.target), clocks: h(doc.clocks), resets: h(doc.resets), rates: h(doc.rates),
		resourceLimits: h(doc.resourceLimits ?? null), checks: h(doc.checks),
		ports: Object.fromEntries(doc.ports.map(p => [`${p.scope}:${p.name}`, h(p)])),
	};
}
/** Everything a consumer relies on: role, ports and latency. */
export function interfaceHash(m: PlanModule): string {
	return sha256(canonicalJson({ role: m.role, ports: m.ports, latency: m.latency ?? null })).slice(0, 12);
}
/** Contract plus file and budgets. The owner label is excluded: reassigning work does not change behaviour. */
export function contractHash(m: PlanModule): string {
	const { owner: _owner, ...rest } = m;
	return sha256(canonicalJson(rest)).slice(0, 12);
}
export function planHash(plan: DesignPlan): string { return sha256(canonicalJson(plan)); }

// ---------- shape ----------

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const isPosInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1;
const isNonNeg = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
const strArr = (v: unknown): v is string[] => Array.isArray(v) && v.every(isStr);

/** Structural check of a raw plan. Semantic rules run only when this finds nothing. */
export function validatePlanShape(raw: unknown): PlanIssue[] {
	const out: PlanIssue[] = [];
	const err = (path: string, message: string) => out.push({ code: "schema", severity: "error", path, message });
	if (!isObj(raw)) return [{ code: "schema", severity: "error", path: "$", message: "The plan must be a JSON object." }];
	if (raw.schema !== 1) err("schema", "must be 1");
	for (const k of ["spec", "requirementsHash", "top"]) if (!isStr(raw[k])) err(k, "must be a nonempty string");
	if (!isObj(raw.target) || !["board", "boardRevision", "part"].every(k => isStr((raw.target as Record<string, unknown>)[k]))) err("target", "must have board, boardRevision and part");
	if (!isObj(raw.context)) err("context", "must be the requirements context object");
	const list = (key: string): unknown[] => { const v = raw[key]; if (!Array.isArray(v)) { err(key, "must be an array"); return []; } return v; };
	const port = (p: unknown, at: string) => {
		if (!isObj(p)) return err(at, "must be an object");
		if (!isStr(p.name)) err(`${at}.name`, "must be a nonempty string");
		if (p.direction !== "input" && p.direction !== "output") err(`${at}.direction`, "must be input or output");
		if (!isPosInt(p.width)) err(`${at}.width`, "must be an integer >= 1");
		if (p.kind !== undefined && !["clock", "reset", "data"].includes(p.kind as string)) err(`${at}.kind`, "must be clock, reset or data");
		if (p.domain !== undefined && !isStr(p.domain)) err(`${at}.domain`, "must be a domain name");
		if (p.kind === "reset" && !(isObj(p.reset) && ["high", "low"].includes(p.reset.polarity as string) && ["sync", "async"].includes(p.reset.style as string))) err(`${at}.reset`, "a reset port needs reset {polarity: high|low, style: sync|async}");
		if (p.pins !== undefined && !strArr(p.pins)) err(`${at}.pins`, "must be an array of pin fact ids");
	};
	list("modules").forEach((m, i) => {
		const at = `modules[${i}]`;
		if (!isObj(m)) return err(at, "must be an object");
		for (const k of ["name", "file", "owner"]) if (!isStr(m[k])) err(`${at}.${k}`, "must be a nonempty string");
		if (!["core", "top", "sim-model"].includes(m.role as string)) err(`${at}.role`, "must be core, top or sim-model");
		if (!Array.isArray(m.ports)) err(`${at}.ports`, "must be an array"); else m.ports.forEach((p, j) => port(p, `${at}.ports[${j}]`));
		const ob = isObj(m.contract) ? m.contract.obligations : undefined;
		if (!Array.isArray(ob)) err(`${at}.contract.obligations`, "must be an array");
		else ob.forEach((o, j) => { if (!isObj(o) || !isStr(o.id) || !isStr(o.text) || !strArr(o.requirements)) err(`${at}.contract.obligations[${j}]`, "needs id, text and requirements[]"); });
		if (m.latency !== undefined && !(isObj(m.latency) && isNonNeg(m.latency.minCycles) && isNonNeg(m.latency.maxCycles))) err(`${at}.latency`, "needs integer minCycles and maxCycles >= 0");
		if (m.resources !== undefined && !(isObj(m.resources) && Object.values(m.resources).every(isNonNeg))) err(`${at}.resources`, "values must be integers >= 0");
		if (m.dependsOn !== undefined && !strArr(m.dependsOn)) err(`${at}.dependsOn`, "must be module names");
	});
	list("vendor").forEach((v, i) => {
		const at = `vendor[${i}]`;
		if (!isObj(v)) return err(at, "must be an object");
		for (const k of ["name", "library"]) if (!isStr(v[k])) err(`${at}.${k}`, "must be a nonempty string");
		if (v.kind !== "primitive" && v.kind !== "ip") err(`${at}.kind`, "must be primitive or ip");
		if (!Array.isArray(v.ports)) err(`${at}.ports`, "must be an array"); else v.ports.forEach((p, j) => port(p, `${at}.ports[${j}]`));
		if (v.simModel !== undefined && !(isObj(v.simModel) && isStr(v.simModel.file) && isStr(v.simModel.owner))) err(`${at}.simModel`, "needs file and owner");
	});
	list("instances").forEach((x, i) => { if (!isObj(x) || !isStr(x.parent) || !isStr(x.name) || !isStr(x.module)) err(`instances[${i}]`, "needs parent, name and module"); });
	const endpoint = (e: unknown, at: string) => { if (!isObj(e) || !(isStr(e.port) || isStr(e.tie))) err(at, "must be {instance?, port} or {tie}"); };
	list("connections").forEach((c, i) => { if (!isObj(c) || !isStr(c.parent)) return err(`connections[${i}]`, "needs parent, from and to"); endpoint(c.from, `connections[${i}].from`); endpoint(c.to, `connections[${i}].to`); });
	list("domains").forEach((d, i) => { if (!isObj(d) || !isStr(d.name) || !isStr(d.source)) err(`domains[${i}]`, "needs name and source"); });
	list("crossings").forEach((c, i) => {
		if (!isObj(c) || !isStr(c.name) || !isStr(c.from) || !isStr(c.to) || !isStr(c.module)) err(`crossings[${i}]`, "needs name, from, to and module");
		else if (!CROSSING_KINDS.includes(c.kind as CrossingKind)) err(`crossings[${i}].kind`, `must be one of ${CROSSING_KINDS.join(", ")}`);
	});
	if (!isObj(raw.sources) || !strArr(raw.sources.synthesis) || !strArr(raw.sources.simulation)) err("sources", "needs synthesis[] and simulation[] file lists");
	list("traceability").forEach((t, i) => {
		if (!isObj(t) || !isStr(t.requirement) || !isStr(t.contentHash) || !strArr(t.modules) || !Array.isArray(t.checks)) err(`traceability[${i}]`, "needs requirement, contentHash, modules[] and checks[]");
		else t.checks.forEach((c, j) => { if (!isObj(c) || (isStr(c.gate) === isStr(c.check))) err(`traceability[${i}].checks[${j}]`, "must be {gate} or {check}"); });
	});
	return out;
}

// ---------- semantic validation ----------

export interface PlanContextInput { parsed: ParsedRequirements; status?: Analysis["status"] }

const accKey = (a: Acceptance) => "gate" in a ? `gate:${a.gate}` : `check:${a.check}`;
const SAFE_PATH = (p: string) => !p.startsWith("/") && !/^[A-Za-z]:/.test(p) && !p.split(/[\\/]/).includes("..");
const tieWidth = (v: string): number | undefined => { const m = /^(\d+)'[bdhoBDHO]/.exec(v.trim()); return m ? Number(m[1]) : undefined; };

interface Resolved { label: string; width: number | undefined; domain: string | undefined; role: "source" | "sink"; ok: boolean }

/** Deterministic checks against the A1 requirements. Same inputs, same messages. */
export function validatePlan(plan: DesignPlan, input: PlanContextInput): ValidationResult {
	const issues: PlanIssue[] = [];
	const add = (code: string, path: string, message: string, severity: "error" | "warning" = "error") => issues.push({ code, severity, path, message });
	const { doc } = input.parsed;
	if (input.status && input.status !== "ready") add("requirements_not_ready", "requirements", `The requirements are ${input.status}, so a design cannot be validated against them.`);
	if (plan.requirementsHash !== input.parsed.requirementsHash) add("plan_stale", "requirementsHash", `The plan was written for requirements ${plan.requirementsHash.slice(0, 8)}, but the current requirements are ${input.parsed.requirementsHash.slice(0, 8)}. Run the invalidation report to see which modules and evidence are affected.`);

	const modules = new Map<string, PlanModule>();
	const vendor = new Map<string, VendorPrimitive>();
	plan.modules.forEach((m, i) => { if (modules.has(m.name)) add("duplicate_module", `modules[${i}]`, `Module ${m.name} is declared twice.`); else modules.set(m.name, m); });
	plan.vendor.forEach((v, i) => {
		if (vendor.has(v.name) || modules.has(v.name)) add("duplicate_module", `vendor[${i}]`, `Vendor ${v.kind} ${v.name} has the same name as another module or primitive.`);
		else vendor.set(v.name, v);
	});
	const tops = plan.modules.filter(m => m.role === "top");
	if (!modules.has(plan.top)) add("unresolved_module", "top", `The plan names top module ${plan.top}, which is not declared.`);
	else if (modules.get(plan.top)!.role !== "top") add("top_role", "top", `Top module ${plan.top} must have role top.`);
	for (const t of tops) if (t.name !== plan.top) add("top_role", `modules.${t.name}`, `Module ${t.name} has role top, but the plan's top module is ${plan.top}.`);

	// Domains.
	const clockNames = new Set(doc.clocks.map(c => c.name));
	const domains = new Map<string, ClockDomain>();
	for (const d of plan.domains) {
		if (domains.has(d.name)) { add("duplicate_domain", `domains.${d.name}`, `Clock domain ${d.name} is declared twice.`); continue; }
		domains.set(d.name, d);
		if (d.source !== ASYNC_SOURCE && !clockNames.has(d.source)) add("domain_source", `domains.${d.name}`, `Domain ${d.name} takes its clock from ${d.source}, which is not an A1 clock (${[...clockNames].join(", ") || "none"}) or ${ASYNC_SOURCE}.`);
	}
	const portsOf = (name: string): PlanPort[] => modules.get(name)?.ports ?? vendor.get(name)?.ports ?? [];
	const defs: { name: string; ports: PlanPort[]; isVendor: boolean }[] = [
		...plan.modules.map(m => ({ name: m.name, ports: m.ports, isVendor: false })),
		...plan.vendor.map(v => ({ name: v.name, ports: v.ports, isVendor: true })),
	];
	for (const def of defs) {
		const seen = new Set<string>();
		for (const p of def.ports) {
			if (seen.has(p.name)) add("duplicate_port", `${def.name}.${p.name}`, `Port ${p.name} is declared twice in ${def.name}.`);
			seen.add(p.name);
			if (p.domain !== undefined && !domains.has(p.domain)) add("domain_unknown", `${def.name}.${p.name}`, `Port ${def.name}.${p.name} is in domain ${p.domain}, which is not declared.`);
			if (p.kind === "clock" && (!p.domain || domains.get(p.domain)?.source === ASYNC_SOURCE)) add("clock_domain", `${def.name}.${p.name}`, `Clock port ${def.name}.${p.name} must belong to a clocked domain.`);
		}
	}

	// Instances and hierarchy.
	const instKey = (parent: string, name: string) => `${parent}/${name}`;
	const insts = new Map<string, Instance>();
	for (const inst of plan.instances) {
		const at = `instances.${inst.parent}.${inst.name}`;
		if (!modules.has(inst.parent)) { add("unresolved_module", at, `Instance ${inst.name} is placed in ${inst.parent}, which is not a declared module.`); continue; }
		if (insts.has(instKey(inst.parent, inst.name))) { add("duplicate_instance", at, `Instance ${inst.name} appears twice in ${inst.parent}.`); continue; }
		insts.set(instKey(inst.parent, inst.name), inst);
		if (!modules.has(inst.module) && !vendor.has(inst.module)) add("unresolved_module", at, `Instance ${inst.parent}.${inst.name} is of module ${inst.module}, which is neither a planned module nor a declared vendor primitive or IP. Declare it under modules or vendor.`);
	}

	// Dependency graph: instantiation plus explicit dependsOn. Cycles are reported once each.
	const edges = new Map<string, Set<string>>();
	for (const m of plan.modules) edges.set(m.name, new Set(m.dependsOn ?? []));
	for (const inst of plan.instances) if (modules.has(inst.parent) && modules.has(inst.module)) edges.get(inst.parent)!.add(inst.module);
	for (const m of plan.modules) for (const d of m.dependsOn ?? []) if (!modules.has(d)) add("unresolved_module", `modules.${m.name}.dependsOn`, `Module ${m.name} depends on ${d}, which is not a declared module.`);
	const reported = new Set<string>();
	const state = new Map<string, number>();
	const stack: string[] = [];
	const visit = (n: string) => {
		state.set(n, 1); stack.push(n);
		for (const d of [...(edges.get(n) ?? [])].filter(x => edges.has(x)).sort()) {
			if (state.get(d) === 1) {
				const cycle = [...stack.slice(stack.indexOf(d)), d];
				const key = [...new Set(cycle)].sort().join(",");
				if (!reported.has(key)) { reported.add(key); add("dependency_cycle", `modules.${d}`, `Dependency cycle: ${cycle.join(" -> ")}. A module cannot depend on itself, directly or through its children.`); }
			} else if (!state.has(d)) visit(d);
		}
		stack.pop(); state.set(n, 2);
	};
	for (const n of [...edges.keys()].sort()) if (!state.has(n)) visit(n);

	// Connections: resolve endpoints, then count drivers per sink.
	const resolve = (parent: string, e: Endpoint, wantSource: boolean, at: string): Resolved | undefined => {
		const fail = (message: string) => { add("bad_endpoint", at, message); return undefined; };
		if ("tie" in e) {
			if (!wantSource) return fail(`A constant ${e.tie} cannot be the sink of a connection in ${parent}.`);
			const w = tieWidth(e.tie);
			if (w === undefined) return fail(`Constant ${e.tie} in ${parent} has no width; write it like 1'b1.`);
			return { label: e.tie, width: w, domain: undefined, role: "source", ok: true };
		}
		if (!modules.has(parent)) return fail(`Connection in ${parent}, which is not a declared module.`);
		if (e.instance === undefined) {
			const p = portsOf(parent).find(x => x.name === e.port);
			if (!p) return fail(`Module ${parent} has no port ${e.port}.`);
			const role = p.direction === "input" ? "source" : "sink";
			if ((role === "source") !== wantSource) return fail(`Port ${parent}.${p.name} is an ${p.direction} of ${parent}, so it ${wantSource ? "cannot drive a net inside it" : "cannot be driven from inside it"}.`);
			return { label: `${parent}.${p.name}`, width: p.width, domain: p.domain, role, ok: true };
		}
		const inst = insts.get(instKey(parent, e.instance));
		if (!inst) return fail(`${parent} has no instance ${e.instance}.`);
		if (!modules.has(inst.module) && !vendor.has(inst.module)) return undefined; // already reported as unresolved
		const p = portsOf(inst.module).find(x => x.name === e.port);
		if (!p) return fail(`Instance ${parent}.${e.instance} (${inst.module}) has no port ${e.port}.`);
		const role = p.direction === "output" ? "source" : "sink";
		if ((role === "source") !== wantSource) return fail(`Port ${e.instance}.${p.name} is an ${p.direction} of ${inst.module}, so it ${wantSource ? "cannot drive a net" : "cannot be driven"} here.`);
		return { label: `${e.instance}.${p.name}`, width: p.width, domain: p.domain, role, ok: true };
	};
	const drivers = new Map<string, string[]>();
	plan.connections.forEach((c, i) => {
		const at = `connections[${i}]`;
		const from = resolve(c.parent, c.from, true, at);
		const to = resolve(c.parent, c.to, false, at);
		if (to && !("tie" in c.to)) {
			const key = `${c.parent}|${c.to.instance ?? ""}|${c.to.port}`;
			drivers.set(key, [...(drivers.get(key) ?? []), from?.label ?? "an invalid source"]);
		}
		if (!from || !to) return;
		if (from.width !== undefined && to.width !== undefined && from.width !== to.width) add("width_conflict", at, `Width conflict in ${c.parent}: ${from.label} is ${from.width} bit${from.width === 1 ? "" : "s"} but ${to.label} is ${to.width}.`);
		if (from.domain && to.domain && from.domain !== to.domain) add("unplanned_crossing", at, `Unplanned clock-domain crossing in ${c.parent}: ${from.label} (domain ${from.domain}) drives ${to.label} (domain ${to.domain}). Route it through a declared crossing module.`);
	});
	for (const parent of new Set([...plan.instances.map(i => i.parent), ...plan.connections.map(c => c.parent)])) {
		if (!modules.has(parent)) continue;
		const sinks: { instance?: string; port: string; label: string }[] = [];
		for (const p of portsOf(parent)) if (p.direction === "output") sinks.push({ port: p.name, label: `${parent}.${p.name}` });
		for (const inst of plan.instances.filter(i => i.parent === parent)) for (const p of portsOf(inst.module)) if (p.direction === "input") sinks.push({ instance: inst.name, port: p.name, label: `${inst.name}.${p.name}` });
		for (const s of sinks) {
			const d = drivers.get(`${parent}|${s.instance ?? ""}|${s.port}`) ?? [];
			if (d.length === 0) add("no_driver", `${parent}.${s.label}`, `${s.label} in ${parent} has no driver. Connect it to a source or tie it to a constant.`);
			else if (d.length > 1) add("multiple_drivers", `${parent}.${s.label}`, `${s.label} in ${parent} has ${d.length} drivers (${d.join(", ")}). A signal needs exactly one.`);
		}
	}

	// Modules whose ports span domains need a declared crossing.
	const crossings = new Map(plan.crossings.map(c => [c.module, c] as const));
	for (const c of plan.crossings) {
		const at = `crossings.${c.name}`;
		for (const side of [c.from, c.to]) if (!domains.has(side)) add("crossing_invalid", at, `Crossing ${c.name} uses domain ${side}, which is not declared.`);
		if (c.from === c.to) add("crossing_invalid", at, `Crossing ${c.name} goes from ${c.from} to the same domain.`);
		if (!modules.has(c.module) && !vendor.has(c.module)) { add("crossing_invalid", at, `Crossing ${c.name} names module ${c.module}, which is not declared.`); continue; }
		const used = new Set(portsOf(c.module).map(p => p.domain).filter((d): d is string => !!d));
		if (!(used.has(c.from) && used.has(c.to) && used.size === 2)) add("crossing_invalid", at, `Crossing ${c.name} says ${c.module} converts ${c.from} to ${c.to}, but its ports are in domains ${[...used].join(", ") || "none"}.`);
	}
	for (const def of defs) {
		// The top module is the boundary to the outside world: its asynchronous inputs enter a domain with no clock. The connection check
		// still forbids those inputs from reaching clocked logic except through a declared crossing module.
		const boundary = modules.get(def.name)?.role === "top";
		const used = [...new Set(def.ports.map(p => p.domain).filter((d): d is string => !!d && !(boundary && domains.get(d)?.source === ASYNC_SOURCE)))].sort();
		if (used.length > 1 && !crossings.has(def.name)) add("unplanned_crossing", `modules.${def.name}`, `Module ${def.name} has ports in domains ${used.join(" and ")} but no declared crossing. Declare how ${used.join(" and ")} are synchronized.`);
		else if (used.length > 2) add("crossing_invalid", `modules.${def.name}`, `Module ${def.name} spans ${used.length} domains (${used.join(", ")}). Split it so each crossing joins two.`);
	}

	// Reset conventions per domain, and against A1.
	const resetPorts = defs.flatMap(d => d.ports.filter(p => p.kind === "reset" && p.reset && p.domain).map(p => ({ label: `${d.name}.${p.name}`, domain: p.domain!, conv: p.reset! })));
	for (const [name, d] of domains) {
		const here = resetPorts.filter(r => r.domain === name);
		const base = d.reset ?? here[0]?.conv;
		const fmt = (c: ResetConvention) => `active ${c.polarity} ${c.style}`;
		for (const r of here) if (base && (r.conv.polarity !== base.polarity || r.conv.style !== base.style)) {
			add("reset_inconsistent", `domains.${name}`, `Domain ${name} mixes reset conventions: ${r.label} is ${fmt(r.conv)} but the domain uses ${fmt(base)}${d.reset ? " (declared)" : ` (${here[0]!.label})`}.`);
		}
	}
	for (const r of doc.resets) {
		const scoped = r.scope === "top" ? (modules.get(plan.top) ? [modules.get(plan.top)!] : []) : plan.modules.filter(m => m.role === "core");
		const hit = scoped.map(m => ({ m, p: m.ports.find(p => p.name === r.port) })).find(x => x.p);
		if (!hit) { add("reset_mismatch", `resets.${r.name}`, `Requirement reset ${r.name} names port ${r.port} in ${r.scope} scope, but no ${r.scope === "top" ? "top" : "core"} module declares it.`); continue; }
		const c = hit.p!.reset;
		if (hit.p!.kind !== "reset" || !c) add("reset_mismatch", `resets.${r.name}`, `${hit.m.name}.${r.port} must be a reset port (active ${r.polarity} ${r.style}).`);
		else if (c.polarity !== r.polarity || c.style !== r.style) add("reset_mismatch", `resets.${r.name}`, `${hit.m.name}.${r.port} is active ${c.polarity} ${c.style}, but requirement reset ${r.name} says active ${r.polarity} ${r.style}.`);
	}

	// Ports against A1.
	const top = modules.get(plan.top);
	if (top) {
		const a1Top = doc.ports.filter(p => p.scope === "top");
		for (const a of a1Top) {
			const p = top.ports.find(x => x.name === a.name);
			if (!p) { add("top_port_mismatch", `${top.name}.${a.name}`, `Top port ${a.name} is required by the requirements but ${top.name} does not declare it.`); continue; }
			if (p.direction !== a.direction || p.width !== a.width) add("top_port_mismatch", `${top.name}.${a.name}`, `Top port ${a.name} is ${p.direction} [${p.width}] in the plan but ${a.direction} [${a.width}] in the requirements.`);
			if (!a.internal && canonicalJson(p.pins ?? []) !== canonicalJson(a.pins ?? [])) add("top_pin_mismatch", `${top.name}.${a.name}`, `Top port ${a.name} uses pins [${(p.pins ?? []).join(", ")}] but the requirements say [${(a.pins ?? []).join(", ")}]. Pins come from approved board facts only.`);
			if (!a.internal && (p.ioStandard ?? "") !== (a.ioStandard ?? "")) add("top_pin_mismatch", `${top.name}.${a.name}`, `Top port ${a.name} uses I/O standard ${p.ioStandard ?? "none"} but the requirements say ${a.ioStandard ?? "none"}.`);
		}
		for (const p of top.ports) if (!a1Top.some(a => a.name === p.name)) add("top_port_mismatch", `${top.name}.${p.name}`, `Top port ${p.name} is not in the requirements. The top interface is fixed by the specification and board facts.`);
	}
	for (const a of doc.ports.filter(p => p.scope === "core")) {
		const owners = plan.modules.filter(m => m.role === "core" && m.ports.some(p => p.name === a.name));
		if (!owners.length) { add("core_port_mismatch", `core.${a.name}`, `Core port ${a.name} is required by the requirements but no core module declares it.`); continue; }
		for (const m of owners) {
			const p = m.ports.find(x => x.name === a.name)!;
			if (p.direction !== a.direction || p.width !== a.width) add("core_port_mismatch", `${m.name}.${a.name}`, `Port ${m.name}.${a.name} is ${p.direction} [${p.width}] but the requirements say ${a.direction} [${a.width}].`);
		}
	}

	// Source sets and ownership.
	const simOnly = new Set<string>([...plan.modules.filter(m => m.role === "sim-model").map(m => m.file), ...plan.vendor.flatMap(v => v.simModel ? [v.simModel.file] : [])]);
	const known = new Set<string>([...plan.modules.map(m => m.file), ...simOnly]);
	const owners = new Map<string, string>();
	const claim = (file: string, owner: string, who: string) => {
		const prev = owners.get(file);
		if (prev !== undefined && prev !== owner) add("ownership_conflict", `files.${file}`, `File ${file} has two owners: ${prev} and ${owner} (${who}). One owner per file.`);
		else owners.set(file, owner);
	};
	for (const m of plan.modules) claim(m.file, m.owner, m.name);
	for (const v of plan.vendor) if (v.simModel) claim(v.simModel.file, v.simModel.owner, `${v.name} simulation model`);
	for (const f of [...known, ...plan.sources.synthesis, ...plan.sources.simulation]) if (!SAFE_PATH(f)) add("bad_path", `files.${f}`, `Source path ${f} must be relative and stay inside the project.`);
	for (const f of plan.sources.synthesis) {
		if (simOnly.has(f)) add("sim_only_in_synthesis", `sources.synthesis`, `${f} is a simulation-only file but is listed in the synthesis source set. It must never reach synthesis.`);
		else if (!known.has(f)) add("source_unknown", "sources.synthesis", `Synthesis source ${f} is not the file of any planned module.`);
	}
	for (const f of plan.sources.simulation) if (!known.has(f)) add("source_unknown", "sources.simulation", `Simulation source ${f} is not the file of any planned module or simulation model.`);
	for (const m of plan.modules) if (m.role !== "sim-model" && !plan.sources.synthesis.includes(m.file)) add("source_set_incomplete", `modules.${m.name}`, `${m.role} module ${m.name} (${m.file}) is missing from the synthesis source set.`);
	for (const inst of plan.instances) {
		const v = vendor.get(inst.module);
		if (v && !v.simModel && plan.sources.simulation.includes(modules.get(inst.parent)?.file ?? "")) add("vendor_no_sim_model", `instances.${inst.parent}.${inst.name}`, `${inst.parent} is in the simulation set and instantiates ${v.name}, which has no simulation model. Simulation of ${inst.parent} cannot compile.`, "warning");
	}

	// Budgets.
	for (const m of plan.modules) if (m.latency && m.latency.minCycles > m.latency.maxCycles) add("budget_invalid", `modules.${m.name}.latency`, `Module ${m.name} latency minimum ${m.latency.minCycles} exceeds maximum ${m.latency.maxCycles}.`);
	if (doc.resourceLimits && modules.has(plan.top)) {
		const total = rollUp(plan, plan.top, new Set());
		for (const [k, limit] of Object.entries(doc.resourceLimits) as [keyof Resources, number][]) {
			if ((total[k] ?? 0) > limit) add("budget_exceeded", `resources.${k}`, `Planned ${k.toUpperCase()} budget ${total[k]} (summed over the hierarchy under ${plan.top}) exceeds the requirement limit ${limit}.`);
		}
	}

	// Traceability.
	const reqs = new Map(input.parsed.requirements.map(r => [r.id, r] as const));
	const traced = new Map<string, TraceEntry>();
	plan.traceability.forEach((t, i) => {
		const at = `traceability[${i}]`;
		const r = reqs.get(t.requirement);
		if (!r) { add("unknown_requirement", at, `Trace entry names requirement ${t.requirement}, which does not exist.`); return; }
		if (traced.has(t.requirement)) add("duplicate_trace", at, `Requirement ${t.requirement} is traced twice.`);
		traced.set(t.requirement, t);
		if (t.contentHash !== r.contentHash) add("stale_trace", at, `Requirement ${t.requirement} changed since it was traced (${t.contentHash} -> ${r.contentHash}). Re-trace it.`);
		for (const m of t.modules) if (!modules.has(m)) add("unresolved_module", at, `Requirement ${t.requirement} is traced to module ${m}, which is not declared.`);
	});
	for (const r of input.parsed.requirements) {
		if (!r.mandatory) continue;
		const t = traced.get(r.id);
		if (!t || (t.modules.length === 0 && t.checks.length === 0)) { add("untraced_requirement", `traceability.${r.id}`, `Mandatory requirement ${r.id} is not traced to any module or check.`); continue; }
		if (!t.checks.some(c => accKey(c) === accKey(r.acceptance))) add("acceptance_not_traced", `traceability.${r.id}`, `Requirement ${r.id} is accepted by ${accKey(r.acceptance)}, but its trace does not list that check.`);
	}
	for (const m of plan.modules) for (const o of m.contract.obligations) for (const id of o.requirements) if (!reqs.has(id)) add("unknown_requirement", `modules.${m.name}.${o.id}`, `Obligation ${m.name}.${o.id} cites requirement ${id}, which does not exist.`);

	const errors = issues.filter(i => i.severity === "error");
	return { ok: errors.length === 0, errors, warnings: issues.filter(i => i.severity === "warning") };
}

function rollUp(plan: DesignPlan, name: string, seen: Set<string>): Resources {
	const total: Resources = {};
	if (seen.has(name)) return total;
	const m = plan.modules.find(x => x.name === name);
	if (!m) return total;
	const add = (r: Resources) => { for (const [k, v] of Object.entries(r) as [keyof Resources, number][]) total[k] = (total[k] ?? 0) + v; };
	add(m.resources ?? {});
	for (const inst of plan.instances.filter(i => i.parent === name)) add(rollUp(plan, inst.module, new Set([...seen, name])));
	return total;
}

/** Leaves first: the order in which modules can be generated. Cycles are left out; the validator reports them. */
export function dependencyOrder(plan: DesignPlan): string[] {
	const names = new Set(plan.modules.map(m => m.name));
	const deps = new Map(plan.modules.map(m => [m.name, new Set<string>(m.dependsOn ?? [])] as const));
	for (const i of plan.instances) if (names.has(i.module)) deps.get(i.parent)?.add(i.module);
	const out: string[] = [];
	const done = new Set<string>();
	const visiting = new Set<string>();
	const visit = (n: string) => {
		if (done.has(n) || visiting.has(n) || !names.has(n)) return;
		visiting.add(n);
		for (const d of [...(deps.get(n) ?? [])].sort()) visit(d);
		visiting.delete(n); done.add(n); out.push(n);
	};
	for (const n of [...names].sort()) visit(n);
	return out;
}

export function renderValidation(r: ValidationResult): string {
	const lines = [...r.errors.map(i => `ERROR    ${i.code} [${i.path}] ${i.message}`), ...r.warnings.map(i => `warning  ${i.code} [${i.path}] ${i.message}`)];
	lines.push(r.ok ? "PLAN VALID." : `PLAN REJECTED: ${r.errors.length} error${r.errors.length === 1 ? "" : "s"}.`);
	return lines.join("\n");
}
