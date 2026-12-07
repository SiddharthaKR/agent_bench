import { lstatSync, readdirSync } from "node:fs";
import path from "node:path";
import {
	createThrottledSaver,
	readJsonSafe,
	safeStoreDir,
	secondsBetween,
	writeJsonAtomic,
} from "../../../src/run-store.ts";
import type { EvalRunHandle, EvalRunState } from "./eval-types.ts";

export type SavedEvalStatus = EvalRunState["status"] | "interrupted";

export interface SavedEvalRun {
	id: string;
	workflowId: string;
	workflowName: string;
	server: string;
	model?: string;
	repeats: number;
	/** Seconds per problem the run used instead of the workflow's own step limits. */
	secondsPerProblem?: number;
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
	/** Passes for each judge, in workflow order, e.g. Harness and Raw. */
	judgePasses: { name: string; passCount: number }[];
}

function normalizeEvalStatus(status: EvalRunState["status"], isLive: boolean): SavedEvalStatus {
	if (!isLive && status === "running") return "interrupted";
	return status;
}

export function attachEvalRunSaver(
	runsDir: string,
	meta: {
		workflowId: string;
		workflowName: string;
		server: string;
		model?: string;
		repeats: number;
		secondsPerProblem?: number;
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
			...(meta.secondsPerProblem !== undefined ? { secondsPerProblem: meta.secondsPerProblem } : {}),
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
		const judgePasses = state.judges.map((judge) => ({ name: judge.name, passCount: state.problems.filter((p) => p.verdicts[judge.id] === "PASS").length }));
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
			judgePasses,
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
