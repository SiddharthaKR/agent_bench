// vivado_job: status, list and cancel for vivado_build jobs started with background: true.
// Each job is a job.json beside the attempt's build.json: runs/vivado_build/<top>/attempts/<n>/job.json.
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import * as path from "node:path";
import type { ToolSpec } from "../types.ts";
import { resolveInWorkspace } from "./paths.ts";
import { buildJobEvidence } from "../fpga/build-evidence.ts";
import { renameWithRetry } from "../autonomous/package.ts";

export type JobState = JobRecord["state"];
const LIVE_STATES: JobState[] = ["queued", "running"];

export type JobRecord = import("../shared/api.ts").VivadoJobRecord;

export const jobId = (top: string, attempt: number) => `${top}-${attempt}`;

/** A job running in this process: lets cancel stop it and wait for the end. */
export interface JobHandle { controller: AbortController; cancelled: boolean; done: Promise<void>; finish: () => void }
const LIVE = new Map<string, JobHandle>();
const liveKey = (dir: string) => { const p = realpathSync.native(dir); return process.platform === "win32" ? p.toLowerCase() : p; };

export function registerJob(absDir: string): JobHandle {
	const key = liveKey(absDir);
	let finish!: () => void;
	const done = new Promise<void>((resolve) => { finish = resolve; });
	const handle: JobHandle = { controller: new AbortController(), cancelled: false, done, finish: () => { LIVE.delete(key); finish(); } };
	LIVE.set(key, handle);
	return handle;
}

const writing = new Map<string, Promise<unknown>>();
/** Writes job.json; calls for one job run in order. */
export function setJob(absDir: string, rec: JobRecord): Promise<void> {
	const key = liveKey(absDir);
	const next = (writing.get(key) ?? Promise.resolve()).catch(() => undefined).then(async () => {
		const temp = path.join(absDir, `job.${process.pid}.tmp`);
		await writeFile(temp, JSON.stringify(rec, null, 2) + "\n");
		await renameWithRetry(temp, path.join(absDir, "job.json"));
	});
	writing.set(key, next);
	return next.finally(() => { if (writing.get(key) === next) writing.delete(key); });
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
	if (!rec || !LIVE_STATES.includes(rec.state) || LIVE.has(liveKey(absDir))) return rec;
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
			const rec = jobs[jobs.length - 1]!;
			const dir = resolveInWorkspace(ctx.workspace, rec.dir);
			if (!dir.ok) return { ok: false, text: dir.text };
			const buildEvidence = buildJobEvidence(ctx.workspace, dir.abs, rec);
			ctx.recordInputs?.(buildEvidence.inputs);
			return { ok: true, text: `${describe(rec)}\nVerification: ${buildEvidence.status}. ${buildEvidence.reasons.join(" ")}`, buildEvidence };
		}
		const m = /^([A-Za-z_][A-Za-z0-9_]*)-(\d+)$/.exec(id);
		if (!m) return { ok: false, text: `Give the job id that vivado_build returned, for example top-3. Got "${id}".` };
		const rel = `${BUILD_ROOT}/${m[1]}/attempts/${m[2]}`;
		const dir = resolveInWorkspace(ctx.workspace, rel);
		if (!dir.ok) return { ok: false, text: dir.text };
		const rec = await reconcileJob(dir.abs);
		if (!rec) return { ok: false, text: `No job ${id}: ${rel}/job.json does not exist.` };
		const response = (current: JobRecord) => {
			const buildEvidence = buildJobEvidence(ctx.workspace, dir.abs, current);
			ctx.recordInputs?.(buildEvidence.inputs);
			return { ok: true, text: `${describe(current)}\nVerification: ${buildEvidence.status}. ${buildEvidence.reasons.join(" ")}\nFiles: ${rel}/${current.summary ? `\n${current.summary}` : ""}`, buildEvidence };
		};
		if (action === "status") return response(rec);
		if (!LIVE_STATES.includes(rec.state)) return { ...response(rec), text: `Job ${id} is already ${rec.state}; nothing to cancel.` };
		const live = LIVE.get(liveKey(dir.abs));
		if (live) {
			live.cancelled = true;
			live.controller.abort();
			await Promise.race([live.done, new Promise((r) => setTimeout(r, 15_000))]);
			const after = readJob(dir.abs);
			if (after?.state !== "cancelled") return { ...response(after ?? rec), ok: false, text: `Cancellation requested for ${id}, but termination is not confirmed. ${after ? describe(after) : "Job record unavailable."}` };
			return { ...response(after ?? rec), text: `Cancelled job ${id}. ${after ? describe(after) : ""}`.trim() };
		}
		// A persisted pid can be reused by an unrelated process. Only the live owner may terminate it.
		return { ok: false, text: `Cannot cancel job ${id}: this app instance does not own its process. Check the original build process before stopping it.`, buildEvidence: buildJobEvidence(ctx.workspace, dir.abs, rec) };
	},
};
