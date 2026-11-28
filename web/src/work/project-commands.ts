import { parseProblems } from "./problems.ts";

export type CommandStatus = "not_run" | "running" | "pass" | "fail" | "warnings";

export interface CommandResultEntry {
	status: CommandStatus;
	hasErrors: boolean;
	hasWarnings: boolean;
}

export type CommandResults = Record<string, CommandResultEntry>;

export function initialCommandResults(names: readonly string[]): CommandResults {
	const out: CommandResults = {};
	for (const name of names) {
		out[name] = { status: "not_run", hasErrors: false, hasWarnings: false };
	}
	return out;
}

export function commandResultOnStart(results: CommandResults, name: string): CommandResults {
	return {
		...results,
		[name]: { status: "running", hasErrors: false, hasWarnings: false },
	};
}

export function commandResultOnData(results: CommandResults, name: string, text: string): CommandResults {
	const prev = results[name] ?? { status: "running", hasErrors: false, hasWarnings: false };
	const parsed = parseProblems(text, name);
	const hasErrors = prev.hasErrors || parsed.some((p) => p.severity === "error");
	const hasWarnings = prev.hasWarnings || parsed.some((p) => p.severity === "warning");
	if (hasErrors === prev.hasErrors && hasWarnings === prev.hasWarnings) return results;
	return {
		...results,
		[name]: { ...prev, hasErrors, hasWarnings },
	};
}

export function commandResultOnExit(results: CommandResults, name: string, code: number | null): CommandResults {
	const prev = results[name] ?? { status: "running", hasErrors: false, hasWarnings: false };
	const status: CommandStatus = (code !== 0 || prev.hasErrors)
		? "fail"
		: prev.hasWarnings
			? "warnings"
			: "pass";
	return {
		...results,
		[name]: { ...prev, status },
	};
}

export function commandStatusLabel(status: CommandStatus): string {
	switch (status) {
		case "pass": return "Pass";
		case "fail": return "Fail";
		case "warnings": return "Warnings";
		case "running": return "Running";
		case "not_run": return "Not run";
	}
}

export interface ProjectCommandItem {
	name: string;
	run: string;
	label: string;
	seconds: number;
	agentTool: boolean;
}

export interface ProjectCommandsState {
	templates?: {name:string;run:string;label:string}[];
	exists: boolean;
	commands: ProjectCommandItem[];
	agentTools: string[];
	error?: string;
}

export interface RepoMapResponse {
	text: string;
	entries: { path: string; summary: string }[];
	totalFiles: number;
	shownFiles: number;
}

async function callJson<T>(url: string, init?: RequestInit): Promise<T> {
	const response = await fetch(url, init);
	const data = (await response.json().catch(() => ({}))) as { error?: string };
	if (!response.ok) throw new Error(data.error ?? `The server answered ${response.status}.`);
	return data as T;
}

export function fetchProjectCommands(folder: string): Promise<ProjectCommandsState> {
	return callJson<ProjectCommandsState>(`/api/project-commands?${new URLSearchParams({ folder }).toString()}`);
}

export function createProjectTemplate(folder: string): Promise<ProjectCommandsState> {
	return callJson<ProjectCommandsState>("/api/project-commands", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ folder, action: "template" }),
	});
}

export function addProjectCommand(
	folder: string,
	cmd: { preset?:string; name: string; run: string; label?: string; seconds?: number; agentTool?: boolean },
): Promise<ProjectCommandsState> {
	return callJson<ProjectCommandsState>("/api/project-commands", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ folder, action: "add", ...cmd }),
	});
}

export function fetchRepoMap(folder: string, recentFiles: readonly string[] = []): Promise<RepoMapResponse> {
	const params = new URLSearchParams({ folder });
	if (recentFiles.length > 0) params.set("recent", recentFiles.join(","));
	return callJson<RepoMapResponse>(`/api/repo-map?${params.toString()}`);
}
