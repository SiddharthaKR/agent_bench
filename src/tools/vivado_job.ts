// vivado_job: status, list and cancel for vivado_build jobs started with background: true.
// Each job is a job.json beside the attempt's build.json: runs/vivado_build/<top>/attempts/<n>/job.json.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import * as path from "node:path";
import type { ToolSpec } from "../types.ts";
import { killTree } from "./exec.ts";
import { resolveInWorkspace } from "./paths.ts";

export type JobState = "queued" | "running" | "succeeded" | "failed" | "cancelled" | "interrupted";
const LIVE_STATES: JobState[] = ["queued", "running"];

export interface JobRecord {
	id: string; top: string; attempt: number;
	/** Requested stage: synth, impl or bitstream. */
	target: string;
	/** Where Vivado is now or stopped, from the AB_STAGE markers in vivado.log (read, synth, opt, place, route, reports, gate, bitstream). */
	stage: string;
	state: JobState; pid: number | null; startedAt: string; endedAt: string | null;
	/** Attempt folder, relative to the project. */
	dir: string; summary?: string;
}

export const jobId = (top: string, attempt: number) => `${top}-${attempt}`;

/** A job running in this process: lets cancel stop it and wait for the end. */
export interface JobHandle { controller: AbortController; cancelled: boolean; done: Promise<void>; finish: () => void }
const LIVE = new Map<string, JobHandle>();

export function registerJob(absDir: string): JobHandle {
	let finish!: () => void;
	const done = new Promise<void>((resolve) => { finish = resolve; });
	const handle: JobHandle = { controller: new AbortController(), cancelled: false, done, finish: () => { LIVE.delete(absDir); finish(); } };
	LIVE.set(absDir, handle);
	return handle;
}

const writing = new Map<string, Promise<unknown>>();
/** Writes job.json; calls for one job run in order. */
export function setJob(absDir: string, rec: JobRecord): Promise<void> {
	const next = (writing.get(absDir) ?? Promise.resolve()).catch(() => undefined).then(() => writeFile(path.join(absDir, "job.json"), JSON.stringify(rec, null, 2) + "\n"));
	writing.set(absDir, next);
	return next.then(() => undefined, () => undefined);
}

export function readJob(absDir: string): JobRecord | undefined {
	try {
		const r = JSON.parse(readFileSync(path.join(absDir, "job.json"), "utf8")) as JobRecord;
		return typeof r?.id === "string" && typeof r.state === "string" ? r : undefined;
	} catch { return undefined; }
}

function alive(pid: number): boolean {
	try { process.kill(pid, 0); return true; } catch (err) { return (err as NodeJS.ErrnoException).code === "EPERM"; }
}

/** A job that says it is running but has no process in this app and no live pid is interrupted, never running forever. */
export async function reconcileJob(absDir: string): Promise<JobRecord | undefined> {
	const rec = readJob(absDir);
	if (!rec || !LIVE_STATES.includes(rec.state) || LIVE.has(absDir)) return rec;
	if (rec.pid && alive(rec.pid)) return rec;
	const fixed: JobRecord = { ...rec, state: "interrupted", pid: null, endedAt: new Date().toISOString(), summary: "The app stopped or Vivado exited before this job recorded an end." };
	await setJob(absDir, fixed);
	return fixed;
}

const BUILD_ROOT = "runs/vivado_build";
/** Reconciles and lists every job under the project, oldest first. Call at app start and from vivado_job. */
export async function recoverJobs(workspace: string, top?: string): Promise<JobRecord[]> {
	const root = path.join(path.resolve(workspace), "runs", "vivado_build");
	const out: JobRecord[] = [];
	let tops: string[] = [];
	try { tops = readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory() && (!top || e.name === top)).map((e) => e.name); } catch { return out; }
	for (const t of tops) {
		let attempts: string[] = [];
		try { attempts = readdirSync(path.join(root, t, "attempts")).filter((n) => /^\d+$/.test(n)); } catch { continue; }
		for (const a of attempts) {
			const dir = path.join(root, t, "attempts", a);
			if (!existsSync(path.join(dir, "job.json"))) continue;
			const rec = await reconcileJob(dir);
			if (rec) out.push(rec);
		}
	}
	return out.sort((x, y) => x.startedAt.localeCompare(y.startedAt) || x.attempt - y.attempt);
}

function describe(r: JobRecord): string {
	const end = r.endedAt ? `ended ${r.endedAt}` : `started ${r.startedAt}`;
	return `${r.id}: ${r.state}, stage ${r.stage || "none"} (target ${r.target}), attempt ${r.attempt}, ${end}${r.pid ? `, pid ${r.pid}` : ""}`;
}

export const vivadoJob: ToolSpec = {
	name: "vivado_job",
	summary: "Check, list or cancel vivado_build jobs started with background: true.",
	args: [
		{ name: "action", type: "string", required: true, help: "status, list or cancel" },
		{ name: "job", type: "string", required: false, help: "job id as vivado_build returned it, for example top-3; status without it shows the newest job" },
		{ name: "top", type: "string", required: false, help: "limit list or the newest-job lookup to one top module" },
	],
	async run(args, ctx) {
		const action = String(args.action ?? "").trim().toLowerCase();
		const id = String(args.job ?? "").trim();
		const top = String(args.top ?? "").trim();
		if (!["status", "list", "cancel"].includes(action)) return { ok: false, text: `action must be status, list or cancel, not "${args.action}".` };
		if (action === "list" || (action === "status" && !id)) {
			const jobs = await recoverJobs(ctx.workspace, top || undefined);
			if (jobs.length === 0) return { ok: action === "list", text: "No vivado_build jobs found. Start one with vivado_build background: true." };
			if (action === "list") return { ok: true, text: jobs.map(describe).join("\n") };
			return { ok: true, text: describe(jobs[jobs.length - 1]!) };
		}
		const m = /^([A-Za-z_][A-Za-z0-9_]*)-(\d+)$/.exec(id);
		if (!m) return { ok: false, text: `Give the job id that vivado_build returned, for example top-3. Got "${id}".` };
		const rel = `${BUILD_ROOT}/${m[1]}/attempts/${m[2]}`;
		const dir = resolveInWorkspace(ctx.workspace, rel);
		if (!dir.ok) return { ok: false, text: dir.text };
		const rec = await reconcileJob(dir.abs);
		if (!rec) return { ok: false, text: `No job ${id}: ${rel}/job.json does not exist.` };
		if (action === "status") return { ok: true, text: `${describe(rec)}\nFiles: ${rel}/${rec.summary ? `\n${rec.summary}` : ""}` };
		if (!LIVE_STATES.includes(rec.state)) return { ok: true, text: `Job ${id} is already ${rec.state}; nothing to cancel.` };
		const live = LIVE.get(dir.abs);
		if (live) {
			live.cancelled = true;
			live.controller.abort();
			await Promise.race([live.done, new Promise((r) => setTimeout(r, 15_000))]);
			const after = readJob(dir.abs);
			return { ok: true, text: `Cancelled job ${id}. ${after ? describe(after) : ""}`.trim() };
		}
		// Running in a process we do not own (a live pid after a restart).
		if (rec.pid) await killTree({ pid: rec.pid, kill: () => { try { return process.kill(rec.pid!); } catch { return false; } } });
		await setJob(dir.abs, { ...rec, state: "cancelled", pid: null, endedAt: new Date().toISOString(), summary: "Cancelled by the user." });
		return { ok: true, text: `Cancelled job ${id}.` };
	},
};
