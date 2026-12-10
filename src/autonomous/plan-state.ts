import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { contractHash, interfaceHash, planHash, requirementsContext, type DesignPlan, type PlanModule } from "./plan.ts";
import type { ParsedRequirements } from "./requirements.ts";

/**
 * Evidence bound to the exact contracts it consumed. A check result is only as good as the plan it ran against,
 * so it records the hash of every module contract and requirement it depended on.
 */
export interface Evidence {
	id: string;
	/** Gate or named check, for example sim_core. */
	check: string;
	modules: string[];
	requirements: string[];
	status: "passed" | "failed" | "stale";
	boundTo: { requirementsHash: string; modules: Record<string, string>; requirements: Record<string, string> };
	staleReason?: string;
}

export interface InvalidationInput {
	/** Newly analysed requirements. */
	requirements?: ParsedRequirements;
	/** A revised plan (for example a changed port). */
	plan?: DesignPlan;
}
export interface Reason { module: string; reason: string }
export interface InvalidationResult {
	changedRequirements: { id: string; change: "added" | "removed" | "changed" }[];
	contextChanged: string[];
	/** Modules whose own contract or traced requirement changed. */
	invalidated: Reason[];
	/** Modules that instantiate or connect to a changed interface. */
	consumers: Reason[];
	evidence: { id: string; reason: string }[];
	valid: string[];
	/** Requirements that exist now but have no trace in the old plan. */
	untraced: string[];
}

function describePortChange(a: PlanModule, b: PlanModule): string[] {
	const out: string[] = [];
	for (const p of b.ports) {
		const q = a.ports.find(x => x.name === p.name);
		if (!q) out.push(`port ${p.name} added`);
		else if (q.width !== p.width) out.push(`port ${p.name} width ${q.width} -> ${p.width}`);
		else if (q.direction !== p.direction) out.push(`port ${p.name} direction ${q.direction} -> ${p.direction}`);
		else if (JSON.stringify(q) !== JSON.stringify(p)) out.push(`port ${p.name} changed`);
	}
	for (const q of a.ports) if (!b.ports.some(x => x.name === q.name)) out.push(`port ${q.name} removed`);
	return out;
}
function changedPortNames(a: PlanModule, b: PlanModule): Set<string> {
	const names = new Set<string>();
	for (const p of b.ports) if (JSON.stringify(a.ports.find(x => x.name === p.name)) !== JSON.stringify(p)) names.add(p.name);
	for (const q of a.ports) if (!b.ports.some(x => x.name === q.name)) names.add(q.name);
	return names;
}

/** Who sees a changed interface: parents that instantiate the module and siblings wired to a changed port. */
export function consumersOf(plan: DesignPlan, module: string, ports?: ReadonlySet<string>): Reason[] {
	const out = new Map<string, string>();
	const instances = plan.instances.filter(i => i.module === module);
	for (const inst of instances) out.set(inst.parent, `instantiates ${module} as ${inst.name}`);
	for (const inst of instances) for (const c of plan.connections.filter(x => x.parent === inst.parent)) {
		for (const [mine, other] of [[c.from, c.to], [c.to, c.from]] as const) {
			if ("tie" in mine || mine.instance !== inst.name || (ports && !ports.has(mine.port))) continue;
			if ("tie" in other || other.instance === undefined) continue;
			const sibling = plan.instances.find(i => i.parent === inst.parent && i.name === other.instance);
			if (sibling && sibling.module !== module && plan.modules.some(m => m.name === sibling.module)) out.set(sibling.module, `connected to ${module}.${mine.port} through ${inst.parent}`);
		}
	}
	for (const m of plan.modules) if (m.dependsOn?.includes(module)) out.set(m.name, `depends on ${module}`);
	return [...out].map(([m, reason]) => ({ module: m, reason }));
}

export function evidenceBinding(plan: DesignPlan, modules: string[], requirements: string[]): Evidence["boundTo"] {
	const hashes = Object.fromEntries(modules.flatMap(n => { const m = plan.modules.find(x => x.name === n); return m ? [[n, contractHash(m)]] : []; }));
	const reqs = Object.fromEntries(requirements.flatMap(id => { const t = plan.traceability.find(x => x.requirement === id); return t ? [[id, t.contentHash]] : []; }));
	return { requirementsHash: plan.requirementsHash, modules: hashes, requirements: reqs };
}

/**
 * What a change invalidates. Pure: the old plan, the change and the recorded evidence in, a report out.
 * Unrelated modules stay valid.
 */
export function invalidate(old: DesignPlan, change: InvalidationInput, evidence: Evidence[] = []): InvalidationResult {
	const invalid = new Map<string, string[]>();
	const consumers = new Map<string, string>();
	const mark = (m: string, reason: string) => invalid.set(m, [...(invalid.get(m) ?? []), reason]);
	const result: InvalidationResult = { changedRequirements: [], contextChanged: [], invalidated: [], consumers: [], evidence: [], valid: [], untraced: [] };
	let everything: string | undefined;
	const changedReqIds = new Set<string>();

	if (change.requirements) {
		const oldHashes = new Map(old.traceability.map(t => [t.requirement, t.contentHash] as const));
		const now = new Map(change.requirements.requirements.map(r => [r.id, r.contentHash] as const));
		for (const [id, hash] of now) {
			if (!oldHashes.has(id)) { result.changedRequirements.push({ id, change: "added" }); result.untraced.push(id); }
			else if (oldHashes.get(id) !== hash) result.changedRequirements.push({ id, change: "changed" });
		}
		for (const id of oldHashes.keys()) if (!now.has(id)) result.changedRequirements.push({ id, change: "removed" });
		for (const c of result.changedRequirements) {
			changedReqIds.add(c.id);
			for (const m of old.traceability.find(t => t.requirement === c.id)?.modules ?? []) mark(m, `requirement ${c.id} ${c.change}`);
		}
		const ctx = requirementsContext(change.requirements.doc);
		for (const k of ["target", "clocks", "resets", "rates", "resourceLimits", "checks"] as const) if (ctx[k] !== old.context[k]) result.contextChanged.push(k);
		const keys = new Set([...Object.keys(ctx.ports), ...Object.keys(old.context.ports)]);
		for (const key of [...keys].sort()) {
			if (ctx.ports[key] === old.context.ports[key]) continue;
			result.contextChanged.push(`port ${key}`);
			const [scope, name] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
			const hit = old.modules.filter(m => (scope === "top" ? m.name === old.top : m.role === "core") && m.ports.some(p => p.name === name));
			for (const m of hit) { mark(m.name, `requirement port ${key} changed`); for (const c of consumersOf(old, m.name, new Set([name]))) consumers.set(c.module, c.reason); }
			if (!hit.length) mark(old.top, `requirement port ${key} changed`);
		}
		const global = result.contextChanged.filter(k => !k.startsWith("port "));
		if (global.length) everything = `specification context changed (${global.join(", ")})`;
	}

	if (change.plan) {
		const next = change.plan;
		for (const a of old.modules) {
			const b = next.modules.find(m => m.name === a.name);
			if (!b) { mark(a.name, "module removed"); for (const c of consumersOf(old, a.name)) consumers.set(c.module, c.reason); continue; }
			if (contractHash(a) === contractHash(b)) continue;
			const what = describePortChange(a, b);
			const other = [a.latency !== b.latency && JSON.stringify(a.latency) !== JSON.stringify(b.latency) ? "latency changed" : "", JSON.stringify(a.contract) !== JSON.stringify(b.contract) ? "contract obligations changed" : "", JSON.stringify(a.resources) !== JSON.stringify(b.resources) ? "resource budget changed" : "", a.file !== b.file ? "file changed" : ""].filter(Boolean);
			mark(a.name, [...what, ...other].join("; ") || "contract changed");
			if (interfaceHash(a) !== interfaceHash(b)) {
				const ports = changedPortNames(a, b);
				for (const plan of [old, next]) for (const c of consumersOf(plan, a.name, ports.size ? ports : undefined)) consumers.set(c.module, c.reason);
			}
		}
		for (const b of next.modules) if (!old.modules.some(m => m.name === b.name)) {
			mark(b.name, "module added");
			for (const c of consumersOf(next, b.name)) consumers.set(c.module, c.reason);
		}
		// A changed hierarchy invalidates the parent even when no module contract changed.
		for (const m of old.modules) {
			const key = (p: DesignPlan) => JSON.stringify([p.instances.filter(i => i.parent === m.name), p.connections.filter(c => c.parent === m.name)]);
			if (next.modules.some(x => x.name === m.name) && key(old) !== key(next)) mark(m.name, "instances or connections changed");
		}
	}

	if (everything) for (const m of old.modules) mark(m.name, everything);
	for (const name of invalid.keys()) consumers.delete(name);
	const newPlan = change.plan;
	for (const e of evidence) {
		const touched = [...e.modules.filter(m => invalid.has(m)), ...e.modules.filter(m => consumers.has(m))];
		if (touched.length) { result.evidence.push({ id: e.id, reason: `bound to ${touched[0]}, which ${invalid.has(touched[0]!) ? "changed" : "consumes a changed interface"}` }); continue; }
		const req = e.requirements.find(r => changedReqIds.has(r));
		if (req) { result.evidence.push({ id: e.id, reason: `bound to requirement ${req}, which changed` }); continue; }
		if (everything) { result.evidence.push({ id: e.id, reason: everything }); continue; }
		const drift = newPlan ? Object.entries(e.boundTo.modules).find(([n, h]) => { const m = newPlan.modules.find(x => x.name === n); return !m || contractHash(m) !== h; }) : undefined;
		if (drift) result.evidence.push({ id: e.id, reason: `bound to ${drift[0]} contract ${drift[1]}, which no longer matches` });
	}
	result.invalidated = [...invalid].map(([module, reasons]) => ({ module, reason: [...new Set(reasons)].join("; ") })).sort((a, b) => a.module < b.module ? -1 : 1);
	result.consumers = [...consumers].map(([module, reason]) => ({ module, reason })).sort((a, b) => a.module < b.module ? -1 : 1);
	const affected = new Set([...invalid.keys(), ...consumers.keys()]);
	const present = new Set([...old.modules.map(m => m.name), ...(newPlan?.modules.map(m => m.name) ?? [])]);
	result.valid = [...present].filter(m => !affected.has(m)).sort();
	return result;
}

export function renderInvalidation(r: InvalidationResult): string {
	const lines: string[] = [];
	if (r.changedRequirements.length) lines.push("Requirements: " + r.changedRequirements.map(c => `${c.id} ${c.change}`).join(", "));
	if (r.contextChanged.length) lines.push("Specification context changed: " + r.contextChanged.join(", "));
	for (const x of r.invalidated) lines.push(`INVALID   ${x.module}: ${x.reason}`);
	for (const x of r.consumers) lines.push(`CONSUMER  ${x.module}: ${x.reason}`);
	for (const x of r.evidence) lines.push(`STALE     evidence ${x.id}: ${x.reason}`);
	for (const id of r.untraced) lines.push(`UNTRACED  new requirement ${id} has no module or check`);
	lines.push(`Valid: ${r.valid.join(", ") || "none"}`);
	return lines.join("\n");
}

// ---------- persisted state ----------

export interface PlanState {
	schema: 1;
	requirementsHash: string;
	planHash: string;
	/** Requirements hash of the latest analysis seen. Differs from `requirementsHash` while the plan is out of date. */
	observedRequirementsHash?: string;
	plan: DesignPlan;
	evidence: Evidence[];
	/** Modules and consumers flagged by the last change that have not been re-verified. */
	pending: { invalidated: Reason[]; consumers: Reason[]; untraced: string[] };
}

export function createPlanState(plan: DesignPlan): PlanState {
	return { schema: 1, requirementsHash: plan.requirementsHash, planHash: planHash(plan), plan, evidence: [], pending: { invalidated: [], consumers: [], untraced: [] } };
}
export function recordEvidence(state: PlanState, e: { id: string; check: string; modules: string[]; requirements?: string[]; passed: boolean }): Evidence {
	const requirements = e.requirements ?? [];
	const entry: Evidence = { id: e.id, check: e.check, modules: e.modules, requirements, status: e.passed ? "passed" : "failed", boundTo: evidenceBinding(state.plan, e.modules, requirements) };
	state.evidence = [...state.evidence.filter(x => x.id !== e.id), entry];
	return entry;
}
/** Marks stale evidence and records what needs re-verification. The revised plan, when given, replaces the stored one. */
export function applyChange(state: PlanState, change: InvalidationInput): InvalidationResult {
	const result = invalidate(state.plan, change, state.evidence);
	const stale = new Map(result.evidence.map(e => [e.id, e.reason] as const));
	state.evidence = state.evidence.map(e => stale.has(e.id) ? { ...e, status: "stale", staleReason: stale.get(e.id) } : e);
	state.pending = { invalidated: result.invalidated, consumers: result.consumers, untraced: result.untraced };
	if (change.plan) { state.plan = change.plan; state.planHash = planHash(change.plan); state.requirementsHash = change.plan.requirementsHash; }
	if (change.requirements) state.observedRequirementsHash = change.requirements.requirementsHash;
	return result;
}
export const PLAN_STATE_FILE = "plan-state.json";
export async function writePlanState(runDir: string, state: PlanState): Promise<string> {
	await mkdir(runDir, { recursive: true });
	const file = join(runDir, PLAN_STATE_FILE);
	await writeFile(file, JSON.stringify(state, null, "\t") + "\n");
	return file;
}
export async function readPlanState(runDir: string): Promise<PlanState | undefined> {
	try { return JSON.parse(await readFile(join(runDir, PLAN_STATE_FILE), "utf8")) as PlanState; } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw e; }
}
