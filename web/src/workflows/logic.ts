import type { AgentStep, CommandStep, CsvPlotStep, SpecialStep, StepRun, StepRunStatus, Workflow, WorkflowEvent, WorkflowRunState, WorkflowStep } from "../../../src/shared/api.ts";
export { setStepSwitch } from "../../../src/workflow-settings.ts";

export interface RunView {
	question?: Extract<WorkflowEvent, { type: "question" }>;
	id: string;
	workflow: Workflow;
	folder: string;
	state?: WorkflowRunState;
	lines: Record<string, string>;
	lastCommand?: { name: string; result: StepRun };
}

export function applyRunEvent(prior: RunView, event: WorkflowEvent): RunView {
	if (event.type === "question") return { ...prior, question: event.answer === null && event.pending !== false ? event : undefined };
	if (event.type === "line") return { ...prior, lines: { ...prior.lines, [event.stepId]: event.text } };
	let lastCommand = prior.lastCommand;
	const lines = { ...prior.lines };
	for (const result of event.state.steps) {
		const before = prior.state?.steps.find((item) => item.stepId === result.stepId);
		if (result.status === "running" && (before?.status !== "running" || before.round !== result.round)) delete lines[result.stepId];
		if (result.status !== "passed" && result.status !== "failed") continue;
		const step = prior.workflow.steps.find((item) => item.id === result.stepId);
		if (step && step.type !== "agent" && (!before || before.status !== result.status || before.round !== result.round || before.text !== result.text || before.ms !== result.ms)) lastCommand = { name: step.name, result };
	}
	const pending = event.state.pendingQuestions?.[0];
	return { ...prior, state: event.state, lines, lastCommand, question: pending
		? { type: "question", ...pending }
		: event.state.status === "waiting" && !event.state.pendingQuestions ? prior.question : undefined };
}

export function parseCommand(text: string): string[] {
	const args: string[] = [];
	let word = "";
	let quoted = false;
	let started = false;
	for (let i = 0; i < text.length; i++) {
		const char = text[i]!;
		if (char === "\\" && (text[i + 1] === '"' || text[i + 1] === "\\")) {
			word += text[++i];
			started = true;
		} else if (char === '"') {
			quoted = !quoted;
			started = true;
		} else if (/\s/.test(char) && !quoted) {
			if (started) args.push(word);
			word = "";
			started = false;
		} else {
			word += char;
			started = true;
		}
	}
	if (started) args.push(word);
	return args;
}

export function commandToText(command: readonly string[]): string {
	return command.map((arg) => {
		const escaped = arg.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
		return !arg || /[\s"]/.test(arg) ? `"${escaped}"` : escaped;
	}).join(" ");
}

export function nextId(prefix: string, ids: readonly string[]): string {
	let n = 1;
	while (ids.includes(`${prefix}-${n}`)) n++;
	return `${prefix}-${n}`;
}

export function removeStep(steps: readonly WorkflowStep[], id: string): WorkflowStep[] {
	return steps.filter((step) => step.id !== id).map((step) => {
		if (step.onFail?.goTo !== id) return step;
		const { onFail: _, ...rest } = step;
		return rest;
	});
}

export function countRuns(steps: readonly WorkflowStep[], results: readonly StepRun[]): { agent: number; command: number } {
	const counts = { agent: 0, command: 0 };
	for (const result of results) {
		if (result.status !== "passed" && result.status !== "failed") continue;
		const step = steps.find((item) => item.id === result.stepId);
		if (step?.type === "agent") counts.agent++;
		else if (step) counts.command++;
	}
	return counts;
}

export function stepStatus(status: StepRunStatus = "waiting", enabled = true): { text: string; tone: string } {
	if (!enabled) return { text: "Skipped (disabled)", tone: "muted" };
	const words = { waiting: "Waiting", running: "Running", passed: "Passed", kept: "Kept", skipped: "Skipped", failed: "Failed" };
	return { text: words[status], tone: status === "running" ? "tone-warn" : status === "failed" ? "tone-bad" : status === "waiting" || status === "skipped" ? "muted" : "tone-ok" };
}

export function canResumePastRun(status: string): boolean {
	return status === "interrupted" || status === "paused";
}

export function runStatus(state: WorkflowRunState | undefined, steps: readonly { id: string }[]): { text: string; tone: string } {
	const n = Math.max(1, steps.findIndex((step) => step.id === state?.current) + 1);
	switch (state?.status as string | undefined) {
		case "waiting": return { text: "Waiting for you", tone: "tint" };
		case "running": return { text: `Running step ${n} of ${steps.length}, round ${state?.round ?? 1}`, tone: "warn" };
		case "paused": return { text: `Paused before step ${n}`, tone: "tint" };
		case "interrupted": return { text: "Interrupted", tone: "warn" };
		case "done": return { text: `Finished in ${state?.round ?? 1} round(s)`, tone: "ok" };
		case "failed": return { text: "Stopped, a step failed", tone: "bad" };
		case "stopped": return state?.stoppedAtStep ? { text: `Stopped at step ${state.stoppedAtStep}`, tone: "ok" } : { text: "Stopped by you", tone: "bad" };
		default: return { text: "Ready", tone: "" };
	}
}

/** Short word for a step's kind, for cards and the graph. */
export function stepKind(step: WorkflowStep): string {
	return { agent: "Agent", command: "Command", judge: "VerilogEval judge", raw: "Raw model", csv_plot: "CSV plot", research: "Research" }[step.type] ?? "Special";
}

/** The second line under a step's name. */
export function stepDetail(step: WorkflowStep): string {
	if (step.type === "agent") return (step as AgentStep).agent;
	if (step.type === "command") {
		const cmd = step as CommandStep;
		if (cmd.projectCommand?.trim()) return `project.json: ${cmd.projectCommand.trim()}`;
		return cmd.command?.[0] ? commandToText(cmd.command) : "No command";
	}
	if (step.type === "csv_plot") return (step as CsvPlotStep).path || "No CSV file";
	if (step.type === "research") return (step as import("../../../src/shared/api.ts").ResearchStep).query || "No query";
	return (step as SpecialStep).file ?? "{design}";
}

/** A blank step of the given type that keeps the shared fields. A judge has no onFail. */
export function changeStepType(step: WorkflowStep, type: WorkflowStep["type"], agent: string): WorkflowStep {
	const { id, name, onFail, pause, once, afterFailure, enabled } = step;
	const base = { id, name, onFail, pause, once, afterFailure, enabled };
	if (type === "agent") return { ...base, type, agent, task: "" };
	if (type === "command") return { ...base, type, command: [], timeoutSec: 60 };
	if (type === "raw") return { ...base, type };
	if (type === "csv_plot") return { ...base, type, path: "", columns: [] };
	if (type === "research") return { ...base, type, query: "", tools: [] };
	if (type === "judge") return { id, name, pause, once, afterFailure, enabled, type };
	return { id, name, pause, once, afterFailure, enabled, type };
}

export function setAgentSetting(step: AgentStep, key: "model" | "temperature" | "maxTurns" | "maxSeconds", value: string): AgentStep {
	const next = { ...step };
	if (!value.trim()) delete next[key];
	else if (key === "model") next.model = value;
	else next[key] = Number(value);
	return next;
}

export function setAgentRetrySetting(step: AgentStep, key: "server" | "model" | "maxSeconds", raw: string): AgentStep {
	const value = raw.trim();
	const retry = { ...step.retry };
	if (!value) delete retry[key];
	else if (key === "maxSeconds") retry.maxSeconds = Number(value);
	else retry[key] = value;
	const next = { ...step };
	if (Object.keys(retry).length) next.retry = retry;
	else delete next.retry;
	return next;
}

export function setStepTools(step: AgentStep, tools: string[]): AgentStep {
	const next = { ...step };
	if (tools.length) next.tools = tools;
	else delete next.tools;
	return next;
}
