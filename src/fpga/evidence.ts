import type { CommandStep, StepRun, TurnVerdict, VerificationCheck, VerificationKind, VerificationSummary, Workflow } from "../shared/api.ts";

import { checkFromOutput, evaluateCompletion } from "./tool-output.ts";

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

const TOOL_KINDS: Record<string, VerificationKind> = { compile: "compile", lint: "lint", synth: "synthesis", run_sim: "simulation" };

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

/** Build unified verification evidence from interactive/agent check calls. */
export function buildToolVerification(hasSourceEdits: boolean, checks: readonly ToolCheckInput[], required?: readonly VerificationKind[], extra: ToolEvidenceExtra = {}): VerificationSummary {
	const out: VerificationCheck[] = [];
	const seen = new Set<string>();
	// Keep the latest outcome per (tool, target) without inventing unrun checks.
	for (let i = checks.length - 1; i >= 0; i--) {
		const item = checks[i]!;
		const key = `${item.tool}\0${item.target}\0${item.kind ?? ""}`;
		if (seen.has(key)) continue;
		seen.add(key);
		const name = item.target ? `${item.tool} ${item.target}` : item.tool;
		const firstLine = item.error?.split(/\r?\n/).find((line) => line.trim())?.trim();
		// The tool name decides first: a target path such as sim/tb.sv must not turn a compile into a simulation.
		const kind = item.kind ?? TOOL_KINDS[item.tool] ?? classifyCheckText(`${item.tool} ${item.target}`);
		// run_sim compiles before it simulates.
		const satisfies = item.passed ? [...new Set([...(item.satisfies ?? []), ...(kind === "simulation" ? ["compile" as const] : [])])] : [];
		const parsed = item.output ? checkFromOutput({ kind, name, command: item.command ?? name, output: item.output, exitCode: item.passed ? 0 : 1 }) : undefined;
		out.unshift({
			...parsed,
			stepId: `${item.tool}-${out.length + 1}`,
			name,
			kind,
			status: !item.passed ? "fail" : parsed?.status ?? "pass",
			command: item.command ?? name,
			expectation: "success",
			ms: 0,
			...(satisfies.length ? { satisfies } : {}),
			...(item.ranBeforeLastEdit ? { stale: true } : {}),
			...(item.passed ? {} : (parsed?.firstFailure ?? firstLine) ? { firstFailure: parsed?.firstFailure ?? firstLine! } : {}),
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
	return { ...summary, completion: gate.state, required: [...required], unverified: [...unverified, ...gate.missing.map((m) => `Required ${m}`)] };
}

/** The single verdict for a turn's edits. "passed" needs every required kind freshly passed and nothing freshly failed. */
export function turnVerdict(summary: VerificationSummary | undefined, opts: { hasEdits: boolean }): TurnVerdict {
	if (!opts.hasEdits) return { state: "not-applicable", passed: [], remaining: [] };
	const required = summary?.required ?? [];
	const checks = summary?.checks ?? [];
	const fresh = checks.filter((c) => !c.stale);
	const passed = [...new Set(fresh.filter((c) => c.status === "pass").flatMap((c) => [c.kind, ...(c.satisfies ?? [])]))];
	const remaining = required.filter((kind) => !passed.includes(kind));
	if (fresh.some((c) => c.status === "fail")) return { state: "failed", passed, remaining };
	if (fresh.length === 0) return { state: checks.length > 0 ? "stale" : "not-run", passed: [], remaining: [...required] };
	return { state: remaining.length === 0 && summary?.completion !== "unverified" ? "passed" : "incomplete", passed, remaining };
}
