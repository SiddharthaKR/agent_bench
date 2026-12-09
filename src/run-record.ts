import { createHash } from "node:crypto";
import { readTraceLedger, totalRequests, type RequestAttempt, type RequestTotal } from "./trace-ledger.ts";

export function hashJson(value: unknown): string {
	return createHash("sha256").update(JSON.stringify(value) ?? "null").digest("hex");
}

export interface GateResult { id: string; passed: boolean; revision?: string }

/**
 * A result is verified only when it was claimed and every required gate has a passing result on the
 * revision that was delivered. A failed, missing or stale gate, or an unknown delivered revision, withholds it.
 */
export function gatedVerdict(input: { claimed: boolean; required: readonly string[]; gates: readonly GateResult[]; deliveredRevision?: string }): { verified: boolean; reasons: string[] } {
	const reasons: string[] = [];
	if (input.required.length && !input.deliveredRevision) reasons.push("delivered revision unknown");
	for (const id of input.required) {
		const gate = input.gates.findLast(g => g.id === id);
		if (!gate) reasons.push(`required gate ${id} has no result`);
		else if (!gate.passed) reasons.push(`required gate ${id} failed`);
		else if (!gate.revision) reasons.push(`required gate ${id} did not record the revision it checked`);
		else if (input.deliveredRevision && gate.revision !== input.deliveredRevision) reasons.push(`required gate ${id} checked revision ${gate.revision.slice(0, 12)}, delivered ${input.deliveredRevision.slice(0, 12)}`);
	}
	return { verified: input.claimed && reasons.length === 0, reasons: input.claimed ? reasons : [] };
}

export interface FeatureDelivery { enabled: boolean; /** Lines or checks actually delivered; null when a run's trace cannot say. */ delivered: number | null }

/**
 * How far error hints got in one run, stage by stage. A null count or result is unknown, not zero: an evaluator
 * fills the two pass stages, and a run whose hints were off has no funnel.
 */
export interface HintFunnel {
	/** Failed checks whose output the detectors could read. */
	eligible: number | null;
	/** Hints produced. */
	generated: number | null;
	/** Hints given to a repair worker in its prompt. */
	delivered: number | null;
	/** Workers given a hinted report that then saved an edit to their outputs. */
	relevantEdit: number | null;
	/** The workflow finished with its own checks passing. */
	publicPass: boolean | null;
	/** The separate judge passed. */
	independentPass: boolean | null;
}

export interface RunRecordInput {
	runId: string;
	startedAt: string;
	endedAt?: string;
	sourceHash?: string;
	fixtureHash?: string;
	/** Effective server alias and model that did the work. */
	server: string;
	model: string;
	modelDigest?: string | null;
	sampling?: { temperature?: number; maxTokens?: number; think?: boolean; timeScale?: number };
	toolMode?: string;
	promptHash?: string;
	configHash?: string;
	budgets?: { maxSeconds?: number; maxTurns?: number; maxRequests?: number };
	/** Switches that were on, by name. Delivery is read from the traces. */
	flags?: { errorHints?: boolean; compileAfterEdit?: boolean; cheapFirst?: boolean; [name: string]: boolean | undefined };
	attempts: (RequestAttempt & { strategy?: string })[];
	terminalReason: string;
	claimed?: boolean;
	requiredChecks?: readonly string[];
	gates?: readonly GateResult[];
	deliveredRevision?: string;
	/** Paths to the raw artifacts (traces, workflow state, results) that back this record. */
	artifacts?: string[];
	/** Counts from the workflow run state, and the two pass results when the caller knows them. */
	hintFunnel?: Partial<HintFunnel>;
}

export interface RunRecord {
	schema: 1;
	runId: string;
	startedAt: string;
	endedAt?: string;
	source: { sourceHash?: string; fixtureHash?: string };
	model: { server: string; model: string; modelDigest?: string | null };
	sampling: NonNullable<RunRecordInput["sampling"]>;
	toolMode?: string;
	promptHash?: string;
	configHash?: string;
	budgets: NonNullable<RunRecordInput["budgets"]>;
	features: Record<string, FeatureDelivery>;
	/** Present when error hints were on or counted. */
	hintFunnel?: HintFunnel;
	requests: { total: number; incomplete: boolean; outputTokens: number | null; flags: string[] };
	terminalReason: string;
	verdict: { claimed: boolean; verified: boolean; reasons: string[]; requiredChecks: string[]; deliveredRevision?: string; checkedRevisions: string[] };
	artifacts: string[];
}

/** The one place a run's metadata is assembled; workflow runs and the project evaluator both call it. */
export function buildRunRecord(input: RunRecordInput): RunRecord {
	const requests: RequestTotal = totalRequests(input.attempts.map((a, i) => ({ id: a.id ?? String(i + 1), traceDir: a.traceDir, modelCalls: a.modelCalls })));
	const ledgers = input.attempts.map(a => readTraceLedger(a.traceDir));
	const features: Record<string, FeatureDelivery> = {};
	// A switch the caller did not name is read from what the workers recorded at the end of their runs.
	const seen = (pick: (l: (typeof ledgers)[number]) => boolean | undefined) => ledgers.some(l => pick(l) === true) ? true : ledgers.some(l => pick(l) === false) ? false : undefined;
	const flags = { errorHints: seen(l => l.features?.errorHints?.enabled), compileAfterEdit: seen(l => l.features?.compileAfterEdit?.enabled), ...input.flags };
	if (flags.errorHints !== undefined) features.errorHints = { enabled: flags.errorHints, delivered: sumKnown(ledgers.map(l => l.features?.errorHints?.delivered)) };
	if (flags.compileAfterEdit !== undefined) features.compileAfterEdit = { enabled: flags.compileAfterEdit, delivered: sumKnown(ledgers.map(l => l.features?.compileAfterEdit?.checks)) };
	if (flags.cheapFirst !== undefined) features.cheapFirst = { enabled: flags.cheapFirst, delivered: input.attempts.filter(a => a.strategy === "cheap first").length };
	for (const [name, enabled] of Object.entries(flags)) if (enabled !== undefined && !(name in features)) features[name] = { enabled, delivered: null };
	const required = [...(input.requiredChecks ?? [])];
	const verdict = gatedVerdict({ claimed: input.claimed === true, required, gates: input.gates ?? [], deliveredRevision: input.deliveredRevision });
	return {
		schema: 1,
		runId: input.runId,
		startedAt: input.startedAt,
		...(input.endedAt ? { endedAt: input.endedAt } : {}),
		source: { sourceHash: input.sourceHash, fixtureHash: input.fixtureHash },
		model: { server: input.server, model: input.model, ...(input.modelDigest !== undefined ? { modelDigest: input.modelDigest } : {}) },
		sampling: input.sampling ?? {},
		...(input.toolMode ? { toolMode: input.toolMode } : {}),
		promptHash: input.promptHash,
		configHash: input.configHash,
		budgets: input.budgets ?? {},
		features,
		...(flags.errorHints === true || input.hintFunnel ? { hintFunnel: { eligible: null, generated: null, delivered: null, relevantEdit: null, publicPass: null, independentPass: null, ...input.hintFunnel } } : {}),
		requests: { total: requests.total, incomplete: requests.incomplete, outputTokens: requests.outputTokens, flags: requests.flags },
		terminalReason: input.terminalReason,
		verdict: { claimed: input.claimed === true, verified: verdict.verified, reasons: verdict.reasons, requiredChecks: required, deliveredRevision: input.deliveredRevision, checkedRevisions: [...new Set((input.gates ?? []).map(g => g.revision).filter((r): r is string => !!r))] },
		artifacts: input.artifacts ?? [],
	};
}

/** Sum when every value is known; null (unknown) when any is missing. Zero is a real value. */
function sumKnown(values: (number | undefined)[]): number | null {
	if (!values.length || values.some(v => typeof v !== "number")) return values.length ? null : 0;
	return (values as number[]).reduce((a, b) => a + b, 0);
}
