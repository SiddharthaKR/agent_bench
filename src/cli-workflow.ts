import { questionReader } from "./cli-question.ts";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import type { Workflow } from "./shared/api.ts";
import { loadConfig } from "./config.ts";
import { prepareWorkflowRun } from "./index.ts";
import { attachWorkflowRunSaver, readSavedWorkflowRun } from "./run-store.ts";
import { withIcarusOnPath } from "../desktop/icarus-path.mjs";

export interface WorkflowArgs {
	ask?: boolean;
	protect?: string[];
	skills?: string[];
	workflow: string;
	folder: string;
	task: string;
	server: string;
	model?: string;
	maxSeconds?: number;
	noPause: boolean;
	factoryMode?: "yolo" | "checkpointed";
	/** Library hints under failing checks; unset means on for factory workflows. */
	errorLibraryHints?: boolean;
	vars: Record<string, string>;
}

export function parseWorkflowArgs(argv: string[]): WorkflowArgs {
	const values: Record<string, string> = {};
	const vars: Record<string, string> = {};
	let noPause = false;
	let ask = false;
	let errorLibraryHints: boolean | undefined;
	for (let i = 0; i < argv.length; i++) {
		const key = argv[i] === "-t" ? "--max-seconds" : argv[i]!;
		if (key === "--ask") { ask = true; continue; }
		if (key === "--error-hints") { errorLibraryHints = true; continue; }
		if (key === "--no-error-hints") { errorLibraryHints = false; continue; }
		if (key === "--no-pause") { noPause = true; continue; }
		if (!["--workflow", "--folder", "--task", "--task-file", "--server", "--model", "--var", "--max-seconds", "--skills", "--protect", "--factory-mode"].includes(key)) throw new Error(`Unknown option ${key}.`);
		const value = argv[++i];
		if (value === undefined || value.startsWith("--")) throw new Error(`Option ${key} needs a value.`);
		if (key === "--var") {
			const equal = value.indexOf("=");
			if (equal < 1) throw new Error("--var needs name=value.");
			vars[value.slice(0, equal)] = value.slice(equal + 1);
		} else values[key.slice(2)] = value;
	}
	// A task with several lines cannot be passed as an argument on Windows; it is cut at the first line.
	if (values["task-file"] !== undefined) values.task = readFileSync(values["task-file"], "utf8").trim();
	for (const key of ["workflow", "folder", "task"]) if (!values[key]) throw new Error(`Give --${key}.`);
	const factoryMode = values["factory-mode"];
	if (factoryMode !== undefined && factoryMode !== "yolo" && factoryMode !== "checkpointed") throw new Error("Use factory mode yolo or checkpointed.");
	const maxSeconds = values["max-seconds"] === undefined ? undefined : Number(values["max-seconds"]);
	if (maxSeconds !== undefined && (!Number.isFinite(maxSeconds) || maxSeconds <= 0)) throw new Error("--max-seconds must be a positive number.");
	return { ...(factoryMode ? { factoryMode } : {}), ...(errorLibraryHints === undefined ? {} : { errorLibraryHints }), ...(ask ? { ask: true } : {}), workflow: values.workflow!, folder: values.folder!, task: values.task!, server: values.server ?? "local", model: values.model, skills: values.skills?.split(",").map((name) => name.trim()).filter(Boolean), maxSeconds, noPause, vars, ...(values.protect === undefined ? {} : { protect: values.protect.split(",").map((entry) => entry.trim()).filter(Boolean) }) };
}

export async function workflowMain(argv: string[], reader?: (prompt: string) => Promise<string | undefined>): Promise<number> {
	Object.assign(process.env, withIcarusOnPath(process.env));
	if (argv.includes("--help")) {
		console.log("Usage: workflow --workflow file.json --folder path (--task text | --task-file path) [--server name] [--model name] [--var name=value] [--no-pause] [--ask] [--max-seconds seconds] [--skills a,b] [--protect a,b] [--factory-mode checkpointed|yolo] [--error-hints | --no-error-hints]\nResume a saved factory run with workflow --resume <run-id>.\n--max-seconds limits each agent step. Error-library hints are on by default for factory workflows.");
		return 0;
	}
	const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
	const runsDir = path.join(root, "runs");
	const resuming = argv[0] === "--resume";
	const saved = resuming && argv[1] ? readSavedWorkflowRun(runsDir, argv[1]) : null;
	if (resuming && (!saved?.workflow.factory || !["paused", "failed", "stopped", "interrupted"].includes(saved.state.status))) throw new Error("Specify a resumable factory run ID.");
	const args = saved ? parseWorkflowArgs(["--folder", saved.folder, "--workflow", saved.workflow.id, "--server", saved.server, "--task", saved.task, ...argv.slice(2)]) : parseWorkflowArgs(argv);
	const controller = new AbortController();
	let source: Workflow | string = saved?.workflow ?? args.workflow;
	if (args.maxSeconds !== undefined || args.factoryMode) {
		if (typeof source === "string") source = JSON.parse(readFileSync(source, "utf8")) as Workflow;
		if (args.factoryMode) {
			if (!source.factory) throw new Error("This workflow has no factory configuration.");
			source.factory.mode = args.factoryMode;
		}
		for (const step of source.steps) {
			if (step.type !== "agent" || args.maxSeconds === undefined) continue;
			step.maxSeconds = args.maxSeconds;
			if (step.retry) step.retry.maxSeconds = args.maxSeconds;
		}
	}
	const maxSeconds = args.maxSeconds ?? (await loadConfig(root)).servers[args.server]?.seconds;
	const restore = saved ? { id: saved.id, state: { ...saved.state, status: saved.state.status === "interrupted" ? "stopped" as const : saved.state.status } } : undefined;
	const model = args.model ?? saved?.model;
	const { run, workflow } = await prepareWorkflowRun({ ...args, restore, model, maxSeconds, workflow: source, root, onQuestion: questionReader(args.ask === true, reader, controller.signal, () => stop()) });
	const saver = workflow.factory ? attachWorkflowRunSaver(runsDir, {workflow, folder: path.resolve(args.folder), task: args.task, server: args.server, model, startedAt:saved?.startedAt}, run) : undefined;
	if (saver) console.log(`Factory run ${run.id}\nCandidate: ${path.join(runsDir, "factory", run.id, "candidate")}`);
	const stop = () => { controller.abort(); run.stop(); };
	process.once("SIGINT", stop);
	try {
		return await new Promise<number>((resolve) => {
			const shown = new Map<string, string>();
			run.subscribe((event) => {
				if (event.type === "line") {
					for (const line of event.text.split(/\r?\n/)) console.log(`  ${line}`);
					return;
				}
				if (event.type !== "state") return;
				const state = event.state;
				for (const [index, step] of state.steps.entries()) {
					const value = `${step.round}:${step.status}`;
					if (shown.get(step.stepId) === value) continue;
					shown.set(step.stepId, value);
					const definition = workflow.steps[index]!;
					console.log(`round ${step.round} · step ${index + 1} ${definition.name} · ${step.status}`);
					if (definition.type === "command" && (step.status === "passed" || step.status === "failed") && step.text) {
						for (const line of step.text.split(/\r?\n/)) console.log(`  ${line}`);
					}
				}
				console.log(`round ${state.round} · ${state.status}`);
				if (state.status === "paused") {
					if (args.noPause) queueMicrotask(() => run.resume());
					else if (process.stdin.isTTY) {
						const input = createInterface({ input: process.stdin, output: process.stdout });
						input.question("Paused. Press Enter to continue, or Ctrl+C to stop. ", () => {
							input.close();
							run.resume();
						});
						input.once("SIGINT", () => { input.close(); run.stop(); });
					}
					else {
						console.log("Paused. Run in a terminal to continue with Enter, or rerun with --no-pause to pass pauses automatically.");
						resolve(1);
					}
				} else if (["done", "failed", "stopped"].includes(state.status)) {
					if (state.status === "failed") console.error(state.log.at(-1), state.steps.findLast(step => step.status === "failed")?.text ?? "");
					if (state.factory?.promotedWorkspace) console.log(`Published FPGA snapshot: ${state.factory.promotedWorkspace}`);
					resolve(state.status === "done" ? 0 : 1);
				}
			});
			if (saved) run.resume(); else run.start();
		});
	} finally { saver?.flush(); saver?.unsubscribe(); process.removeListener("SIGINT", stop); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	workflowMain(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (error: unknown) => {
		console.error((error as Error).message);
		process.exitCode = 2;
	});
}
