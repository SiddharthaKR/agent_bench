import type { SimOutcome, CommandStep, StepRun, TurnVerdict, VerificationCheck, VerificationKind, VerificationSummary, Workflow } from "../shared/api.ts";

import { checkFromOutput, evaluateCompletion, isInconclusiveSim, simOutcomeFromText } from "./tool-output.ts";

function fill(text: string, vars: Record<string, string>): string {
	return text.replace(/\{([^{}]+)\}/g, (match, name: string) => Object.hasOwn(vars, name) ? vars[name]! : match);
}

function commandText(step: CommandStep, vars: Record<string, string>): string {
	if (step.projectCommand) return `project:${fill(step.projectCommand, vars)}`;
	return (step.command ?? []).map((part) => fill(part, vars)).join(" ");
}

export function classifyCheckText(text: string): VerificationKind {
	const lower = text.toLowerCase();
	if (/\b(?:timing|slack|sta)\b/.test(lower)) return "timing";
	if (/\b(?:implement|implementation|impl_\d|place|route|bitstream)\b/.test(lower)) return "implementation";
	if (/\b(?:synth|synthesis|yosys)\b/.test(lower)) return "synthesis";
	if (/\b(?:lint|verilator|svlint)\b/.test(lower)) return "lint";
	if (/\b(?:sim|simulate|simulation|run_sim|vvp|xsim|vsim)\b/.test(lower)) return "simulation";
	if (/\b(?:compile|build|iverilog|xvlog|vlog)\b/.test(lower)) return "compile";
	return "command";
}

// RV6: tcl_check is a plain command run against a sample report; its file name (check_timing.tcl) must not make it timing.
const TOOL_KINDS: Record<string, VerificationKind> = { compile: "compile", lint: "lint", synth: "synthesis", run_sim: "simulation", tcl_check: "command" };

export function classifyVerificationKind(step: CommandStep): VerificationKind {
	return classifyCheckText(`${step.id} ${step.name} ${step.projectCommand ?? ""} ${(step.command ?? []).join(" ")}`);
}

export function summarizeChecks(checks: VerificationCheck[], extraUnverified: readonly string[] = []): VerificationSummary {
	const unverified = [
		...checks.filter((check) => check.status === "not_run").map((check) => `${check.name}: NOT RUN`),
		...extraUnverified,
	];
	const overall: VerificationSummary["overall"] = checks.some((check) => check.status === "fail")
		? "fail"
		: checks.length > 0 && unverified.length === 0 && checks.every((check) => check.status === "pass")
			? "pass"
			: "incomplete";
	return { overall, checks, unverified };
}

function verificationStatus(run: StepRun | undefined): VerificationCheck["status"] {
	if (!run || run.status === "waiting" || run.status === "skipped") return "not_run";
	if (run.status === "running") return "running";
	if (run.status === "failed") return "fail";
	return "pass";
}

export function buildWorkflowVerification(workflow: Workflow, runs: readonly StepRun[], vars: Record<string, string> = workflow.vars): VerificationSummary {
	const byId = new Map(runs.map((run) => [run.stepId, run]));
	const checks: VerificationCheck[] = [];
	for (const step of workflow.steps) {
		if (step.type !== "command") continue;
		const run = byId.get(step.id);
		const status = verificationStatus(run);
		const firstLine = run?.text.split(/\r?\n/).find((line) => line.trim())?.trim();
		checks.push({
			stepId: step.id,
			name: step.name,
			kind: classifyVerificationKind(step),
			status,
			command: commandText(step, vars),
			expectation: step.expectFailure ? "failure" : "success",
			ms: run?.ms ?? 0,
			...(status === "fail" && firstLine ? { firstFailure: firstLine } : {}),
		});
	}
	return summarizeChecks(checks);
}

export interface ToolCheckInput {
	buildEvidence?: import("../shared/api.ts").BuildEvidence;
	incomplete?: boolean;
	tool: string;
	target: string;
	passed: boolean;
	error?: string;
	ranBeforeLastEdit?: boolean;
	/** Raw tool output; parsed for timing, utilization and the first error when present. */
	output?: string;
	/** Exact command to rerun this check, when the run recorded one. */
	command?: string;
	/** Overrides the kind the tool name implies (vivado_build depends on its stage). */
	kind?: VerificationKind;
	/** Further kinds a passing run satisfies. */
	satisfies?: VerificationKind[];
	/** Files the check used. Undefined = not recorded (coverage not enforced); [] = recorded but none known (covers nothing). */
	inputs?: readonly string[];
	/** What a simulation really established; read before the output text. */
	simOutcome?: SimOutcome;
}

export interface ToolEvidenceExtra {
	changedFiles?: string[];
	checkpoint?: string;
}

/** Default required checks for an edit: compile and simulation for RTL, nothing declared otherwise. */
export function defaultRequiredChecks(changedFiles: readonly string[]): VerificationKind[] {
	const rtl = changedFiles.some((f) => /\.(?:s?vh?|vhdl?)$/i.test(f));
	const constraints = changedFiles.some((f) => /\.(?:xdc|sdc)$/i.test(f));
	return [...(rtl ? ["compile", "simulation"] as const : []), ...(constraints ? ["implementation"] as const : [])];
}

const RTL_RE = /\.(?:s?vh?|vhdl?)$/i;
const CONSTRAINT_RE = /\.(?:xdc|sdc)$/i;

/** Full-path form used to compare edited files with check inputs: no basename or substring matching. */
export function normalizeInput(file: string): string {
	return file.trim().replace(/\\/g, "/").replace(/^(?:\.\/)+/, "").replace(/\/{2,}/g, "/");
}

/**
 * Edited files that no fresh passing check of a required kind covered. Compile and simulation must have used
 * every edited HDL file; implementation and timing every edited constraint file. A check with unknown
 * inputs (undefined, e.g. shell or custom tools) or an empty list covers nothing.
 */
export function inputCoverage(checks: readonly VerificationCheck[], changedFiles: readonly string[], required: readonly VerificationKind[]): { kind: VerificationKind; files: string[]; reason?: string }[] {
	const out: { kind: VerificationKind; files: string[]; reason?: string }[] = [];
	for (const kind of required) {
		const pattern = kind === "compile" || kind === "simulation" ? RTL_RE : kind === "implementation" || kind === "timing" ? CONSTRAINT_RE : undefined;
		if (!pattern) continue;
		const edited = changedFiles.filter((f) => pattern.test(f));
		const covering = checks.filter((c) => !c.stale && c.status === "pass" && (c.kind === kind || c.satisfies?.includes(kind)));
		if (edited.length === 0) continue;
		const used = new Set(covering.flatMap((c) => c.inputs ?? []));
		const files = edited.filter((f) => !used.has(normalizeInput(f)));
		if (files.length) out.push({ kind, files, ...(covering.some((c) => !c.inputs) ? { reason: "coverage unknown for shell or custom checks" } : {}) });
	}
	return out;
}

/** Build unified verification evidence from interactive/agent check calls. */
export function buildToolVerification(hasSourceEdits: boolean, checks: readonly ToolCheckInput[], required?: readonly VerificationKind[], extra: ToolEvidenceExtra = {}): VerificationSummary {
	const out: VerificationCheck[] = [];
	const seen = new Set<string>();
	// Keep the latest outcome per (tool, target) without inventing unrun checks.
	for (let i = checks.length - 1; i >= 0; i--) {
		let item = checks[i]!;
		if (item.buildEvidence) {
			const job = item.buildEvidence;
			item = { ...item, passed: job.status === "passed", incomplete: ["pending", "incomplete", "stale"].includes(job.status), ranBeforeLastEdit: item.ranBeforeLastEdit || job.status === "stale", inputs: job.inputs,
				kind: job.stage === "synth" ? "synthesis" : "implementation", satisfies: job.stage === "bitstream" ? ["timing"] : [] };
		}
		const key = item.buildEvidence ? `vivado\0${item.buildEvidence.top}\0${item.buildEvidence.stage}` : `${item.tool}\0${item.target}\0${item.kind ?? ""}`;
		if (seen.has(key)) continue;
		seen.add(key);
		const name = item.target ? `${item.tool} ${item.target}` : item.tool;
		const firstLine = item.error?.split(/\r?\n/).find((line) => line.trim())?.trim();
		// The tool name decides first: a target path such as sim/tb.sv must not turn a compile into a simulation.
		const kind = item.kind ?? TOOL_KINDS[item.tool] ?? classifyCheckText(`${item.tool} ${item.target}`);
		// run_sim compiles before it simulates.
		const satisfies = item.passed ? [...new Set([...(item.satisfies ?? []), ...(kind === "simulation" ? ["compile" as const] : [])])] : [];
		const simOutcome = kind === "simulation" ? item.simOutcome ?? simOutcomeFromText(item.output ?? "", item.passed) : undefined;
		const parsed = item.output || simOutcome ? checkFromOutput({ kind, name, command: item.command ?? name, output: item.output ?? "", exitCode: item.passed ? 0 : 1, ...(simOutcome ? { simOutcome } : {}) }) : undefined;
		const inconclusive = isInconclusiveSim(simOutcome);
		out.unshift({
			...parsed,
			stepId: `${item.tool}-${out.length + 1}`,
			name,
			kind,
			status: item.incomplete ? (item.buildEvidence?.status === "pending" ? "running" : "not_run") : inconclusive ? "not_run" : !item.passed ? "fail" : parsed?.status ?? "pass",
			command: item.command ?? name,
			expectation: "success",
			ms: 0,
			...(satisfies.length ? { satisfies } : {}),
			...(item.ranBeforeLastEdit ? { stale: true } : {}),
			...(item.buildEvidence ? { buildEvidence: item.buildEvidence } : {}),
			...(item.inputs ? { inputs: [...new Set(item.inputs.map(normalizeInput))] } : {}),
			...(item.passed || inconclusive ? {} : (parsed?.firstFailure ?? firstLine) ? { firstFailure: parsed?.firstFailure ?? firstLine! } : {}),
		});
	}
	const hasFresh = checks.some((item) => !item.ranBeforeLastEdit);
	const unverified: string[] = [];
	if (hasSourceEdits && !hasFresh) {
		unverified.push(checks.length > 0 ? "Verification after last edit: NOT RUN (stale)" : "Verification after last edit: NOT RUN");
	}
	const repro = [...checks].reverse().find((item) => item.command)?.command;
	const base = summarizeChecks(out, unverified);
	const summary: VerificationSummary = {
		...base,
		...(extra.changedFiles?.length ? { changedFiles: extra.changedFiles } : {}),
		...(extra.checkpoint ? { checkpoint: extra.checkpoint } : {}),
		...(repro ? { reproduction: repro } : {}),
	};
	if (!required || !hasSourceEdits) return summary;
	// Stale checks (before the last edit) cannot satisfy the gate.
	const fresh = buildToolVerification(false, checks.filter((item) => !item.ranBeforeLastEdit));
	const gate = evaluateCompletion(fresh, { sourceEdit: hasSourceEdits, required });
	const uncovered = inputCoverage(out, extra.changedFiles ?? [], required);
	return { ...summary, completion: uncovered.length ? "unverified" : gate.state, required: [...required], unverified: [...unverified, ...gate.missing.map((m) => `Required ${m}`), ...uncovered.map((u) => `Required ${u.kind}: no coverage of ${u.files.join(", ")}${u.reason ? ` (${u.reason})` : ""}`)] };
}

/** The single verdict for a turn's edits. "passed" needs every required kind freshly passed and nothing freshly failed. */
export function turnVerdict(summary: VerificationSummary | undefined, opts: { hasEdits: boolean }): TurnVerdict {
	if (!opts.hasEdits) return { state: "not-applicable", passed: [], remaining: [] };
	const required = summary?.required ?? [];
	const checks = summary?.checks ?? [];
	const fresh = checks.filter((c) => !c.stale);
	const passed = [...new Set(fresh.filter((c) => c.status === "pass").flatMap((c) => [c.kind, ...(c.satisfies ?? [])]))];
	const uncovered = inputCoverage(checks, summary?.changedFiles ?? [], required.filter((kind) => passed.includes(kind)));
	const remaining = required.filter((kind) => !passed.includes(kind) || uncovered.some((u) => u.kind === kind));
	const cover = uncovered.length ? { uncovered } : {};
	if (fresh.some((c) => c.status === "fail")) return { state: "failed", passed, remaining, ...cover };
	if (fresh.length === 0) return { state: checks.length > 0 ? "stale" : "not-run", passed: [], remaining: [...required] };
	return { state: remaining.length === 0 && summary?.completion !== "unverified" && fresh.every(c => c.status === "pass") ? "passed" : "incomplete", passed, remaining, ...cover };
}
