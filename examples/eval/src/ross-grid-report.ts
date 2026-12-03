import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { Workflow, WorkflowStep } from "../../../src/shared/api.ts";
import { loadWorkflowChoice } from "./workflow-lookup.ts";

export interface CellTaskRecord {
	task: string;
	setup: string;
	workflow: string;
	agents: string[];
	verdict: string;
	pass: boolean;
}

export interface CellSummary {
	cell: "A" | "B" | "C" | "D";
	folder: string;
	setup: string;
	workflow: string;
	agents: string[];
	passed: number;
	total: number;
	tasks: Map<string, { passed: number; total: number; verdicts: string[] }>;
}

const SKIP_DIRS = new Set(["work", "build", "check", "traces", "agents"]);

async function findResultFiles(dir: string): Promise<string[]> {
	const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
	const files: string[] = [];
	for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			if (!SKIP_DIRS.has(entry.name)) files.push(...await findResultFiles(full));
		} else if (entry.isFile() && entry.name === "result.json") {
			files.push(full);
		}
	}
	return files;
}

function parseTsvRecords(raw: string): CellTaskRecord[] {
	const lines = raw.split(/\r?\n/).filter((line) => line.trim().length > 0);
	if (lines.length < 2) return [];
	const headers = lines[0]!.split("\t");
	const idx = (name: string) => headers.indexOf(name);
	const taskCol = idx("task");
	if (taskCol < 0) return [];
	const setupCol = idx("setup");
	const wfCol = idx("workflow");
	const verdictCol = idx("verdict");
	return lines.slice(1).map((line) => {
		const cols = line.split("\t");
		const verdict = verdictCol >= 0 ? (cols[verdictCol] ?? "FAIL") : "FAIL";
		return {
			task: cols[taskCol] ?? "",
			setup: setupCol >= 0 ? (cols[setupCol] ?? "") : "",
			workflow: wfCol >= 0 ? (cols[wfCol] ?? "") : "",
			agents: [],
			verdict,
			pass: verdict === "PASS",
		};
	}).filter((row) => row.task.length > 0);
}

export async function loadCellSummary(cell: "A" | "B" | "C" | "D", folder: string): Promise<CellSummary> {
	const files = await findResultFiles(folder);
	const records: CellTaskRecord[] = [];
	for (const file of files) {
		try {
			const parsed = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
			if (typeof parsed.task !== "string" || !parsed.task) continue;
			const verdict = typeof parsed.verdict === "string" ? parsed.verdict : (parsed.pass ? "PASS" : "FAIL");
			const agents = Array.isArray(parsed.agents)
				? parsed.agents.filter((item): item is string => typeof item === "string" && item.length > 0)
				: [];
			records.push({
				task: parsed.task,
				setup: typeof parsed.setup === "string" ? parsed.setup : "",
				workflow: typeof parsed.workflow === "string" ? parsed.workflow : "",
				agents,
				verdict,
				pass: parsed.pass === true || verdict === "PASS",
			});
		} catch {
			// Skip unreadable result files.
		}
	}
	if (records.length === 0) {
		const tsv = await readFile(path.join(folder, "results.tsv"), "utf8").catch(() => "");
		if (tsv) records.push(...parseTsvRecords(tsv));
	}

	const setups = new Set<string>();
	const workflows = new Set<string>();
	const agents = new Set<string>();
	const tasks = new Map<string, { passed: number; total: number; verdicts: string[] }>();
	let passed = 0;

	for (const row of records) {
		if (row.setup) setups.add(row.setup);
		if (row.workflow) workflows.add(row.workflow);
		for (const agent of row.agents) agents.add(agent);
		if (row.pass) passed++;
		const entry = tasks.get(row.task) ?? { passed: 0, total: 0, verdicts: [] };
		entry.total++;
		if (row.pass) entry.passed++;
		entry.verdicts.push(row.verdict);
		tasks.set(row.task, entry);
	}

	return {
		cell,
		folder,
		setup: setups.size ? [...setups].join(",") : "-",
		workflow: workflows.size ? [...workflows].join(",") : "-",
		agents: [...agents],
		passed,
		total: records.length,
		tasks,
	};
}

function stableStringify(value: unknown): string {
	if (value === null || typeof value !== "object") return JSON.stringify(value);
	if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
	const entries = Object.entries(value as Record<string, unknown>)
		.filter(([, v]) => v !== undefined)
		.sort(([a], [b]) => a.localeCompare(b));
	return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
}

function stepDifferences(index: number, a: WorkflowStep, b: WorkflowStep): string[] {
	const label = `step ${index + 1} (${a.id || b.id})`;
	const diffs: string[] = [];
	if (a.type !== b.type) {
		diffs.push(`${label}: type ${a.type} vs ${b.type}`);
		return diffs;
	}
	if ((a.enabled !== false) !== (b.enabled !== false)) diffs.push(`${label}: enabled state differs`);
	if (stableStringify(a.onFail ?? null) !== stableStringify(b.onFail ?? null)) diffs.push(`${label}: onFail differs`);
	if (Boolean(a.pause) !== Boolean(b.pause) || Boolean(a.once) !== Boolean(b.once) || (a.parallel ?? null) !== (b.parallel ?? null)) {
		diffs.push(`${label}: flow control differs`);
	}
	if (a.type === "agent" && b.type === "agent") {
		if (a.task !== b.task) diffs.push(`${label}: task differs`);
		if (stableStringify(a.retry ?? null) !== stableStringify(b.retry ?? null)) diffs.push(`${label}: retry differs`);
		if (stableStringify(a.tools ?? null) !== stableStringify(b.tools ?? null)) diffs.push(`${label}: tools differ`);
		if (stableStringify(a.skills ?? null) !== stableStringify(b.skills ?? null)) diffs.push(`${label}: skills differ`);
		if (stableStringify(a.protect ?? null) !== stableStringify(b.protect ?? null)) diffs.push(`${label}: protect differs`);
		if ((a.maxSeconds ?? null) !== (b.maxSeconds ?? null) || (a.maxTurns ?? null) !== (b.maxTurns ?? null)) {
			diffs.push(`${label}: limits differ`);
		}
		if ((a.server ?? null) !== (b.server ?? null) || (a.model ?? null) !== (b.model ?? null) || (a.temperature ?? null) !== (b.temperature ?? null)) {
			diffs.push(`${label}: model settings differ`);
		}
		return diffs;
	}
	if (a.type === "command" && b.type === "command") {
		if (
			stableStringify(a.command ?? null) !== stableStringify(b.command ?? null) ||
			(a.projectCommand ?? null) !== (b.projectCommand ?? null) ||
			Boolean(a.expectFailure) !== Boolean(b.expectFailure) ||
			(a.timeoutSec ?? null) !== (b.timeoutSec ?? null)
		) {
			diffs.push(`${label}: command differs`);
		}
		return diffs;
	}
	const stripName = (step: WorkflowStep) => ({ ...step, name: undefined });
	if (stableStringify(stripName(a)) !== stableStringify(stripName(b))) {
		diffs.push(`${label}: settings differ`);
	}
	return diffs;
}

/**
 * Compare two workflows step by step and return one warning line when they differ
 * in anything besides the `agent` field on agent steps.
 */
export function compareWorkflowFairness(workflowC: Workflow, workflowD: Workflow): string | undefined {
	if (workflowC.steps.length !== workflowD.steps.length) {
		return `Warning: C and D workflows differ besides their agents (step count: ${workflowC.steps.length} vs ${workflowD.steps.length}), so this test is not one-change-only.`;
	}
	const diffs: string[] = [];
	if (stableStringify(workflowC.vars ?? {}) !== stableStringify(workflowD.vars ?? {})) {
		diffs.push("workflow vars differ");
	}
	if (stableStringify(workflowC.protect ?? []) !== stableStringify(workflowD.protect ?? [])) {
		diffs.push("workflow protect differs");
	}
	for (let i = 0; i < workflowC.steps.length; i++) {
		diffs.push(...stepDifferences(i, workflowC.steps[i]!, workflowD.steps[i]!));
	}
	if (diffs.length === 0) return undefined;
	return `Warning: C and D workflows differ besides their agents (${diffs.join("; ")}), so this test is not one-change-only.`;
}

function formatTaskOutcome(entry: { passed: number; total: number; verdicts: string[] } | undefined): string {
	if (!entry) return "missing";
	if (entry.total === 1) return entry.verdicts[0] ?? (entry.passed === 1 ? "PASS" : "FAIL");
	return `${entry.passed}/${entry.total}`;
}

function formatTaskDiffs(label: string, base: CellSummary, next: CellSummary): string[] {
	const names = [...new Set([...base.tasks.keys(), ...next.tasks.keys()])].sort((a, b) => a.localeCompare(b));
	const diffs: string[] = [];
	for (const name of names) {
		const a = base.tasks.get(name);
		const b = next.tasks.get(name);
		if (!a || !b || a.passed !== b.passed || a.total !== b.total) {
			diffs.push(`  ${name}: ${formatTaskOutcome(a)} -> ${formatTaskOutcome(b)}`);
		}
	}
	return [label, ...(diffs.length ? diffs : ["  (none)"])];
}

export interface GridReportOptions {
	folders: [string, string, string, string];
	workflowC?: Workflow;
	workflowD?: Workflow;
	workflowSpecC?: string;
	workflowSpecD?: string;
	root?: string;
	dataDir?: string;
}

export async function buildRossGridReport(options: GridReportOptions): Promise<string> {
	const labels: ("A" | "B" | "C" | "D")[] = ["A", "B", "C", "D"];
	const summaries = await Promise.all(labels.map((cell, i) => loadCellSummary(cell, options.folders[i]!)));

	const rows = summaries.map((s) => [
		s.cell,
		s.setup,
		s.workflow,
		s.agents.length ? s.agents.join(",") : "-",
		`${s.passed}/${s.total}`,
	]);
	const header = ["cell", "setup", "workflow", "agents", "passed/total"];
	const widths = header.map((col, idx) => Math.max(col.length, ...rows.map((r) => r[idx]!.length)));
	const padRow = (cols: string[]) => cols.map((col, idx) => col.padEnd(widths[idx]!)).join("  ").trimEnd();

	const lines = [
		padRow(header),
		...rows.map(padRow),
		"",
		...formatTaskDiffs("Tasks where B differs from A:", summaries[0]!, summaries[1]!),
		"",
		...formatTaskDiffs("Tasks where D differs from C:", summaries[2]!, summaries[3]!),
	];

	let wfC = options.workflowC;
	let wfD = options.workflowD;
	const specC = options.workflowSpecC ?? (summaries[2]!.workflow !== "-" && summaries[2]!.workflow !== "built-in" ? summaries[2]!.workflow : undefined);
	const specD = options.workflowSpecD ?? (summaries[3]!.workflow !== "-" && summaries[3]!.workflow !== "built-in" ? summaries[3]!.workflow : undefined);
	if (!wfC && specC && options.root) {
		wfC = await loadWorkflowChoice(specC, { root: options.root, dataDir: options.dataDir }).catch(() => undefined);
	}
	if (!wfD && specD && options.root) {
		wfD = await loadWorkflowChoice(specD, { root: options.root, dataDir: options.dataDir }).catch(() => undefined);
	}
	if (wfC && wfD) {
		const warning = compareWorkflowFairness(wfC, wfD);
		if (warning) lines.push("", warning);
	}

	return lines.join("\n");
}
