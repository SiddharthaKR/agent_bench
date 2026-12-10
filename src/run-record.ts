import { createHash } from "node:crypto";
import { addHintCounts, type HintCounts, type TraceHints } from "./hint-delivery.ts";
import { readTraceLedger, totalRequests, type RequestAttempt, type RequestTotal, type TraceLedger } from "./trace-ledger.ts";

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

/** What the private judge said, and which files it judged. Absent when the task has no independent judge. */
export interface IndependentEvidence {
	/** The task has an independent judge, so its verdict is required for a verified solve. */
	required: boolean;
	/** The judge's raw verdict: "PASS", a failure text, "skipped: ..." or undefined when it never ran. */
	verdict?: string;
	/** Revision of the files the judge read. */
	judgedRevision?: string;
	/** Revision of the files the run delivered. A judged revision that differs makes the verdict stale. */
	deliveredRevision?: string;
	/** Require both revisions to be recorded. Off only when replaying old artifacts that never recorded them. */
	requireRevision?: boolean;
}

export type IndependentState = "not required" | "pass" | "fail" | "missing" | "skipped" | "stale";
/** verified: solved. failed: ran and did not solve. unknown: required evidence is missing, skipped or stale. invalid: lost to infrastructure, not a budgeted failure. */
export type TrialStatus = "verified" | "failed" | "unknown" | "invalid";

export interface FinalVerdict {
	/** The workflow's own claim, kept apart from the final result. */
	claimed: boolean;
	/** The claim held on the public gates alone. */
	publicVerified: boolean;
	independent: IndependentState;
	/** The final result. A missing, failed, skipped or stale required check never yields true. */
	verified: boolean;
	/** The public gates verified a claim that the independent judge rejected. */
	falseClaim: boolean;
	status: TrialStatus;
	reasons: string[];
}

/**
 * The evaluator's final verdict. The workflow claim and its public gates are kept; when the task has an independent
 * judge its passing verdict, on the delivered files, is also required. Without a judge the claim and gates decide.
 */
export function finalVerdict(input: { claimed: boolean; required: readonly string[]; gates: readonly GateResult[]; deliveredRevision?: string; independent?: IndependentEvidence; completed?: boolean; invalid?: string }): FinalVerdict {
	const pub = gatedVerdict({ claimed: input.claimed, required: input.required, gates: input.gates, deliveredRevision: input.deliveredRevision });
	const reasons = [...pub.reasons];
	const ind = input.independent;
	let independent: IndependentState = "not required";
	if (ind?.required) {
		const verdict = ind.verdict?.trim();
		if (!verdict) { independent = "missing"; reasons.push("independent judge produced no verdict"); }
		else if (/^skipped\b/i.test(verdict)) { independent = "skipped"; reasons.push(`independent judge ${verdict}`); }
		else if (ind.requireRevision !== false && (!ind.judgedRevision || !ind.deliveredRevision)) { independent = "stale"; reasons.push("independent judge did not record the revision it judged"); }
		else if (ind.judgedRevision && ind.deliveredRevision && ind.judgedRevision !== ind.deliveredRevision) { independent = "stale"; reasons.push(`independent judge saw revision ${ind.judgedRevision.slice(0, 12)}, delivered ${ind.deliveredRevision.slice(0, 12)}`); }
		else if (verdict === "PASS") independent = "pass";
		else { independent = "fail"; reasons.push("independent judge failed"); }
	}
	const completed = input.completed !== false;
	if (!completed) reasons.push("workflow did not finish");
	// With a judge the claim is evidence, not the result: the judge on the delivered files plus intact public gates decide.
	const gatesOk = input.required.length === 0 || gatedVerdict({ claimed: true, required: input.required, gates: input.gates, deliveredRevision: input.deliveredRevision }).verified;
	const verified = !input.invalid && completed && (ind?.required ? independent === "pass" && gatesOk : pub.verified);
	const publicVerified = pub.verified && completed;
	const falseClaim = publicVerified && independent === "fail";
	const unknownJudge = independent === "missing" || independent === "skipped" || independent === "stale";
	const status: TrialStatus = input.invalid ? "invalid" : verified ? "verified" : unknownJudge && gatesOk && completed ? "unknown" : "failed";
	return { claimed: input.claimed, publicVerified, independent, verified, falseClaim, status, reasons: input.invalid ? [`invalid trial: ${input.invalid}`, ...reasons] : reasons };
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

/** Null counts are unknown (a trace was missing), never zero. */
export interface HintDelivery {
	source: "traces" | "unknown";
	prompt: HintCounts | null;
	toolResult: HintCounts | null;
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
	/** The independent judge's evidence; when it is required, the record's verified follows it. */
	independent?: IndependentEvidence;
	/** The workflow ran to its end. A workflow that stopped or failed cannot yield a verified result. */
	completed?: boolean;
	/** Why the trial was lost to infrastructure (server down, host crash). Not set for a timeout or other budgeted failure. */
	invalid?: string;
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
	/**
	 * Hints found in requests that were sent, read from the traces, by scope: the task prompt (workflow retry hints)
	 * and tool results. Independent of the funnel's own counts. Added with E3; older records lack it.
	 */
	hintDelivery?: HintDelivery;
	requests: { total: number; incomplete: boolean; outputTokens: number | null; flags: string[] };
	terminalReason: string;
	verdict: { claimed: boolean; verified: boolean; reasons: string[]; requiredChecks: string[]; deliveredRevision?: string; checkedRevisions: string[];
		/** Added with R2. Records written earlier lack these; reconcile them offline. */
		publicVerified?: boolean; independent?: IndependentState; falseClaim?: boolean; status?: TrialStatus; invalidReason?: string };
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
	const hintDelivery = flags.errorHints === true || input.hintFunnel ? hintDeliveryOf(ledgers) : undefined;
	const required = [...(input.requiredChecks ?? [])];
	const verdict = finalVerdict({ claimed: input.claimed === true, required, gates: input.gates ?? [], deliveredRevision: input.deliveredRevision, independent: input.independent, completed: input.completed, invalid: input.invalid });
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
		...(hintDelivery ? { hintDelivery } : {}),
		requests: { total: requests.total, incomplete: requests.incomplete, outputTokens: requests.outputTokens, flags: requests.flags },
		terminalReason: input.terminalReason,
		verdict: { claimed: input.claimed === true, verified: verdict.verified, reasons: verdict.reasons, requiredChecks: required, deliveredRevision: input.deliveredRevision, checkedRevisions: [...new Set((input.gates ?? []).map(g => g.revision).filter((r): r is string => !!r))],
			publicVerified: verdict.publicVerified, independent: verdict.independent, falseClaim: verdict.falseClaim, status: verdict.status, ...(input.invalid ? { invalidReason: input.invalid } : {}) },
		artifacts: input.artifacts ?? [],
	};
}

function hintDeliveryOf(ledgers: TraceLedger[]): HintDelivery {
	if (!ledgers.length || ledgers.some(l => !l.hints)) return { source: "unknown", prompt: null, toolResult: null };
	const sum = (pick: (hints: TraceHints) => HintCounts) => ledgers.reduce((total, l) => addHintCounts(total, pick(l.hints!)), { library: 0, rule: 0 });
	return { source: "traces", prompt: sum(h => h.prompt), toolResult: sum(h => h.toolResult) };
}

/** Sum when every value is known; null (unknown) when any is missing. Zero is a real value. */
function sumKnown(values: (number | undefined)[]): number | null {
	if (!values.length || values.some(v => typeof v !== "number")) return values.length ? null : 0;
	return (values as number[]).reduce((a, b) => a + b, 0);
}
