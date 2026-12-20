// REL3-A6 K4: auditable trial report. Reads a trial's temp root (runs/workflow-runs/<id>/run.json and the worker traces in
// runs/<stamp>-<agent>/trace.jsonl) and reports what actually happened per step: recorded attempts by round and status, successful
// edit calls per round, the engine's findings block in each worker's first request, and builds/reviews. Nothing is inferred from
// text overlap. The report is evaluation output for the maintainer, so it is English only.
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { FINDINGS_BLOCK_START } from "../../src/factory/auto.ts";

const EDIT_TOOLS = new Set(["write_file", "replace_lines", "edit_text"]);
/** Steps whose worker never receives findings: they check, reproduce or review independently of the repair. */
const INDEPENDENT_STEPS = new Set(["testbench", "reproduce", "regression", "acceptance", "build", "review"]);
/** How much of a step's saved task identifies it in its worker's first prompt. */
const TASK_LEAD = 40;

export type TraceState = "ok" | "truncated" | "unavailable";
export interface WorkerReport {
	trace: TraceState;
	/** Successful edit tool results in this worker's trace (zero when the trace is unavailable). */
	edits: { successful: number; intermediate: number; final: number };
}
export interface AttemptReport {
	round: number;
	status: string;
	worker: WorkerReport;
	/** Findings blocks in the worker's first request. Null when the trace cannot show it; zero for command steps. */
	findingsDelivered: number | null;
}
export interface StepReport {
	id: string;
	type: string;
	/** Status in the final workflow state ("absent" when the state has no such step). */
	finalStatus: string;
	attemptCount: number;
	attempts: AttemptReport[];
	findings: { inDefinition: number };
	/** Notes where the last recorded attempt disagrees with the final state. */
	mismatch?: string;
}
export interface RunReport {
	id: string;
	status: string;
	round: number | undefined;
	steps: StepReport[];
	builds: number;
	reviews: number;
	/** A round number repeats or goes back: attempts came from more than one invocation. */
	resumed: boolean;
	/** Independent steps whose worker nevertheless received a findings block. Must be empty. */
	independentDeliveries: { step: string; round: number; count: number }[];
	/** Worker traces of this run that no recorded attempt claimed. */
	unassignedTraces: number;
}
export interface TrialReport { runs: RunReport[] }

interface SavedStep { id: string; type?: string; task?: string }
interface SavedRun {
	workflow?: { steps?: SavedStep[] };
	state?: { status?: string; round?: number; steps?: { stepId: string; status: string; round?: number }[] };
	stepAttempts?: Record<string, { result?: { status?: string; round?: number } }[]>;
}
interface TraceEvent { type?: string; task?: string; workspace?: string; request?: number; newMessages?: { content?: unknown }[]; tool?: string; ok?: boolean }
interface WorkerTrace { dir: string; events: TraceEvent[]; truncated: boolean; task: string }

export const countFindingsBlocks = (text: unknown): number => (typeof text === "string" ? text.split(FINDINGS_BLOCK_START).length - 1 : 0);

async function readJson<T>(file: string): Promise<T | undefined> {
	try { return JSON.parse(await readFile(file, "utf8")) as T; } catch { return undefined; }
}

/** Parses a trace line by line. A last line cut mid-way is dropped and the trace marked truncated. */
async function readTrace(file: string): Promise<{ events: TraceEvent[]; truncated: boolean } | undefined> {
	let text: string;
	try { text = await readFile(file, "utf8"); } catch { return undefined; }
	const events: TraceEvent[] = [];
	let truncated = false;
	for (const line of text.split("\n")) {
		if (!line.trim()) continue;
		try { events.push(JSON.parse(line) as TraceEvent); } catch { truncated = true; }
	}
	if (!events.some((e) => e.type === "run_end")) truncated = true;
	return { events, truncated };
}

/** Worker traces whose workspace belongs to this run, oldest first. Session traces work in the project, so they never match. */
async function workerTraces(root: string, runId: string): Promise<WorkerTrace[]> {
	const names = (await readdir(path.join(root, "runs")).catch(() => [] as string[])).filter((n) => /^\d{8}-/.test(n) && !n.endsWith("-session")).sort();
	const found: WorkerTrace[] = [];
	for (const dir of names) {
		const trace = await readTrace(path.join(root, "runs", dir, "trace.jsonl"));
		const start = trace?.events.find((e) => e.type === "run_start");
		if (!trace || !start || !String(start.workspace ?? "").replace(/\\/g, "/").includes(`/${runId}/`)) continue;
		found.push({ dir, events: trace.events, truncated: trace.truncated, task: String(start.task ?? "") });
	}
	return found;
}

const lead = (task: string): string => task.slice(0, TASK_LEAD);

function workerReport(trace: WorkerTrace | undefined): { worker: WorkerReport; delivered: number | null } {
	if (!trace) return { worker: { trace: "unavailable", edits: { successful: 0, intermediate: 0, final: 0 } }, delivered: null };
	const successful = trace.events.filter((e) => e.type === "tool_result" && e.ok === true && EDIT_TOOLS.has(String(e.tool))).length;
	const first = trace.events.find((e) => e.type === "request" && e.request === 1);
	const final = successful > 0 ? 1 : 0;
	return {
		worker: { trace: trace.truncated ? "truncated" : "ok", edits: { successful, intermediate: successful - final, final } },
		delivered: first?.newMessages ? first.newMessages.reduce((n, m) => n + countFindingsBlocks(m.content), 0) : null,
	};
}

async function reportRun(root: string, id: string, saved: SavedRun): Promise<RunReport> {
	const defs = saved.workflow?.steps ?? [];
	const finals = new Map((saved.state?.steps ?? []).map((s) => [s.stepId, s]));
	const attempts = saved.stepAttempts ?? {};
	const traces = await workerTraces(root, id);
	const claimed = new Set<string>();
	let resumed = false;
	const independentDeliveries: RunReport["independentDeliveries"] = [];
	const steps: StepReport[] = defs.map((def) => {
		const recorded = (attempts[def.id] ?? []).map((a) => ({ round: a.result?.round ?? 0, status: a.result?.status ?? "unknown" }));
		const agent = def.type === "agent";
		const own = agent ? traces.filter((t) => def.task && lead(t.task) === lead(def.task)) : [];
		own.forEach((t) => claimed.add(t.dir));
		const rows: AttemptReport[] = recorded.map((a, i) => {
			if (!agent) return { ...a, worker: { trace: "ok", edits: { successful: 0, intermediate: 0, final: 0 } }, findingsDelivered: 0 };
			const { worker, delivered } = workerReport(own[i]);
			return { ...a, worker, findingsDelivered: delivered };
		});
		if (rows.some((r, i) => i > 0 && r.round <= rows[i - 1]!.round)) resumed = true;
		if (INDEPENDENT_STEPS.has(def.id)) for (const r of rows) if (r.findingsDelivered) independentDeliveries.push({ step: def.id, round: r.round, count: r.findingsDelivered });
		const final = finals.get(def.id);
		const last = rows.at(-1);
		const mismatch = last && final && (final.status !== last.status || (final.round !== undefined && final.round !== last.round)) ? `last attempt r${last.round} ${last.status}, final state r${final.round ?? "?"} ${final.status}` : undefined;
		return { id: def.id, type: def.type ?? "unknown", finalStatus: final?.status ?? "absent", attemptCount: rows.length, attempts: rows, findings: { inDefinition: countFindingsBlocks(def.task) }, ...(mismatch ? { mismatch } : {}) };
	});
	const count = (stepId: string) => attempts[stepId]?.length ?? 0;
	return { id, status: saved.state?.status ?? "unknown", round: saved.state?.round, steps, builds: count("build"), reviews: count("review"), resumed, independentDeliveries, unassignedTraces: traces.filter((t) => !claimed.has(t.dir)).length };
}

/** Builds the report for every saved workflow run under the trial root. */
export async function buildTrialReport(root: string): Promise<TrialReport> {
	const dir = path.join(root, "runs", "workflow-runs");
	const ids = (await readdir(dir, { withFileTypes: true }).catch(() => [])).filter((e) => e.isDirectory()).map((e) => e.name).sort();
	const runs: RunReport[] = [];
	for (const id of ids) {
		const saved = await readJson<SavedRun>(path.join(dir, id, "run.json"));
		if (saved) runs.push(await reportRun(root, id, saved));
	}
	return { runs };
}

const slash = (values: (number | null)[]): string => values.map((v) => (v === null ? "unavailable" : String(v))).join("/");

/** Plain text for the trial log. */
export function formatTrialReport(report: TrialReport): string {
	const lines: string[] = [];
	for (const run of report.runs) {
		lines.push(`run ${run.id.slice(0, 8)}: ${run.status}${run.round ? ` (round ${run.round})` : ""}${run.resumed ? ", resumed (attempts from more than one invocation)" : ""}`);
		for (const s of run.steps) {
			if (!s.attemptCount) { lines.push(`  ${s.id}: ${s.finalStatus}, no attempts`); continue; }
			let line = `  ${s.id}: attempts ${s.attemptCount} [${s.attempts.map((a) => `r${a.round} ${a.status}`).join(", ")}]`;
			if (s.type === "agent") {
				const edits = s.attempts.map((a) => (a.worker.trace === "unavailable" ? null : a.worker.edits.successful));
				const mid = s.attempts.map((a) => (a.worker.trace === "unavailable" ? null : a.worker.edits.intermediate));
				const marks = s.attempts.filter((a) => a.worker.trace === "truncated").length;
				line += `; edits ${slash(edits)} (intermediate ${slash(mid)}); findings in definition ${s.findings.inDefinition}, delivered ${slash(s.attempts.map((a) => a.findingsDelivered))}`;
				if (marks) line += `; ${marks} truncated trace${marks > 1 ? "s" : ""}`;
			}
			if (s.mismatch) line += `; MISMATCH ${s.mismatch}`;
			lines.push(line);
		}
		lines.push(`  builds ${run.builds}, reviews ${run.reviews}`);
		if (run.independentDeliveries.length) lines.push(`  UNEXPECTED findings in independent steps: ${run.independentDeliveries.map((d) => `${d.step} r${d.round} x${d.count}`).join(", ")}`);
		if (run.unassignedTraces) lines.push(`  ${run.unassignedTraces} worker trace(s) matched no recorded attempt`);
	}
	if (!report.runs.length) lines.push("no saved workflow run found");
	return lines.join("\n");
}
