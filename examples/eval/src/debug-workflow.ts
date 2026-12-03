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
		if (step.type === "agent") step.maxSeconds = Math.floor(task.seconds * (step.id === "reproducer" ? 0.25 : 0.5));
		if (step.id === "build-reproducer" || step.id === "prove-failure") step.onFail = { goTo: "reproducer", maxRounds: 2 };
	}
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
