import type { BoardFacts } from "./clean-start.ts";
import { parseRequirements, type NormalizedRequirement, type ParsedRequirements, type SchemaError } from "./requirements.ts";

export interface FactSource { path: string; sha256: string; locator?: string }
export interface ResolvedFact { id: string; value: string; source: FactSource }
/** The one approved target every later phase reads. Nothing in it is invented. */
export interface ApprovedTarget {
	board: string; boardRevision: string; part: string;
	facts: Record<string, ResolvedFact>;
	/** Package pins by fact id. */
	pins: Record<string, string>;
	/** Clock periods by fact id, in ns. */
	clockPeriodsNs: Record<string, number>;
}

/** `blocking` stops design generation. `assumption` is documented, does not stop it, and travels with the plan. */
export interface Finding { id: string; severity: "blocking" | "assumption"; subject: string; message: string }

export type AnalysisStatus = "ready" | "blocked" | "needs_structuring" | "invalid";
export interface Analysis {
	status: AnalysisStatus;
	parsed?: ParsedRequirements;
	target?: ApprovedTarget;
	findings: Finding[];
	schemaErrors?: SchemaError[];
	message?: string;
}

const PIN = /^[A-Z]{1,2}\d{1,2}$/;
const block = (id: string, subject: string, message: string): Finding => ({ id, severity: "blocking", subject, message });
const assume = (id: string, subject: string, message: string): Finding => ({ id, severity: "assumption", subject, message });

/** Turn the facts file into one approved target. Findings cover unsourced facts and gaps. */
export function resolveBoardFacts(facts: BoardFacts, blockingGapIds: string[] = []): { target: ApprovedTarget; findings: Finding[] } {
	const findings: Finding[] = [];
	const byId: Record<string, ResolvedFact> = {};
	for (const f of facts.facts) {
		if (byId[f.id]) { findings.push(block("duplicate_fact", f.id, `Fact ${f.id} is listed twice, so its value is ambiguous.`)); continue; }
		const s = f.source as Partial<FactSource> | undefined;
		if (!f.value) findings.push(block("empty_fact", f.id, `Fact ${f.id} has no value.`));
		if (!s?.path || !s.sha256) findings.push(block("unsourced_fact", f.id, `Fact ${f.id} has no source path and hash, so it cannot be treated as approved.`));
		byId[f.id] = { id: f.id, value: f.value, source: { path: s?.path ?? "", sha256: s?.sha256 ?? "", locator: (s as { locator?: string } | undefined)?.locator } };
	}
	const pins: Record<string, string> = {};
	const clockPeriodsNs: Record<string, number> = {};
	for (const f of Object.values(byId)) {
		if (f.id.endsWith("_pin")) pins[f.id] = f.value;
		if (f.id.endsWith("_period_ns")) {
			const n = Number(f.value);
			if (Number.isFinite(n) && n > 0) clockPeriodsNs[f.id] = n;
			else findings.push(block("bad_clock_fact", f.id, `Clock period fact ${f.id} is ${JSON.stringify(f.value)}, not a positive number of ns.`));
		}
	}
	for (const [id, pin] of Object.entries(pins)) {
		if (!PIN.test(pin)) findings.push(block("bad_pin_name", id, `Pin fact ${id} is ${JSON.stringify(pin)}, which is not a package pin name such as K22.`));
	}
	const owners = new Map<string, string[]>();
	for (const [id, pin] of Object.entries(pins)) owners.set(pin, [...(owners.get(pin) ?? []), id]);
	for (const [pin, ids] of owners) if (ids.length > 1) findings.push(block("duplicate_pin", ids.join("+"), `Pin ${pin} is assigned to ${ids.join(" and ")}. A package pin can serve one signal.`));
	for (const g of blockingGapIds) findings.push(block(g.startsWith("missing_fact:") ? "missing_fact" : "blocking_gap", g, `Unresolved board fact (${g}). Design generation cannot invent it.`));
	for (const g of facts.gaps) if (!g.blocking) findings.push(assume("documented_gap", g.id, `${g.id}: ${g.detail}`));
	return { target: { board: facts.target.board, boardRevision: facts.target.boardRevision, part: facts.target.part, facts: byId, pins, clockPeriodsNs }, findings };
}

const toSeconds = { s: 1, ms: 1e-3, us: 1e-6, ns: 1e-9 } as const;

/** Cross-check requirements against the approved target. Pure: same inputs, same findings. */
export function crossCheck(parsed: ParsedRequirements, target: ApprovedTarget, requiredGates: string[]): Finding[] {
	const { doc } = parsed;
	const out: Finding[] = [];

	// Target identity and revision.
	const revFact = target.facts.board_revision?.value;
	if (doc.target.boardRevision !== target.boardRevision) out.push(block("revision_mismatch", "board_revision", `The specification targets ${doc.target.board} revision ${doc.target.boardRevision}, but the approved board facts are for revision ${target.boardRevision}. Pins and clocks may differ between revisions.`));
	else if (revFact !== undefined && revFact !== target.boardRevision) out.push(block("revision_mismatch", "board_revision", `The board facts disagree with themselves: target revision ${target.boardRevision}, board_revision fact ${revFact}.`));
	if (doc.target.board !== target.board) out.push(block("board_mismatch", "board", `The specification targets ${doc.target.board}, the approved facts are for ${target.board}.`));
	if (doc.target.part !== target.part) out.push(block("part_mismatch", "part", `The specification targets part ${doc.target.part}, the approved facts name ${target.part}.`));

	// Clocks.
	if (doc.clocks.length === 0) out.push(block("missing_clock", "clocks", "The specification declares no clock. A clocked design needs at least one, with a source on the board or inside the design."));
	const clocks = new Map<string, number | undefined>();
	for (const c of doc.clocks) {
		let periodNs: number | undefined;
		if (c.source === "board") {
			periodNs = c.periodFact ? target.clockPeriodsNs[c.periodFact] : undefined;
			if (!c.periodFact || periodNs === undefined) out.push(block("missing_clock", c.name, `Clock ${c.name} comes from the board but ${c.periodFact ? `the board facts have no period ${c.periodFact}` : "names no period fact"}. The frequency cannot be assumed.`));
			for (const p of c.ports) if (!doc.ports.some(port => port.name === p && port.scope === "top")) out.push(block("missing_clock", c.name, `Clock ${c.name} uses port ${p}, which is not declared as a top-level port.`));
			if (periodNs !== undefined) {
				const stated = c.periodNs ?? (c.frequencyHz ? 1e9 / c.frequencyHz : undefined);
				if (stated !== undefined && Math.abs(stated - periodNs) / periodNs > 0.01) out.push(block("clock_mismatch", c.name, `The specification states ${c.name} as ${stated.toFixed(3)} ns, but the board provides ${periodNs} ns (${(1e3 / periodNs).toFixed(2)} MHz).`));
			}
		} else {
			periodNs = c.periodNs ?? (c.frequencyHz ? 1e9 / c.frequencyHz : undefined);
			if (periodNs === undefined) out.push(block("missing_clock", c.name, `Internal clock ${c.name} states no frequency or period.`));
		}
		clocks.set(c.name, periodNs);
	}

	// Ports, pins and I/O standards.
	const used = new Map<string, string>();
	for (const p of doc.ports) {
		const where = `port ${p.name}`;
		if (p.scope === "top") {
			if (p.internal) continue;
			if (!p.pins?.length) { out.push(block("unmapped_port", p.name, `Top-level ${where} has no pin and is not marked internal. Map it to a board pin or declare it internal.`)); continue; }
			if (p.pins.length !== p.width) out.push(block("unmapped_port", p.name, `Top-level ${where} is ${p.width} bits wide but lists ${p.pins.length} pin facts.`));
			for (const fact of p.pins) {
				const pin = target.pins[fact];
				if (pin === undefined) { out.push(block("unknown_pin", p.name, `${where} uses pin fact ${fact}, which is not in the approved board facts.`)); continue; }
				const prev = used.get(pin);
				if (prev && prev !== `${p.name}:${fact}`) out.push(block("duplicate_pin", p.name, `${where} and ${prev.split(":")[0]} both use pin ${pin}.`));
				used.set(pin, `${p.name}:${fact}`);
			}
			if (!p.ioStandard) out.push(block("missing_iostandard", p.name, `${where} names no I/O standard fact.`));
			else if (!target.facts[p.ioStandard]) out.push(block("missing_iostandard", p.name, `${where} uses I/O standard fact ${p.ioStandard}, which is not in the approved board facts.`));
		} else if (!p.connect) {
			out.push(block("unmapped_port", p.name, `Core ${where} has no connection. Say what drives or consumes it, or tie it with a documented reason.`));
		} else if (p.connect.startsWith("tie:")) {
			if (!p.note) out.push(block("undocumented_tie", p.name, `Core ${where} is tied (${p.connect}) without a documented reason.`));
			else out.push(assume("tied_port", p.name, `Core ${where} is tied to ${p.connect.slice(4)}: ${p.note}`));
		}
	}

	// Reset semantics.
	if (doc.resets.length === 0) out.push(block("missing_reset", "resets", "The specification declares no reset semantics."));
	for (const r of doc.resets) {
		const port = doc.ports.find(p => p.name === r.port && p.scope === r.scope);
		if (!port) out.push(block("missing_reset", r.name, `Reset ${r.name} names port ${r.port}, which is not declared in scope ${r.scope}.`));
		if (r.style !== "sync" && r.style !== "async") out.push(block("ambiguous_reset_style", r.name, `Reset ${r.name} does not say whether it is synchronous or asynchronous.`));
		if (r.polarity !== "high" && r.polarity !== "low") out.push(block("ambiguous_reset_polarity", r.name, `Reset ${r.name} has polarity ${JSON.stringify(r.polarity ?? null)}. It must be exactly high or low; the spec and facts must not leave it open.`));
		else if (r.assumed) out.push(assume("assumed_reset_polarity", r.name, `Reset ${r.name} is assumed active ${r.polarity}; the board facts record no electrical level for it. Hardware behaviour is unverified.`));
		if (r.scope === "top" && r.style === "async" && r.drives && !(r.synchronizerStages && r.synchronizerStages >= 2)) out.push(block("unsynchronized_reset", r.name, `Asynchronous reset ${r.name} drives ${r.drives} without a synchronizer of at least two flops.`));
	}

	// Rates.
	for (const rate of doc.rates) {
		const periodNs = clocks.get(rate.clock);
		if (!clocks.has(rate.clock)) { out.push(block("missing_clock", rate.name, `Rate ${rate.name} refers to clock ${rate.clock}, which is not declared.`)); continue; }
		if (periodNs === undefined) continue;
		const actual = rate.divider * periodNs * 1e-9;
		const wanted = rate.every.value * toSeconds[rate.every.unit as keyof typeof toSeconds];
		const tol = rate.tolerance ?? 0.001;
		if (Math.abs(actual - wanted) / wanted > tol) out.push(block("conflicting_rate", rate.name, `Rate ${rate.name} conflicts: divider ${rate.divider} at ${periodNs} ns gives one step every ${actual.toPrecision(5)} s, but the specification states ${wanted} s (tolerance ${(tol * 100).toFixed(2)}%).`));
	}

	// Every required gate needs at least one mandatory requirement that accepts on it.
	for (const gate of requiredGates) {
		if (!parsed.requirements.some((r: NormalizedRequirement) => r.mandatory && "gate" in r.acceptance && r.acceptance.gate === gate)) out.push(block("gate_uncovered", gate, `No mandatory requirement is accepted by required gate ${gate}.`));
	}
	return out;
}

export interface AnalyzeInput {
	specMarkdown: string;
	facts: BoardFacts;
	requiredGates: string[];
	/** Output of A0 blockingGaps, or manifest.blockingGaps. */
	blockingGaps: string[];
}

/** Parse, resolve and cross-check. `ready` means design generation may proceed unattended. */
export function analyzeSpec(input: AnalyzeInput): Analysis {
	const { target, findings } = resolveBoardFacts(input.facts, input.blockingGaps);
	const parsed = parseRequirements(input.specMarkdown, input.requiredGates);
	if (parsed.status === "needs_structuring") return { status: "needs_structuring", target, findings, message: parsed.message };
	if (parsed.status === "invalid") return { status: "invalid", target, findings, schemaErrors: parsed.errors, message: parsed.errors.map(e => `${e.path}: ${e.message}`).join("\n") };
	const all = [...findings, ...crossCheck(parsed, target, input.requiredGates)];
	return { status: all.some(f => f.severity === "blocking") ? "blocked" : "ready", parsed, target, findings: all };
}

export function renderFindings(findings: Finding[]): string {
	if (!findings.length) return "No findings.";
	return findings.map(f => `${f.severity === "blocking" ? "BLOCKING " : "assumption"}  ${f.id} [${f.subject}] ${f.message}`).join("\n");
}
