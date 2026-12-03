import type { RunStatus, Workflow } from "../../../src/shared/api.ts";
import { listWorkflowStarters } from "../../../src/workflow-starters.ts";
import type { ProjectTask } from "./project-tasks.ts";

/** Adapt the real opt-in debug starter to one isolated evaluation workspace. */
export function debugWorkflowForTask(task: ProjectTask): Workflow | undefined {
	if (task.project !== "rtl-debug" && task.project !== "pyrpl") return undefined;
	const template = listWorkflowStarters().find((starter) => starter.id === "debug-reproduce-fix")?.workflow;
	if (!template) throw new Error("The reproduce/fix workflow starter is unavailable.");
	const workflow = structuredClone(template);
	workflow.id = "eval-debug-reproduce-fix";
	workflow.name = "Evaluate the real reproduce/fix workflow";
	workflow.vars = {
		...workflow.vars,
		design: task.files[0]!,
		reproducer: "sim/tb_debug.sv",
		// The directed reproducer is rerun as the mandatory post-repair regression in
		// this first isolated suite. The private judge remains inaccessible until the run ends.
		regression: "sim/tb_debug.sv",
	};
	// The starter's default limits (300 s + 360 s) exceed a typical task budget; scale them so a
	// failed reproducer round still leaves time to repair.
	for (const step of workflow.steps) {
		if (step.type === "agent") step.maxSeconds = Math.floor(task.seconds * (step.id === "reproducer" ? 0.33 : 0.4));
		if (step.id === "build-reproducer" || step.id === "prove-failure") step.onFail = { goTo: "reproducer", maxRounds: 2 };
	}
	// One-shot RTL repair first (the harness writes the file and checks it); the tool loop only runs
	// when that fails (both steps are intercepted by the eval runner and never fail the workflow). The port gate reverts any repair that changes the interface.
	const proof = workflow.steps.findIndex((step) => step.id === "prove-failure");
	workflow.steps.splice(proof + 1, 0, { id: "oneshot", type: "agent", agent: "fpga", name: "One-shot RTL repair", task: "{task}", maxSeconds: Math.floor(task.seconds * 0.3) });
	const repair = workflow.steps.findIndex((step) => step.id === "repair");
	workflow.steps.splice(repair + 1, 0, { id: "ports", type: "agent", agent: "fpga", name: "Keep the module interface", task: "{task}", maxSeconds: 5 });
	return workflow;
}

/** A harness repair passes only when both its workflow gates and private judge pass. */
export function gatedWorkflowVerdict(privateVerdict: string, workflowStatus: RunStatus | undefined): "PASS" | "FAIL" {
	return privateVerdict === "PASS" && workflowStatus === "done" ? "PASS" : "FAIL";
}

/**
 * What the workflow may honestly claim. A finished run whose only post-repair check is the
 * agent-written reproducer (regression == reproducer, nothing the project supplied) is
 * "unverified"; only a separate supplied regression earns "verified". A false success is a
 * "verified" claim the private judge rejects.
 */
export function workflowClaim(
	vars: Record<string, string>,
	workflowStatus: RunStatus | undefined,
	privateVerdict: string,
): { claim: "verified" | "unverified" | "none"; falseSuccess: boolean } {
	if (workflowStatus !== "done") return { claim: "none", falseSuccess: false };
	const independent = vars.regression !== undefined && vars.regression !== vars.reproducer;
	const claim = independent ? "verified" : "unverified";
	return { claim, falseSuccess: claim === "verified" && privateVerdict !== "PASS" };
}

/** FAIL lines from a reproducer run, capped, for the repair step's first-failure evidence. */
export function failureLines(output: string, max = 12): string[] {
	return output.split(/\r?\n/).filter((line) => /\bFAIL(?:ED)?\b/i.test(line) && !/^\s*\d+\s+TESTS?\s+FAILED/i.test(line)).slice(0, max).map((line) => line.trim());
}

export interface PortSignature { name: string; ports: string[] }

function splitTopLevel(text: string): string[] {
	const parts: string[] = [];
	let depth = 0;
	let current = "";
	for (const char of text) {
		if ("([{".includes(char)) depth++;
		else if (")]}".includes(char)) depth--;
		if (char === "," && depth === 0) { parts.push(current); current = ""; } else current += char;
	}
	if (current.trim()) parts.push(current);
	return parts;
}

/** Module name and normalised ANSI port declarations (direction, width, name); undefined when not parseable. */
export function portSignature(source: string): PortSignature | undefined {
	const clean = source.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/.*$/gm, " ");
	const head = /\bmodule\s+(\w+)\s*(?:#\s*\((?:[^()]|\([^()]*\))*\))?\s*\(/.exec(clean);
	if (!head) return undefined;
	let depth = 1;
	let i = head.index + head[0].length;
	const start = i;
	for (; i < clean.length && depth > 0; i++) {
		if (clean[i] === "(") depth++;
		else if (clean[i] === ")") depth--;
	}
	const body = clean.slice(start, i - 1);
	const ports = splitTopLevel(body).map((port) => port.replace(/=[^,]*$/, "").replace(/\b(?:wire|reg|logic)\b/g, " ").replace(/\s+/g, " ").replace(/\s*([\[\]:])\s*/g, "$1").trim()).filter(Boolean);
	if (!ports.length || !ports.every((port) => /^(?:input|output|inout)\b/.test(port))) return undefined;
	return { name: head[1]!, ports };
}

/** A description of the interface change, or undefined when the module name and ports are unchanged (or not comparable). */
export function portsChanged(before: string, after: string): string | undefined {
	const a = portSignature(before);
	const b = portSignature(after);
	if (!a) return undefined;
	if (!b) return "The module header is no longer parseable; keep the module name and ANSI port list exactly as they were.";
	if (a.name !== b.name) return `The module was renamed from ${a.name} to ${b.name}; keep the original name.`;
	const gone = a.ports.filter((port) => !b.ports.includes(port));
	const added = b.ports.filter((port) => !a.ports.includes(port));
	if (gone.length || added.length || a.ports.join("|") !== b.ports.join("|")) return `The port list changed (was: ${gone.join("; ") || "same set, reordered"}; now: ${added.join("; ") || "same set"}). Keep every port name, direction and width.`;
	return undefined;
}

/** Parse a one-shot answer: a JSON object mapping allowed file paths to their complete new contents. */
export function parseFileEdits(text: string, allowed: readonly string[]): Record<string, string> | string {
	let edits: unknown;
	try { edits = JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/g, "")); } catch { return "Invalid JSON answer."; }
	if (!edits || typeof edits !== "object" || Array.isArray(edits)) return "Invalid file edits.";
	const record = edits as Record<string, unknown>;
	const keys = Object.keys(record);
	if (!keys.length || !keys.every((key) => allowed.includes(key) && typeof record[key] === "string")) return "Invalid file edits.";
	return record as Record<string, string>;
}

/** Messages for the one-shot RTL repair: design, request and first-failure evidence; the model returns the whole file. */
export function oneShotMessages(design: string, source: string, request: string, failures: string, reproducer: string): { role: "system" | "user"; content: string }[] {
	const evidence = failures ? `\n\nThe directed reproducer ${reproducer} fails on the original design with:\n${failures}\n(The reproducer is a hint and may itself be wrong; the request above is the specification.)` : "";
	return [
		{ role: "system", content: "Return a JSON object mapping changed file paths to their complete new contents. Repair only the RTL and keep the module name and port list unchanged." },
		{ role: "user", content: `${request}${evidence}\n\n${design}\n${source}` },
	];
}
