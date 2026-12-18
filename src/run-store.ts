import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { RunStatus, Workflow, WorkflowRunState } from "./shared/api.ts";
import type { WorkflowRun } from "./shared/engine.ts";
import { applyGraphEvidence, graphEvidenceFromSaved, saveStepAttempts, type SavedStepAttempts } from "./shared/workflow-attempts.ts";

export type SavedRunStatus = RunStatus | "interrupted";

export interface SavedWorkflowRun {
	id: string;
	workflow: Workflow;
	task: string;
	folder: string;
	server: string;
	model?: string;
	fromStep?: string | number;
	toStep?: string | number;
	/** REL3-H3: the session that started the run, so the session can continue it after the app restarts. */
	session?: string;
	state: Omit<WorkflowRunState, "status"> & { status: SavedRunStatus };
	stepAttempts?: SavedStepAttempts;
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
	let failed = false;
	let timer: ReturnType<typeof setTimeout> | undefined;

	const runWrite = () => {
		if (timer !== undefined) {
			clearTimeout(timer);
			timer = undefined;
		}
		try {
			options.write();
			lastWrite = now();
			failed = false;
		} catch (error) {
			failed = true;
			throw error;
		}
	};

	return {
		schedule() {
			const elapsed = now() - lastWrite;
			if (lastWrite === 0 || failed || elapsed >= intervalMs) {
				runWrite();
				return;
			}
			if (timer === undefined) {
				const attemptWrite = (retries: number) => {
					timer = undefined;
					try {
						runWrite();
					} catch (error) {
						// The synchronous rename retry cannot help when the holder is a read in this same process: it needs the
						// event loop to close its handle. Try again from a fresh timer so the loop can run in between.
						const code = (error as NodeJS.ErrnoException).code;
						if (retries > 0 && (code === "EPERM" || code === "EBUSY" || code === "EACCES")) {
							timer = setTimeout(() => attemptWrite(retries - 1), 100);
							timer.unref?.();
							return;
						}
						console.error("Failed to save run state:", error);
					}
				};
				timer = setTimeout(() => attemptWrite(20), Math.max(0, intervalMs - elapsed));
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
	try {
		writeFileSync(temp, JSON.stringify(value), { flag: "wx" });
		const rename = hooks?.rename ?? renameSync;
		for (let attempt = 0; ; attempt++) {
			try {
				rename(temp, filePath);
				return;
			} catch (error) {
				// On Windows a reader or a virus scanner can hold run.json for a moment. Wait a little longer
				// each time (10, 20, ... 70 ms, about 0.3 s in all) before giving up.
				const code = (error as NodeJS.ErrnoException).code;
				if (attempt >= 7 || (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES")) throw error;
				Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10 * (attempt + 1));
			}
		}
	} catch (error) {
		rmSync(temp, { force: true });
		throw error;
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

export function secondsBetween(startedAt: string, endedAt?: string): number {
	const start = Date.parse(startedAt);
	const end = endedAt ? Date.parse(endedAt) : Date.now();
	if (!Number.isFinite(start) || !Number.isFinite(end)) return 0;
	return Math.max(0, (end - start) / 1000);
}

function normalizeWorkflowStatus(status: RunStatus, isLive: boolean): SavedRunStatus {
	if (!isLive && (status === "running" || status === "waiting")) return "interrupted";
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
		session?: string;
		startedAt?: string;
	},
	run: WorkflowRun,
): { startedAt: string; getEndedAt: () => string | undefined; flush: () => void; unsubscribe: () => void } {
	const startedAt = meta.startedAt ?? new Date().toISOString();
	const previous = meta.startedAt ? readSavedWorkflowRun(runsDir, run.id) : null;
	const restored = previous?.startedAt === startedAt ? previous : undefined;
	let endedAt = restored?.endedAt;
	let evidence = graphEvidenceFromSaved(restored?.state ?? run.state, restored?.stepAttempts);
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
			...(meta.session !== undefined ? { session: meta.session } : {}),
			state: run.state,
			...(evidence.size ? { stepAttempts: saveStepAttempts(evidence) } : {}),
			startedAt,
			...(endedAt !== undefined ? { endedAt } : {}),
		};
		writeJsonAtomic(file, record);
	};
	const saver = createThrottledSaver({ write: writeNow });
	saver.schedule();
	const off = run.subscribe((event) => {
		if (event.type === "question") return;
		evidence = applyGraphEvidence(evidence, event);
		if (event.type === "line") {
			saver.schedule();
			return;
		}
		if (event.state.status === "done" || event.state.status === "failed" || event.state.status === "stopped") {
			endedAt ??= new Date().toISOString();
			saver.flush();
		} else if (event.state.factory || event.state.status === "waiting" || event.state.pendingQuestions !== undefined) {
			endedAt = undefined;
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

function isValidSavedRun(saved: unknown, expectedId: string): saved is SavedWorkflowRun {
	if (typeof saved !== "object" || saved === null) return false;
	const record = saved as Partial<SavedWorkflowRun>;
	return record.id === expectedId
		&& typeof record.task === "string"
		&& typeof record.folder === "string"
		&& typeof record.startedAt === "string"
		&& (record.endedAt === undefined || typeof record.endedAt === "string")
		&& typeof record.workflow === "object" && record.workflow !== null
		&& typeof record.workflow.id === "string"
		&& typeof record.workflow.name === "string"
		&& typeof record.state === "object" && record.state !== null
		&& typeof record.state.status === "string";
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
		const saved = readJsonSafe<unknown>(path.join(dir, "run.json"));
		if (!isValidSavedRun(saved, entry.name)) {
			console.warn(`Skipping malformed saved workflow run "${entry.name}".`);
			continue;
		}
		try {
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
		} catch (error) {
			console.warn(`Skipping malformed saved workflow run "${entry.name}": ${(error as Error).message}`);
		}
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
