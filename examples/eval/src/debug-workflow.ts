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
	return workflow;
}

/** A harness repair passes only when both its workflow gates and private judge pass. */
export function gatedWorkflowVerdict(privateVerdict: string, workflowStatus: RunStatus | undefined): "PASS" | "FAIL" {
	return privateVerdict === "PASS" && workflowStatus === "done" ? "PASS" : "FAIL";
}
