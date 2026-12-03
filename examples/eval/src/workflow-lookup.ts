import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { Workflow } from "../../../src/shared/api.ts";
import { validateWorkflow } from "../../../src/workflow.ts";
import { listWorkflowStarters } from "../../../src/workflow-starters.ts";

export function dataDirFromConfigLocal(configLocalPath?: string): string | undefined {
	const trimmed = configLocalPath?.trim();
	return trimmed ? path.dirname(path.resolve(trimmed)) : undefined;
}

export function agentDirsFor(root: string, dataDir?: string): string[] {
	const dirs = dataDir ? [path.join(dataDir, "agents"), path.join(root, "agents")] : [path.join(root, "agents")];
	return [...new Set(dirs.map((dir) => path.resolve(dir)))];
}

export async function resolveAgentDir(id: string, root: string, dataDir?: string): Promise<string | undefined> {
	if (!/^[\w-]+$/.test(id)) {
		throw new Error(`Invalid agent id: ${id}`);
	}
	for (const base of agentDirsFor(root, dataDir)) {
		const dir = path.join(base, id);
		const exists = await stat(path.join(dir, "agent.json")).then((info) => info.isFile(), () => false);
		if (exists) return dir;
	}
	return undefined;
}

function workflowDirsFor(root: string, dataDir?: string): string[] {
	const dirs = [
		...(dataDir ? [path.join(dataDir, "workflows")] : []),
		path.join(root, "workflows"),
		path.join(root, "examples", "eval", "workflows"),
	];
	return [...new Set(dirs.map((dir) => path.resolve(dir)))];
}

async function readWorkflowFile(filePath: string): Promise<unknown> {
	let raw: string;
	try {
		raw = await readFile(filePath, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			throw new Error(`Workflow file not found: ${filePath}`);
		}
		throw error;
	}
	try {
		return JSON.parse(raw);
	} catch (error) {
		throw new Error(`Workflow file ${filePath} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
	}
}

async function findWorkflowById(id: string, root: string, dataDir?: string): Promise<unknown | undefined> {
	for (const dir of workflowDirsFor(root, dataDir)) {
		const entries = await readdir(dir).catch(() => [] as string[]);
		const ordered = entries.filter((name) => name.endsWith(".json")).sort((a, b) => {
			if (a === `${id}.json`) return -1;
			if (b === `${id}.json`) return 1;
			return a.localeCompare(b);
		});
		for (const name of ordered) {
			try {
				const parsed = JSON.parse(await readFile(path.join(dir, name), "utf8")) as { id?: unknown };
				if (parsed && typeof parsed === "object" && parsed.id === id) return parsed;
			} catch {
				// Skip unreadable workflow files when scanning by id.
			}
		}
	}
	return listWorkflowStarters().find((starter) => starter.id === id)?.workflow;
}

export interface LoadWorkflowOptions {
	root: string;
	dataDir?: string;
	knownServers?: readonly string[];
}

/** Load and validate a workflow by id or .json path, including all referenced agent folders. */
export async function loadWorkflowChoice(spec: string, options: LoadWorkflowOptions): Promise<Workflow> {
	const trimmed = spec.trim();
	if (!trimmed) throw new Error("Workflow id or path must not be empty.");

	const raw = trimmed.toLowerCase().endsWith(".json")
		? await readWorkflowFile(path.resolve(options.root, trimmed))
		: await findWorkflowById(trimmed, options.root, options.dataDir);

	if (raw === undefined) {
		throw new Error(`Unknown workflow "${trimmed}". Looked in workflows folders and built-in starters.`);
	}
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		throw new Error(`Invalid workflow "${trimmed}": expected a workflow object.`);
	}
	const workflow = raw as Workflow;
	if (typeof workflow.id !== "string" || !workflow.id.trim() || !Array.isArray(workflow.steps)) {
		throw new Error(`Invalid workflow "${trimmed}": missing id or steps.`);
	}
	const problems = validateWorkflow(workflow, options.knownServers);
	if (problems.length > 0) {
		throw new Error(`Invalid workflow "${trimmed}": ${problems.join(" ")}`);
	}
	for (const step of workflow.steps) {
		if (step.type !== "agent" || step.enabled === false) continue;
		const agentDir = await resolveAgentDir(step.agent, options.root, options.dataDir);
		if (!agentDir) {
			throw new Error(`Workflow "${workflow.id}" step "${step.id}" uses missing agent "${step.agent}".`);
		}
	}
	return workflow;
}
