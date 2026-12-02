import type { CommandStep, StepRun, VerificationCheck, VerificationKind, VerificationSummary, Workflow } from "../shared/api.ts";

function fill(text: string, vars: Record<string, string>): string {
	return text.replace(/\{([^{}]+)\}/g, (match, name: string) => Object.hasOwn(vars, name) ? vars[name]! : match);
}

function commandText(step: CommandStep, vars: Record<string, string>): string {
	if (step.projectCommand) return `project:${fill(step.projectCommand, vars)}`;
	return (step.command ?? []).map((part) => fill(part, vars)).join(" ");
}

export function classifyVerificationKind(step: CommandStep): VerificationKind {
	const text = `${step.id} ${step.name} ${step.projectCommand ?? ""} ${(step.command ?? []).join(" ")}`.toLowerCase();
	if (/\b(?:timing|slack|sta)\b/.test(text)) return "timing";
	if (/\b(?:implement|implementation|impl_\d|place|route|bitstream)\b/.test(text)) return "implementation";
	if (/\b(?:synth|synthesis|yosys)\b/.test(text)) return "synthesis";
	if (/\b(?:lint|verilator|svlint)\b/.test(text)) return "lint";
	if (/\b(?:sim|simulate|simulation|vvp|xsim|vsim)\b/.test(text)) return "simulation";
	if (/\b(?:compile|build|iverilog|xvlog|vlog)\b/.test(text)) return "compile";
	return "command";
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
	const unverified = checks.filter((check) => check.status === "not_run").map((check) => `${check.name}: NOT RUN`);
	const overall: VerificationSummary["overall"] = checks.some((check) => check.status === "fail")
		? "fail"
		: checks.length > 0 && checks.every((check) => check.status === "pass")
			? "pass"
			: "incomplete";
	return { overall, checks, unverified };
}
