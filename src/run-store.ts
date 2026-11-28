import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { EvalRunState, RunStatus, Workflow, WorkflowRunState } from "./shared/api.ts";
import type { EvalRunHandle, WorkflowRun } from "./shared/engine.ts";

export type SavedRunStatus = RunStatus | "interrupted";
export type SavedEvalStatus = EvalRunState["status"] | "interrupted";

export interface SavedWorkflowRun {
	id: string;
	workflow: Workflow;
	task: string;
	folder: string;
	server: string;
	model?: string;
	fromStep?: string | number;
	toStep?: string | number;
	state: Omit<WorkflowRunState, "status"> & { status: SavedRunStatus };
	startedAt: string;
	endedAt?: string;
}

export interface WorkflowRunSummary {
	id: string;
	workflowId: string;
	workflowName: string;
	taskLine: string;
	status: SavedRunStatus;
	startedAt: string;
	endedAt?: string;
	seconds: number;
	folder: string;
}

export interface SavedEvalRun {
	id: string;
	workflowId: string;
	workflowName: string;
	server: string;
	model?: string;
	repeats: number;
	state: Omit<EvalRunState, "status"> & { status: SavedEvalStatus };
	startedAt: string;
	endedAt?: string;
}

export interface EvalRunSummary {
	id: string;
	workflowId: string;
	workflowName: string;
	server: string;
	model?: string;
	repeats: number;
	status: SavedEvalStatus;
	startedAt: string;
	endedAt?: string;
	seconds: number;
	doneCount: number;
	totalCount: number;
	passCount: number;
}

export interface ThrottledSaver {
	schedule(): void;
	flush(): void;
	cancel(): void;
}

export function createThrottledSaver(options: {
	intervalMs?: number;
	now?: () => number;
	write: () => void;
}): ThrottledSaver {
	const intervalMs = options.intervalMs ?? 1000;
	const now = options.now ?? Date.now;
	let lastWrite = 0;
	let timer: ReturnType<typeof setTimeout> | undefined;

	const runWrite = () => {
		if (timer !== undefined) {
			clearTimeout(timer);
			timer = undefined;
		}
		lastWrite = now();
		options.write();
	};

	return {
		schedule() {
			const elapsed = now() - lastWrite;
			if (lastWrite === 0 || elapsed >= intervalMs) {
				runWrite();
				return;
			}
			if (timer === undefined) {
				timer = setTimeout(runWrite, Math.max(0, intervalMs - elapsed));
				timer.unref?.();
			}
		},
		flush() {
			runWrite();
		},
		cancel() {
			if (timer !== undefined) {
				clearTimeout(timer);
				timer = undefined;
			}
		},
	};
}

export function writeJsonAtomic(
	filePath: string,
	value: unknown,
	hooks?: { rename?: (from: string, to: string) => void },
): void {
	const dir = path.dirname(filePath);
	mkdirSync(dir, { recursive: true });
	const temp = path.join(dir, `${randomUUID()}.tmp`);
	writeFileSync(temp, JSON.stringify(value), { flag: "wx" });
	const rename = hooks?.rename ?? renameSync;
	for (let attempt = 0; ; attempt++) {
		try {
			rename(temp, filePath);
			return;
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (hooks?.rename || attempt >= 4 || (code !== "EPERM" && code !== "EBUSY")) throw error;
		}
	}
}

export function safeStoreDir(storeDir: string, id: string): string | null {
	if (!/^[a-z0-9_-]+$/i.test(id)) return null;
	const dir = path.join(storeDir, id);
	for (const folder of [storeDir, dir]) {
		if (lstatSync(folder, { throwIfNoEntry: false })?.isSymbolicLink()) return null;
	}
	return dir;
}

export function readJsonSafe<T>(filePath: string): T | null {
	try {
		if (!lstatSync(filePath, { throwIfNoEntry: false })?.isFile()) return null;
		return JSON.parse(readFileSync(filePath, "utf8")) as T;
	} catch {
		return null;
	}
}

function secondsBetween(startedAt: string, endedAt?: string): number {
	const start = Date.parse(startedAt);
	const end = endedAt ? Date.parse(endedAt) : Date.now();
	if (!Number.isFinite(start) || !Number.isFinite(end)) return 0;
	return Math.max(0, (end - start) / 1000);
}

function normalizeWorkflowStatus(status: RunStatus, isLive: boolean): SavedRunStatus {
	if (!isLive && (status === "running" || status === "waiting")) return "interrupted";
	return status;
}

function normalizeEvalStatus(status: EvalRunState["status"], isLive: boolean): SavedEvalStatus {
	if (!isLive && status === "running") return "interrupted";
	return status;
}

export function attachWorkflowRunSaver(
	runsDir: string,
	meta: {
		workflow: Workflow;
		task: string;
		folder: string;
		server: string;
		model?: string;
		fromStep?: string | number;
		toStep?: string | number;
		startedAt?: string;
	},
	run: WorkflowRun,
): { startedAt: string; getEndedAt: () => string | undefined; flush: () => void; unsubscribe: () => void } {
	const startedAt = meta.startedAt ?? new Date().toISOString();
	let endedAt: string | undefined;
	const file = path.join(runsDir, "workflow-runs", run.id, "run.json");
	const writeNow = () => {
		const record: SavedWorkflowRun = {
			id: run.id,
			workflow: meta.workflow,
			task: meta.task,
			folder: meta.folder,
			server: meta.server,
			...(meta.model !== undefined ? { model: meta.model } : {}),
			...(meta.fromStep !== undefined ? { fromStep: meta.fromStep } : {}),
			...(meta.toStep !== undefined ? { toStep: meta.toStep } : {}),
			state: run.state,
			startedAt,
			...(endedAt !== undefined ? { endedAt } : {}),
		};
		writeJsonAtomic(file, record);
	};
	const saver = createThrottledSaver({ write: writeNow });
	saver.schedule();
	const off = run.subscribe((event) => {
		if (event.type !== "state") return;
		if (event.state.status === "done" || event.state.status === "failed" || event.state.status === "stopped") {
			endedAt ??= new Date().toISOString();
			saver.flush();
		} else {
			if (endedAt !== undefined) endedAt = undefined;
			saver.schedule();
		}
	});
	return {
		startedAt,
		getEndedAt: () => endedAt,
		flush: () => saver.flush(),
		unsubscribe: () => {
			off();
			saver.cancel();
		},
	};
}

export function listSavedWorkflowRuns(
	runsDir: string,
	liveRuns?: ReadonlyMap<string, { state: WorkflowRunState; startedAt: string; endedAt?: string }>,
): WorkflowRunSummary[] {
	const store = path.join(runsDir, "workflow-runs");
	if (!lstatSync(store, { throwIfNoEntry: false })?.isDirectory()) return [];
	const out: WorkflowRunSummary[] = [];
	for (const entry of readdirSync(store, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		const dir = safeStoreDir(store, entry.name);
		if (!dir) continue;
		const saved = readJsonSafe<SavedWorkflowRun>(path.join(dir, "run.json"));
		if (!saved || saved.id !== entry.name || !saved.workflow || !saved.state) continue;
		const live = liveRuns?.get(saved.id);
		const isLive = !!live;
		const state = live?.state ?? saved.state;
		const startedAt = live?.startedAt ?? saved.startedAt;
		const endedAt = live?.endedAt ?? saved.endedAt;
		const taskLine = (saved.task.split(/\r?\n/).find((l) => l.trim()) ?? "").trim().slice(0, 120);
		out.push({
			id: saved.id,
			workflowId: saved.workflow.id,
			workflowName: saved.workflow.name || saved.workflow.id,
			taskLine,
			status: normalizeWorkflowStatus(state.status as RunStatus, isLive),
			startedAt,
			...(endedAt ? { endedAt } : {}),
			seconds: secondsBetween(startedAt, endedAt),
			folder: saved.folder,
		});
	}
	return out.sort((a, b) => b.startedAt.localeCompare(a.startedAt) || b.id.localeCompare(a.id));
}

export function readSavedWorkflowRun(
	runsDir: string,
	id: string,
	live?: { state: WorkflowRunState; startedAt: string; endedAt?: string },
): (SavedWorkflowRun & { live: boolean }) | null {
	const store = path.join(runsDir, "workflow-runs");
	const dir = safeStoreDir(store, id);
	if (!dir) return null;
	const saved = readJsonSafe<SavedWorkflowRun>(path.join(dir, "run.json"));
	if (!saved || saved.id !== id || !saved.workflow || !saved.state) return null;
	const isLive = !!live;
	const rawState = live?.state ?? saved.state;
	return {
		...saved,
		startedAt: live?.startedAt ?? saved.startedAt,
		...(live?.endedAt ?? saved.endedAt ? { endedAt: live?.endedAt ?? saved.endedAt } : {}),
		state: {
			...rawState,
			status: normalizeWorkflowStatus(rawState.status as RunStatus, isLive),
		},
		live: isLive,
	};
}

export function attachEvalRunSaver(
	runsDir: string,
	meta: {
		workflowId: string;
		workflowName: string;
		server: string;
		model?: string;
		repeats: number;
		startedAt?: string;
	},
	run: EvalRunHandle,
): { startedAt: string; getState: () => EvalRunState | undefined; getEndedAt: () => string | undefined; flush: () => void; unsubscribe: () => void } {
	const startedAt = meta.startedAt ?? new Date().toISOString();
	let latest: EvalRunState | undefined;
	let endedAt: string | undefined;
	const file = path.join(runsDir, "eval-runs", run.id, "run.json");
	const writeNow = () => {
		if (!latest) return;
		const record: SavedEvalRun = {
			id: run.id,
			workflowId: meta.workflowId,
			workflowName: meta.workflowName,
			server: meta.server,
			...(meta.model !== undefined ? { model: meta.model } : {}),
			repeats: meta.repeats,
			state: latest,
			startedAt,
			...(endedAt !== undefined ? { endedAt } : {}),
		};
		writeJsonAtomic(file, record);
	};
	const saver = createThrottledSaver({ write: writeNow });
	const off = run.subscribe((event) => {
		if (event.type !== "eval") return;
		latest = event.state;
		if (event.state.status !== "running") {
			endedAt ??= new Date().toISOString();
			saver.flush();
		} else {
			saver.schedule();
		}
	});
	return {
		startedAt,
		getState: () => latest,
		getEndedAt: () => endedAt,
		flush: () => saver.flush(),
		unsubscribe: () => {
			off();
			saver.cancel();
		},
	};
}

export function listSavedEvalRuns(
	runsDir: string,
	liveRuns?: ReadonlyMap<string, { state?: EvalRunState; startedAt: string; endedAt?: string }>,
): EvalRunSummary[] {
	const store = path.join(runsDir, "eval-runs");
	if (!lstatSync(store, { throwIfNoEntry: false })?.isDirectory()) return [];
	const out: EvalRunSummary[] = [];
	for (const entry of readdirSync(store, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		const dir = safeStoreDir(store, entry.name);
		if (!dir) continue;
		const saved = readJsonSafe<SavedEvalRun>(path.join(dir, "run.json"));
		if (!saved || saved.id !== entry.name || !saved.state || !Array.isArray(saved.state.problems)) continue;
		const live = liveRuns?.get(saved.id);
		const isLive = !!live;
		const state = live?.state ?? saved.state;
		const startedAt = live?.startedAt ?? saved.startedAt;
		const endedAt = live?.endedAt ?? saved.endedAt;
		const doneCount = state.problems.filter((p) => p.status === "done").length;
		const firstJudge = state.judges[0]?.id;
		const passCount = firstJudge ? state.problems.filter((p) => p.verdicts[firstJudge] === "PASS").length : 0;
		out.push({
			id: saved.id,
			workflowId: saved.workflowId,
			workflowName: saved.workflowName,
			server: saved.server,
			...(saved.model ? { model: saved.model } : {}),
			repeats: saved.repeats,
			status: normalizeEvalStatus(state.status as EvalRunState["status"], isLive),
			startedAt,
			...(endedAt ? { endedAt } : {}),
			seconds: secondsBetween(startedAt, endedAt),
			doneCount,
			totalCount: state.problems.length,
			passCount,
		});
	}
	return out.sort((a, b) => b.startedAt.localeCompare(a.startedAt) || b.id.localeCompare(a.id));
}

export function readSavedEvalRun(
	runsDir: string,
	id: string,
	live?: { state?: EvalRunState; startedAt: string; endedAt?: string },
): (SavedEvalRun & { live: boolean }) | null {
	const store = path.join(runsDir, "eval-runs");
	const dir = safeStoreDir(store, id);
	if (!dir) return null;
	const saved = readJsonSafe<SavedEvalRun>(path.join(dir, "run.json"));
	if (!saved || saved.id !== id || !saved.state || !Array.isArray(saved.state.problems)) return null;
	const isLive = !!live;
	const rawState = live?.state ?? saved.state;
	return {
		...saved,
		startedAt: live?.startedAt ?? saved.startedAt,
		...(live?.endedAt ?? saved.endedAt ? { endedAt: live?.endedAt ?? saved.endedAt } : {}),
		state: {
			...rawState,
			status: normalizeEvalStatus(rawState.status as EvalRunState["status"], isLive),
		},
		live: isLive,
	};
}
