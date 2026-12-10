import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { takeInventory } from "./clean-start.ts";
import type { AgentHooks, HookContext } from "./deliver.ts";
import type { Workflow, WorkflowRunState } from "../shared/api.ts";

/**
 * Model-driven hooks for the A6 delivery command. They run the workflows the bootstrap wrote through runWorkflow, the same entry
 * point the CLI (`workflow run`) and examples/eval/scripts/project_tasks.ts use, against one configured server. Nothing here runs at
 * import time and no test calls these functions: the first real use is the A4 model run.
 *   authorChecker -> workflow-author.json (agent factory-testbench writes checks/<gate>_tb.sv, protected paths enforced by the workflow)
 *   generateRtl   -> workflow.json (factory-rtl workers, checkpointed factory; promoted candidate files are copied back into the run)
 * authorPlan has no workflow yet: planning from the requirements is an open A4 item, so it is intentionally absent.
 */
export interface ModelHookOptions {
	/** Repository root that holds config.json and agents/. */
	root: string;
	/** A server name from config.json (or config.local.json). */
	server: string;
	model?: string;
	configLocalPath?: string;
	signal?: AbortSignal;
}

async function runStage(options: ModelHookOptions, ctx: HookContext, file: string, label: string): Promise<WorkflowRunState> {
	const { runWorkflow } = await import("../index.ts");
	const workflow = JSON.parse(await readFile(join(ctx.workspace, file), "utf8")) as Workflow;
	const state = await runWorkflow({
		root: options.root, configLocalPath: options.configLocalPath, runsDir: join(ctx.runDir, "agent-runs", label),
		workflow, folder: ctx.workspace, task: workflow.task, server: options.server, model: options.model,
		maxSeconds: ctx.remainingSeconds, signal: options.signal,
	});
	await writeFile(join(ctx.runDir, `workflow-state-${label}.json`), JSON.stringify(state, null, "\t") + "\n");
	if (state.status !== "done") throw new Error(`Workflow ${file} ended ${state.status}.`);
	return state;
}

export function createModelHooks(options: ModelHookOptions): AgentHooks {
	return {
		async authorChecker(ctx) { await runStage(options, ctx, "workflow-author.json", "author-checks"); },
		async generateRtl(ctx) {
			const state = await runStage(options, ctx, "workflow.json", "generate-rtl");
			const promoted = state.factory?.promotedWorkspace;
			if (!promoted) return;
			for (const f of (await takeInventory(promoted)).files.filter(f => /^(rtl|sim)\//.test(f.path))) {
				await mkdir(dirname(join(ctx.workspace, f.path)), { recursive: true });
				await copyFile(join(promoted, f.path), join(ctx.workspace, f.path));
			}
		},
	};
}
