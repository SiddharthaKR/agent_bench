import fs from "node:fs";
import path from "node:path";
import { BASE_CHECK_TOOL_RE } from "../../../../src/escalate.ts";
import {
	classifyFailureCategory,
	classifyFailureType,
	extractFirstError,
	extractMismatchDetails,
} from "./analyze.ts";
import type {
	LoadRunsOptions,
	ModeName,
	SuiteName,
	TaskRecord,
	TraceStep,
	TraceSummary,
} from "./types.ts";

function readJson<T>(file: string): T | undefined {
	try {
		return JSON.parse(fs.readFileSync(file, "utf8")) as T;
	} catch {
		return undefined;
	}
}

function readText(file: string): string {
	try {
		return fs.readFileSync(file, "utf8");
	} catch {
		return "";
	}
}

function findFiles(dir: string, targetName: string, skipDirs: Set<string> = new Set()): string[] {
	if (!fs.existsSync(dir)) return [];
	const out: string[] = [];
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			if (!skipDirs.has(entry.name)) out.push(...findFiles(full, targetName, skipDirs));
		} else if (entry.name === targetName) {
			out.push(full);
		}
	}
	return out;
}

const CHECK_TOOL_RE = BASE_CHECK_TOOL_RE;
const EDIT_TOOL_RE = /^(?:write_file|replace_lines|edit_file|patch)$/i;

export function parseTraceSummary(traceDirOrTracesDir: string): TraceSummary {
	const empty: TraceSummary = { fixedByLoop: false, repairRounds: 0, steps: [] };
	if (!traceDirOrTracesDir || !fs.existsSync(traceDirOrTracesDir)) return empty;

	const direct = path.join(traceDirOrTracesDir, "trace.jsonl");
	const traceFiles = fs.existsSync(direct)
		? [direct]
		: findFiles(traceDirOrTracesDir, "trace.jsonl").sort();

	if (traceFiles.length === 0) return empty;

	let modelCalls = 0;
	let toolCalls = 0;
	let tokensIn = 0;
	let tokensOut = 0;
	let elapsedMs = 0;
	let hasModelCalls = false;
	let hasTokensIn = false;
	let hasTokensOut = false;
	let hasMs = false;
	let reason: string | undefined;
	let server: string | undefined;
	let model: string | undefined;

	const steps: TraceStep[] = [];
	let sawFailedCheck = false;
	let fixedByLoop = false;
	let firstCheckOk: boolean | undefined;
	let repairRounds = 0;
	let inRepairCycle = false;
	const ttftMsValues: number[] = [];
	const genTokValues: number[] = [];
	let hasStopInfo = false;
	let sawRunaway = false;
	let finishedServer: string | undefined;
	let finishedModel: string | undefined;

	for (const tf of traceFiles) {
		const dir = path.dirname(tf);
		const summary = readJson<Record<string, unknown>>(path.join(dir, "summary.json"));
		if (summary) {
			if (typeof summary.modelCalls === "number") { modelCalls += summary.modelCalls; hasModelCalls = true; }
			if (typeof summary.toolCalls === "number") { toolCalls += summary.toolCalls; }
			const pTok = typeof summary.lastPromptTokens === "number"
				? summary.lastPromptTokens
				: typeof summary.firstPromptTokens === "number" ? summary.firstPromptTokens : undefined;
			if (pTok !== undefined) { tokensIn += pTok; hasTokensIn = true; }
			if (typeof summary.outputTokens === "number") { tokensOut += summary.outputTokens; hasTokensOut = true; }
			if (typeof summary.ms === "number") { elapsedMs += summary.ms; hasMs = true; }
			if (typeof summary.reason === "string") reason = summary.reason;
			if (typeof summary.server === "string" && summary.server) finishedServer = summary.server;
			if (typeof summary.model === "string" && summary.model) finishedModel = summary.model;
			if (typeof summary.server === "string" && summary.server) server = summary.server;
			if (typeof summary.model === "string" && summary.model) model = summary.model;
		}

		const lines = readText(tf).split(/\r?\n/).filter(Boolean);
		let pendingTool: { tool: string; target: string } | undefined;
		for (const line of lines) {
			let ev: Record<string, unknown>;
			try { ev = JSON.parse(line) as Record<string, unknown>; } catch { continue; }

			if (ev.type === "request" && !summary) {
				modelCalls++;
				hasModelCalls = true;
			} else if (ev.type === "response") {
				if (!summary) {
					if (typeof ev.promptTokens === "number") { tokensIn = ev.promptTokens; hasTokensIn = true; }
					if (typeof ev.outputTokens === "number") { tokensOut += ev.outputTokens; hasTokensOut = true; }
				}
				if (typeof ev.ttftMs === "number" && Number.isFinite(ev.ttftMs)) ttftMsValues.push(ev.ttftMs);
				if (typeof ev.genTokPerSec === "number" && Number.isFinite(ev.genTokPerSec)) genTokValues.push(ev.genTokPerSec);
				const stopReason = typeof ev.stopReason === "string" ? ev.stopReason : typeof ev.finish === "string" ? ev.finish : undefined;
				if (stopReason !== undefined || typeof ev.runaway === "boolean") {
					hasStopInfo = true;
					if (ev.runaway === true || (stopReason !== undefined && /^(?:length|max_tokens)$/i.test(stopReason))) {
						sawRunaway = true;
					}
				}
			} else if (ev.type === "run_end" && typeof ev.reason === "string") {
				reason = ev.reason;
			} else if (ev.type === "escalate") {
				if (typeof ev.toServer === "string" && ev.toServer) server = ev.toServer;
				if (typeof ev.toModel === "string" && ev.toModel) model = ev.toModel;
			} else if (ev.type === "tool_call") {
				if (!summary) toolCalls++;
				const tool = String(ev.tool ?? "");
				const args = (ev.args && typeof ev.args === "object" ? ev.args : {}) as Record<string, unknown>;
				const target = String(args.path ?? args.files ?? args.command ?? "");
				pendingTool = { tool, target };
			} else if (ev.type === "tool_result") {
				const tool = String(ev.tool ?? pendingTool?.tool ?? "");
				const target = pendingTool?.target ?? "";
				const ok = Boolean(ev.ok);
				const text = String(ev.text ?? "");
				const firstLine = (text.split(/\r?\n/).find((l) => l.trim()) ?? "").trim().slice(0, 120);
				steps.push({ tool, target, ok, summary: firstLine });
				pendingTool = undefined;

				if (CHECK_TOOL_RE.test(tool)) {
					if (firstCheckOk === undefined) firstCheckOk = ok;
					if (!ok) {
						sawFailedCheck = true;
						if (!inRepairCycle) {
							inRepairCycle = true;
						}
					} else {
						if (sawFailedCheck) fixedByLoop = true;
						if (inRepairCycle) {
							repairRounds++;
							inRepairCycle = false;
						}
					}
				} else if (EDIT_TOOL_RE.test(tool) && inRepairCycle) {
					// Still in repair cycle until next check; if run ends without another check, count below
				}
			}
		}
	}

	if (inRepairCycle && steps.some((s) => EDIT_TOOL_RE.test(s.tool))) {
		repairRounds++;
	}

	const medianOf = (vals: number[]): number | undefined => {
		if (!vals.length) return undefined;
		const s = [...vals].sort((a, b) => a - b);
		const mid = Math.floor(s.length / 2);
		return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
	};
	const medTtftMs = medianOf(ttftMsValues);

	return {
		server,
		model,
		modelCalls: hasModelCalls ? modelCalls : undefined,
		toolCalls: steps.length > 0 || summaryExists(traceFiles) ? Math.max(toolCalls, steps.length) : undefined,
		tokensIn: hasTokensIn ? tokensIn : undefined,
		tokensOut: hasTokensOut ? tokensOut : undefined,
		elapsedMs: hasMs ? elapsedMs : undefined,
		reason,
		fixedByLoop,
		firstCheckOk,
		repairRounds,
		ttftS: medTtftMs !== undefined ? medTtftMs / 1000 : undefined,
		genTokPerSec: medianOf(genTokValues),
		runaway: hasStopInfo ? sawRunaway : undefined,
		steps,
	};
}

function summaryExists(traceFiles: string[]): boolean {
	return traceFiles.some((tf) => fs.existsSync(path.join(path.dirname(tf), "summary.json")));
}

function findAnswerFile(taskDir: string, preferredNames: string[]): string {
	for (const rel of preferredNames) {
		const full = path.join(taskDir, rel);
		if (fs.existsSync(full) && fs.statSync(full).isFile()) {
			return readText(full);
		}
	}
	return "";
}

function enrichFailure(record: TaskRecord): TaskRecord {
	if (record.pass) return record;
	const log = record.judgeLog ?? "";
	const code = record.answerCode ?? "";
	const failureType = classifyFailureType({
		verdict: record.verdict,
		log,
		traceReason: undefined,
		answerCode: record.answerCode,
	});
	record.failureType = failureType;

	const firstErr = extractFirstError(log);
	if (firstErr) {
		record.errorFile = firstErr.file;
		record.errorLine = firstErr.line;
		record.errorHint = firstErr.hint;
		record.firstError = firstErr.formatted;
	}

	if (failureType === "mismatch" || !record.firstError) {
		const mm = extractMismatchDetails(record.suite, log);
		if (mm) {
			record.mismatchDetail = mm.detail;
			record.mismatchSignal = mm.signal;
			if (!record.firstError) record.firstError = mm.detail.slice(0, 160);
		}
	}

	if (!record.firstError && log.trim()) {
		const firstLine = log.split(/\r?\n/).find((l) => l.trim()) ?? "";
		record.firstError = firstLine.trim().slice(0, 160);
	}

	record.failureCategory = classifyFailureCategory(
		`${record.firstError ?? ""}\n${log}`,
		code,
		failureType,
	);
	return record;
}

function normalizeLevel(level: string | undefined): string {
	if (!level) return "n/a";
	if (level === "heldout" || level === "held-out") return "held-out";
	if (level === "dev") return "dev";
	return level;
}

function inferVerilogEvalMode(runDirName: string, setup?: string): ModeName {
	const s = (setup ?? "").toLowerCase();
	if (s === "raw" || runDirName.endsWith("-raw")) return "raw";
	if (s === "cheap" || runDirName.endsWith("-cheap")) return "cheap";
	return "harness";
}

function loadVerilogEvalRun(runDir: string, folderKind: string): { runId: string; when: string; records: TaskRecord[] } {
	const runId = path.basename(runDir);
	const resultFiles = findFiles(runDir, "result.json", new Set(["traces", "judge", "work"])).sort();
	const records: TaskRecord[] = [];
	let runWhen = runId;

	for (const rf of resultFiles) {
		const row = readJson<Record<string, unknown>>(rf);
		if (!row || typeof row.task !== "string") continue;
		const taskDir = path.dirname(rf);
		const mode = inferVerilogEvalMode(folderKind, typeof row.setup === "string" ? row.setup : undefined);
		const judgeLog = readText(path.join(taskDir, "judge", "judge.log"))
			|| readText(path.join(taskDir, "judge", "compile.log")) + readText(path.join(taskDir, "judge", "simulate.log"));
		const answerCode = findAnswerFile(taskDir, ["judge/TopModule.sv", "TopModule.sv", "work/rtl/TopModule.sv"]);
		const traceDir = path.join(taskDir, "traces");
		const trace = parseTraceSummary(traceDir);
		const seconds = Number(row.seconds ?? 0);
		const when = typeof row.when === "string" ? row.when : runId;
		if (when > runWhen || runWhen === runId) runWhen = when;

		const tokensOut = trace.tokensOut;
		const tokensPerSec = tokensOut !== undefined && seconds > 0 ? tokensOut / seconds : undefined;
		const pass = Boolean(row.pass) || row.verdict === "PASS";
		const verdict = String(row.verdict ?? (pass ? "PASS" : "OTHER"));

		const rec: TaskRecord = {
			suite: "verilog-eval",
			task: row.task,
			level: normalizeLevel(typeof row.level === "string" ? row.level : undefined),
			server: trace.server || String(row.server ?? "unknown"),
			model: trace.model || String(row.model ?? "unknown"),
			mode,
			attempt: Number(row.attempt ?? 1),
			pass,
			verdict,
			answerCode,
			judgeLog,
			seconds,
			modelCalls: typeof row.modelCalls === "number" ? row.modelCalls : trace.modelCalls,
			toolCalls: typeof row.toolCalls === "number" ? row.toolCalls : trace.toolCalls,
			tokensIn: trace.tokensIn,
			tokensOut,
			tokensPerSec,
			ttftS: trace.ttftS,
			genTokPerSec: trace.genTokPerSec,
			firstTryPass: pass && (mode === "raw" || trace.firstCheckOk !== false),
			runaway: trace.runaway,
			repairRounds: trace.repairRounds,
			fixedByLoop: pass && trace.fixedByLoop,
			tracePath: fs.existsSync(traceDir) ? traceDir : undefined,
			traceSteps: trace.steps,
			...(trace.finishedServer ? { finishedServer: trace.finishedServer } : {}),
			...(trace.finishedModel ? { finishedModel: trace.finishedModel } : {}),
			when,
		};
		if (!rec.pass) {
			rec.failureType = classifyFailureType({
				verdict: rec.verdict,
				log: judgeLog,
				endedByTime: Boolean(row.endedByTime),
				traceReason: trace.reason,
				answerCode,
			});
		}
		records.push(enrichFailure(rec));
	}
	return { runId, when: runWhen, records };
}

interface TsvRow {
	[key: string]: string;
}

function parseTsv(file: string): TsvRow[] {
	if (!fs.existsSync(file)) return [];
	const lines = readText(file).split(/\r?\n/).filter(Boolean);
	if (lines.length < 2) return [];
	const headers = lines[0]!.split("\t");
	return lines.slice(1).map((line) => {
		const cols = line.split("\t");
		const obj: TsvRow = {};
		headers.forEach((h, i) => { obj[h] = cols[i] ?? ""; });
		return obj;
	});
}

function loadRtllmRuns(root: string): { runId: string; when: string; records: TaskRecord[] }[] {
	const tsvPath = path.join(root, "results.tsv");
	const tsvRows = parseTsv(tsvPath).filter((r) => r.suite === "rtllm");
	const byRun = new Map<string, TsvRow[]>();
	for (const r of tsvRows) {
		const runId = r.run || "unknown";
		const list = byRun.get(runId) ?? [];
		list.push(r);
		byRun.set(runId, list);
	}

	const rtllmBase = path.join(root, "bench", "rtllm");
	const out: { runId: string; when: string; records: TaskRecord[] }[] = [];

	for (const [runId, rows] of byRun.entries()) {
		const records: TaskRecord[] = [];
		let runWhen = runId;
		const attemptCounter = new Map<string, number>();

		for (const r of rows) {
			const task = r.task ?? "";
			const prevAtt = attemptCounter.get(task) ?? 0;
			const attempt = prevAtt + 1;
			attemptCounter.set(task, attempt);

			const taskDir = fs.existsSync(path.join(rtllmBase, runId, task, `run-${attempt}`))
				? path.join(rtllmBase, runId, task, `run-${attempt}`)
				: path.join(rtllmBase, runId, task);
			const judgeLog = readText(path.join(taskDir, "judge", "judge.log"));
			const answerCode = findAnswerFile(taskDir, [`${task}.v`, `${task}.sv`, `judge/${task}.v`, `judge/${task}.sv`]);
			const traceDir = path.join(taskDir, "_traces");
			const trace = parseTraceSummary(traceDir);
			const seconds = Number(r.seconds ?? 0);
			const when = r.when || runId;
			if (when > runWhen) runWhen = when;

			const pass = r.pass === "true" || r.verdict === "PASS";
			const mode = (r.mode === "harness" || r.mode === "cheap" ? r.mode : "raw") as ModeName;
			const tokensTotal = Number(r.tokens ?? 0);
			const tokensOut = trace.tokensOut ?? (tokensTotal > 0 ? tokensTotal : undefined);
			const tokensPerSec = tokensOut !== undefined && seconds > 0 ? tokensOut / seconds : undefined;

			const rec: TaskRecord = {
				suite: "rtllm",
				task,
				level: "n/a",
				server: trace.server || r.server || "unknown",
				model: trace.model || r.model || "unknown",
				mode,
				attempt,
				pass,
				verdict: r.verdict || (pass ? "PASS" : "OTHER"),
				answerCode,
				judgeLog,
				seconds,
				modelCalls: Number.isFinite(Number(r.model_calls)) && r.model_calls !== "" ? Number(r.model_calls) : trace.modelCalls,
				toolCalls: trace.toolCalls,
				tokensIn: trace.tokensIn,
				tokensOut,
				tokensPerSec,
				ttftS: trace.ttftS,
				genTokPerSec: trace.genTokPerSec,
				firstTryPass: pass && (mode === "raw" || trace.firstCheckOk !== false),
				runaway: trace.runaway,
				repairRounds: trace.repairRounds,
				fixedByLoop: pass && trace.fixedByLoop,
				tracePath: fs.existsSync(traceDir) ? traceDir : undefined,
				traceSteps: trace.steps,
				...(trace.finishedServer ? { finishedServer: trace.finishedServer } : {}),
				...(trace.finishedModel ? { finishedModel: trace.finishedModel } : {}),
				when,
			};
			records.push(enrichFailure(rec));
		}
		if (records.length) out.push({ runId, when: runWhen, records });
	}
	return out;
}

function loadProjectRuns(root: string): { runId: string; when: string; records: TaskRecord[] }[] {
	const base = path.join(root, "project-tasks");
	if (!fs.existsSync(base)) return [];
	const out: { runId: string; when: string; records: TaskRecord[] }[] = [];

	for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		const runDir = path.join(base, entry.name);
		const runId = entry.name;
		const resultFiles = findFiles(runDir, "result.json", new Set(["traces", "work", "build", "check"])).sort();
		const records: TaskRecord[] = [];
		let runWhen = runId;

		for (const rf of resultFiles) {
			const row = readJson<Record<string, unknown>>(rf);
			if (!row || typeof row.task !== "string") continue;
			const taskDir = path.dirname(rf);
			const traceDir = path.join(taskDir, "traces");
			const trace = parseTraceSummary(traceDir);
			const workFiles = fs.existsSync(path.join(taskDir, "work"))
				? fs.readdirSync(path.join(taskDir, "work")).filter((f) => /\.(v|sv)$/i.test(f)).map((f) => `work/${f}`)
				: [];
			const answerCode = findAnswerFile(taskDir, workFiles);
			const judgeLog = String(row.text ?? "");
			const seconds = Number(row.seconds ?? 0);
			const when = typeof row.when === "string" ? row.when : runId;
			const mode = (row.mode === "raw" || row.mode === "cheap" ? row.mode : "harness") as ModeName;
			const pass = Boolean(row.pass) || row.verdict === "PASS";
			const tokensOut = typeof row.tokens === "number" ? row.tokens : trace.tokensOut;
			const tokensPerSec = tokensOut !== undefined && seconds > 0 ? tokensOut / seconds : undefined;

			const rec: TaskRecord = {
				suite: "project",
				task: row.task,
				level: normalizeLevel(typeof row.level === "string" ? row.level : undefined),
				server: trace.server || String(row.server ?? "unknown"),
				model: trace.model || String(row.model ?? "unknown"),
				mode,
				attempt: Number(row.attempt ?? 1),
				pass,
				verdict: String(row.verdict ?? (pass ? "PASS" : "FAIL")),
				answerCode,
				judgeLog,
				seconds,
				modelCalls: typeof row.modelCalls === "number" ? row.modelCalls : trace.modelCalls,
				toolCalls: typeof row.toolCalls === "number" ? row.toolCalls : trace.toolCalls,
				tokensIn: trace.tokensIn,
				tokensOut,
				tokensPerSec,
				ttftS: trace.ttftS,
				genTokPerSec: trace.genTokPerSec,
				firstTryPass: pass && (mode === "raw" || trace.firstCheckOk !== false),
				runaway: trace.runaway,
				repairRounds: trace.repairRounds,
				fixedByLoop: pass && trace.fixedByLoop,
				tracePath: fs.existsSync(traceDir) ? traceDir : undefined,
				traceSteps: trace.steps,
				...(trace.finishedServer ? { finishedServer: trace.finishedServer } : {}),
				...(trace.finishedModel ? { finishedModel: trace.finishedModel } : {}),
				when,
			};
			records.push(enrichFailure(rec));
		}
		if (records.length) out.push({ runId, when: runWhen, records });
	}
	return out;
}

function stripTestSuffix(testId: string): string {
	const idx = testId.lastIndexOf(".");
	if (idx === -1) return testId;
	const suffix = testId.slice(idx + 1);
	return /^(?:test)?\d+$/.test(suffix) ? testId.slice(0, idx) : testId;
}

function loadCvdpRuns(root: string): { runId: string; when: string; records: TaskRecord[] }[] {
	const base = path.join(root, "bench", "cvdp");
	if (!fs.existsSync(base)) return [];
	const out: { runId: string; when: string; records: TaskRecord[] }[] = [];

	for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		const reportFile = path.join(base, entry.name, "report.json");
		if (!fs.existsSync(reportFile)) continue;
		const data = readJson<Record<string, unknown>>(reportFile);
		if (!data) continue;

		const match = /^work_(.+)-(raw|harness|cheap)$/.exec(entry.name);
		const server = match?.[1] ?? "unknown";
		const mode = (match?.[2] ?? "raw") as ModeName;
		const meta = (data.metadata && typeof data.metadata === "object" ? data.metadata : {}) as Record<string, unknown>;
		const model = String(meta.model_agent ?? meta.model ?? "unknown");
		const when = String(meta.timestamp ?? entry.name);
		const details = (data.test_details && typeof data.test_details === "object" ? data.test_details : {}) as Record<string, unknown>;
		const passing = Array.isArray(details.passing_tests) ? details.passing_tests : [];
		const failing = Array.isArray(details.failing_tests) ? details.failing_tests : [];

		const records: TaskRecord[] = [];
		const pushTest = (item: unknown, pass: boolean) => {
			const obj = (item && typeof item === "object" ? item : { test_id: String(item) }) as Record<string, unknown>;
			const rawId = String(obj.problem_id ?? obj.test_id ?? "unknown");
			const task = stripTestSuffix(rawId);
			const log = String(obj.error ?? obj.log ?? obj.message ?? "");
			const seconds = Number(obj.seconds ?? 0);
			const rec: TaskRecord = {
				suite: "cvdp",
				task,
				level: "n/a",
				server,
				model,
				mode,
				attempt: 1,
				pass,
				verdict: pass ? "PASS" : "FAIL",
				judgeLog: log,
				seconds: Number.isFinite(seconds) ? seconds : 0,
				firstTryPass: pass,
				repairRounds: 0,
				fixedByLoop: false,
				tracePath: path.join(base, entry.name),
				traceSteps: [],
				when,
			};
			records.push(enrichFailure(rec));
		};

		for (const item of passing) pushTest(item, true);
		for (const item of failing) pushTest(item, false);

		if (records.length) out.push({ runId: entry.name, when, records });
	}
	return out;
}

export async function loadSuiteRuns(options: LoadRunsOptions = {}): Promise<TaskRecord[]> {
	const root = path.resolve(options.root ?? "runs");
	const runs: { suite: SuiteName; runId: string; when: string; records: TaskRecord[] }[] = [];

	if (options.runs?.length) {
		for (const explicit of options.runs) {
			const abs = path.resolve(explicit);
			if (!fs.existsSync(abs)) continue;
			if (fs.existsSync(path.join(abs, "report.json"))) {
				const cvdp = loadCvdpRuns(path.dirname(path.dirname(abs))).find((r) => r.runId === path.basename(abs));
				if (cvdp) runs.push({ suite: "cvdp", ...cvdp });
			} else {
				const ve = loadVerilogEvalRun(abs, path.basename(path.dirname(abs)));
				if (ve.records.length) runs.push({ suite: "verilog-eval", ...ve });
			}
		}
	} else {
		// VerilogEval folders
		if (fs.existsSync(root)) {
			for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
				if (!entry.isDirectory() || !entry.name.startsWith("verilog-eval")) continue;
				const kindDir = path.join(root, entry.name);
				for (const sub of fs.readdirSync(kindDir, { withFileTypes: true })) {
					if (!sub.isDirectory() || sub.name.startsWith("reference-check")) continue;
					const ve = loadVerilogEvalRun(path.join(kindDir, sub.name), entry.name);
					if (ve.records.length) runs.push({ suite: "verilog-eval", ...ve });
				}
			}
		}
		for (const r of loadRtllmRuns(root)) runs.push({ suite: "rtllm", ...r });
		for (const r of loadProjectRuns(root)) runs.push({ suite: "project", ...r });
		for (const r of loadCvdpRuns(root)) runs.push({ suite: "cvdp", ...r });
	}

	// Flatten & filter
	const filteredRuns = runs.filter((run) => {
		if (options.suites?.length && !options.suites.includes(run.suite)) return false;
		if (options.since && run.when < options.since) return false;
		return true;
	});

	// Unless explicit --run was passed, pick the newest run per suite × server × mode
	let selectedRecords: TaskRecord[] = [];
	if (options.runs?.length) {
		selectedRecords = filteredRuns.flatMap((r) => r.records);
	} else {
		const newest = new Map<string, { when: string; runId: string; records: TaskRecord[] }>();
		for (const run of filteredRuns) {
			const groupBySSM = new Map<string, TaskRecord[]>();
			for (const rec of run.records) {
				if (options.servers?.length && !options.servers.includes(rec.server)) continue;
				if (options.modes?.length && !options.modes.includes(rec.mode)) continue;
				const key = `${rec.suite}\t${rec.server}\t${rec.mode}`;
				const list = groupBySSM.get(key) ?? [];
				list.push(rec);
				groupBySSM.set(key, list);
			}
			for (const [key, recs] of groupBySSM.entries()) {
				const existing = newest.get(key);
				if (!existing || run.runId > existing.runId || (run.runId === existing.runId && run.when > existing.when)) {
					newest.set(key, { when: run.when, runId: run.runId, records: recs });
				}
			}
		}
		selectedRecords = [...newest.values()].flatMap((v) => v.records);
	}

	return selectedRecords.filter((rec) => {
		if (options.suites?.length && !options.suites.includes(rec.suite)) return false;
		if (options.servers?.length && !options.servers.includes(rec.server)) return false;
		if (options.modes?.length && !options.modes.includes(rec.mode)) return false;
		if (options.since && rec.when < options.since) return false;
		return true;
	});
}
