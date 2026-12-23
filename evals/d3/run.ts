// REL3-A6 D3d: lightweight RTL repair-loop runner. Real runAgent + FPGA agent edit tools, no workflow, no Factory, no Vivado.
// Usage: tsx evals/d3/run.ts --model <id> --server lmstudio|ollama --configs A,B,C,D,E --cases <ids|all> --lang en|ja --repeat N --out runs/d3/<tag>
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runAgent, type RunResult, type RunOptions } from "../../src/agent.ts";
import { lineDiff } from "../../src/diff.ts";
import { fetchLoadedContextTokens } from "../../src/speculative.ts";
import type { ServerConfig } from "../../src/model.ts";
import { withIcarusOnPath } from "../../desktop/icarus-path.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const CONTEXT = 16384;
export const MAX_ATTEMPTS = 3;
/** Agent time limit per attempt, identical for every arm and recorded per row. Equals agents/fpga/agent.json maxSeconds, which the 2026-12-20 comparison ran under. Not the server request timeout. */
export const ATTEMPT_SECONDS = 600;

export type ConfigId = "A" | "B" | "C" | "D" | "D0" | "E";
/** A existing baseline; B +edit lint; C +edit integrity; D +references in the task; D0 = D with the original 0808918 retrieval (frozen copy, original query, no dedup); E +run_sim for the worker. */
export const CONFIGS: Record<ConfigId, { editLint: boolean; editIntegrity: boolean; refs: boolean; runSim: boolean; frozenRefs?: boolean }> = {
	A: { editLint: false, editIntegrity: false, refs: false, runSim: false },
	B: { editLint: true, editIntegrity: false, refs: false, runSim: false },
	C: { editLint: true, editIntegrity: true, refs: false, runSim: false },
	D: { editLint: true, editIntegrity: true, refs: true, runSim: false },
	D0: { editLint: true, editIntegrity: true, refs: true, runSim: false, frozenRefs: true },
	E: { editLint: true, editIntegrity: true, refs: true, runSim: true },
};
export const EDIT_TOOLS = ["read_file", "write_file", "replace_lines", "edit_text", "search_code", "compile"];

export interface CaseJson { id: string; family: string; split: "overlap" | "unseen"; top: string; editable: string[]; report: { en: string; ja: string }; publicBench: string; publicTop: string; defects: string[] }
export interface JudgeResult { verdict: "pass" | "fail" | "infra"; firstFailure?: string; detail?: string; ms: number }
/** `infra: true` marks an explicit simulator/infrastructure loss; it is never read as a design failure. */
export interface PublicResult { pass: boolean; infra?: boolean; firstFailure?: string; output: string; ms: number }
export type RefLike = Record<string, unknown>;

export interface Deps {
	runAgent: (o: RunOptions) => Promise<RunResult>;
	judge: (caseId: string, workspace: string) => Promise<JudgeResult>;
	runPublic: (caseId: string, workspace: string) => Promise<PublicResult>;
	/** `excludeIds`: references already delivered this task on the same public failure. The runner filters the result too. */
	retrieve?: (q: { text: string; source?: string }, o: { limit?: number; maxTokens?: number; excludeIds?: string[] }) => RefLike[];
	/** D0 only: the frozen 0808918 retriever and formatter (evals/d3/frozen-0808918). */
	retrieveFrozen?: (q: { text: string; source?: string }, o: { limit?: number; maxTokens?: number }) => RefLike[];
	formatFrozen?: (refs: RefLike[]) => string;
	format?: (refs: RefLike[]) => string;
	/** Context check before each task; undefined = skip (tests). */
	checkContext?: (server: ServerConfig) => Promise<{ ok: boolean; loaded?: number }>;
	fetchFn?: typeof fetch;
}

export interface Row {
	/** Explicit per-attempt agent limit; `serverTimeoutSeconds` is the separate model-request timeout. */
	attemptSeconds: number; serverTimeoutSeconds?: number;
	case: string; family: string; split: string; config: string; lang: string; repeat: number; model: string;
	verdict: "pass" | "fail" | "infra"; attemptsUsed: number; firstJudgePassAttempt: number | null; firstAttemptSuccess: boolean;
	publicPass: boolean; publicPassLost: boolean; compileCalls: number; simCalls: number; interactiveSimRequests: number; interactiveSimMs: number; simGuardSkips: number; publicMs: number; judgeMs: number; lintFindings: number; integrityFindings: number;
	refsDelivered: number; refsUsed: number; refIds: string[]; modelCalls: number; promptTokensFirst: number; promptTokensLast: number; outputTokens: number;
	ms: number; edits: number; wholeFileRewrites: number; linesChanged: number; infra: boolean; infraReason?: string; attempts: AttemptRow[];
	/** refsUsed is a text-match heuristic, not proof of use. */
	refsUsedMethod: "text-match-heuristic";
	/** Harness-side public reproduction on the starting design (refs configs only); not counted in simCalls or attempts. */
	reproduction?: { simCalls: number; ms: number; pass: boolean; infra: boolean };
}
export interface AttemptRow {
	attemptSeconds: number;
	attempt: number; judge: string; publicPass: boolean; stop: string; serverFailure: boolean; modelCalls: number; toolCalls: number; compileCalls: number; simCalls: number; interactiveSimRequests: number; interactiveSimMs: number; simGuardSkips: number; publicMs: number; judgeMs: number;
	lintFindings: number; integrityFindings: number; refIds: string[]; refScores: number[]; refsUsed: number; edits: number; wholeFileRewrites: number; linesChanged: number;
	promptTokensFirst: number; promptTokensLast: number; outputTokens: number; ms: number; traceDir: string;
	/** refIds/refScores are only references actually placed in this attempt's prompt. */
	refReason: RefReason; refEvidence: "public-failure" | "none"; refsSuppressed: string[];
	/** The sealed judge passed while the public bench failed: not counted as a pass. */
	judgePassPublicFail: boolean;
}
export type RefReason = "off" | "delivered" | "none-retrieved" | "repeat-suppressed";

/** Identity keeps signal names and expected/observed values; only workspace location and volatile cycle/time counters vary. */
export function failureIdentity(firstFailure: string | undefined): string {
	return (firstFailure ?? "")
		.replace(/(?:[A-Za-z]:)?(?:[/\\][^\s:]+)*[/\\]workspace[/\\]/gi, "workspace/")
		.replace(/\b(?:cycle|cycles|time|timestamp)\s*[:=]?\s*\d+(?:\.\d+)?\b/gi, "")
		.replace(/(?:サイクル|時刻|時間)\s*[:=]?\s*\d+(?:\.\d+)?/g, "")
		.replace(/[\\/]+/g, "/").replace(/\s+/g, " ").trim();
}

/** Findings are counted from tool results in the trace: lines the lint and integrity feedback start with. */
export const LINT_LINE = /^\s*Lint:/;
export const INTEGRITY_LINE = /^\s*Integrity:/;

export function loadCaseJson(dir: string): CaseJson { return JSON.parse(readFileSync(path.join(dir, "case.json"), "utf8")) as CaseJson; }

async function readTrace(traceDir: string): Promise<Array<Record<string, unknown>>> {
	try { return (await readFile(path.join(traceDir, "trace.jsonl"), "utf8")).split("\n").filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as Record<string, unknown>]; } catch { return []; } }); } catch { return []; }
}

export interface TraceCounts { compileTool: number; simTool: number; simRequests: number; simMs: number; simGuardSkips: number; lint: number; integrity: number; edits: number; rewrites: number; workerText: string }
export function countTrace(events: Array<Record<string, unknown>>, editable: string[]): TraceCounts {
	const c: TraceCounts = { compileTool: 0, simTool: 0, simRequests: 0, simMs: 0, simGuardSkips: 0, lint: 0, integrity: 0, edits: 0, rewrites: 0, workerText: "" };
	const norm = (p: unknown) => String(p ?? "").replace(/\\/g, "/");
	const names = new Set(editable.map(norm));
	const calls: string[] = [];
	const pendingWrites: Array<{ id: string; path: string }> = [];
	for (const e of events) {
		if (e.type === "tool_call") {
			if (e.tool === "compile") c.compileTool++;
			if (e.tool === "run_sim") { c.simTool++; c.simRequests++; }
			if (e.tool === "write_file") pendingWrites.push({ id: String(e.id ?? ""), path: norm((e.args as Record<string, unknown> | undefined)?.path) });
			calls.push(JSON.stringify(e.args ?? {}), typeof e.content === "string" ? e.content : "");
		} else if (e.type === "tool_result") {
			if (e.tool === "run_sim") c.simMs += Number(e.ms ?? 0);
			const writeIndex = pendingWrites.findIndex((w) => (e.id ? w.id === String(e.id) : e.tool === "write_file"));
			if (writeIndex >= 0 && e.tool === "write_file") {
				const [write] = pendingWrites.splice(writeIndex, 1);
				if (e.ok === true && Boolean(e.edit) && names.has(write!.path)) c.rewrites++;
			}
			const text = String(e.text ?? "");
			for (const line of text.split("\n")) { if (LINT_LINE.test(line)) c.lint++; if (INTEGRITY_LINE.test(line)) c.integrity++; }
			if (e.ok && e.edit && ["write_file", "replace_lines", "edit_text"].includes(String(e.tool))) c.edits++;
		}
		if (e.type === "guard" && e.tool === "run_sim" && e.blocked === true) c.simGuardSkips++;
	}
	c.workerText = calls.join("\n");
	return c;
}

/** Heuristic: the worker's calls or final reply mention a delivered reference id, module name or distinctive title word. */
export function refTerms(ref: RefLike): string[] {
	const out: string[] = [];
	for (const k of ["id", "module", "name", "title"]) { const v = ref[k]; if (typeof v === "string" && v.length >= 4) out.push(v.toLowerCase()); }
	return out;
}
export function refUsed(refs: RefLike[], workerText: string, finalText: string): number {
	const hay = (workerText + "\n" + finalText).toLowerCase();
	return refs.filter((r) => refTerms(r).some((t) => hay.includes(t))).length;
}

function changedLines(before: Map<string, string>, after: Map<string, string>): number {
	let n = 0;
	for (const [rel, b] of before) n += lineDiff(b, after.get(rel) ?? "", 0).filter((d) => d.kind !== "same").length;
	return n;
}
async function snapshot(ws: string, files: string[]): Promise<Map<string, string>> {
	const m = new Map<string, string>();
	for (const f of files) m.set(f, await readFile(path.join(ws, f), "utf8").catch(() => ""));
	return m;
}

export function firstPrompt(c: CaseJson, lang: "en" | "ja"): string {
	const files = c.editable.join(", ");
	return lang === "ja"
		? `${c.report.ja}\n\n編集してよいファイル: ${files}\n公開テストベンチ ${c.publicBench} が問題を示しています (変更しないこと)。設計を修正してください。`
		: `${c.report.en}\n\nFiles you may edit: ${files}\nThe public bench ${c.publicBench} shows the problem (do not change it). Fix the design.`;
}
/** Retry text mirrors Factory's: same task, the public bench's first failing line, the files the last attempt changed. Never judge content. */
export function retryPrompt(c: CaseJson, lang: "en" | "ja", prev: { publicPass: boolean; firstFailure?: string }, diff: string): string {
	const fail = prev.publicPass
		? (lang === "ja" ? "公開テストベンチは通過しましたが、独立した検査がまだ失敗しています。" : "The public bench passes but an independent check still fails.")
		: (lang === "ja" ? `公開テストベンチの最初の失敗: ${prev.firstFailure ?? "(不明)"}` : `First failing line of the public bench: ${prev.firstFailure ?? "(unknown)"}`);
	const head = lang === "ja" ? "前回の試行は不十分でした。" : "The previous attempt was not enough.";
	const changed = lang === "ja" ? "前回変更されたファイル (差分):" : "Files the previous attempt changed (diff):";
	return `${firstPrompt(c, lang)}\n\n${head}\n${fail}\n${changed}\n${diff || "(none)"}`;
}

function compactDiff(before: Map<string, string>, after: Map<string, string>): string {
	const out: string[] = [];
	for (const [rel, b] of before) {
		const d = lineDiff(b, after.get(rel) ?? "", 1).filter((x) => x.kind !== "same");
		if (!d.length) continue;
		out.push(`--- ${rel}`, ...d.slice(0, 30).map((x) => `${x.kind === "add" ? "+" : "-"}${x.line}: ${x.text}`));
		if (d.length > 30) out.push(`(${d.length - 30} more changed lines)`);
	}
	return out.join("\n");
}

/** The public bench is given: protect its folder, or only the file when it sits at the workspace root. */
export function protectFor(bench: string): string[] {
	const n = bench.replace(/\\/g, "/");
	const dir = path.posix.dirname(n);
	return dir === "." ? [n] : [dir + "/"];
}

export interface TaskArgs {
	caseDir: string; config: ConfigId; lang: "en" | "ja"; repeat: number; model: string; server: ServerConfig; serverName: string; outDir: string;
	commands: RunOptions["commands"]; deps: Deps; maxAttempts?: number; seconds?: number; exec?: RunOptions["exec"];
}

/** Runs one task and appends its metrics row to <outDir>/results.jsonl. */
export async function runTask(a: TaskArgs): Promise<Row> {
	const row = await runTaskInner(a);
	mkdirSync(a.outDir, { recursive: true });
	appendFileSync(path.join(a.outDir, "results.jsonl"), JSON.stringify(row) + "\n");
	return row;
}

async function runTaskInner(a: TaskArgs): Promise<Row> {
	const c = loadCaseJson(a.caseDir);
	const cfg = CONFIGS[a.config];
	const maxAttempts = a.maxAttempts ?? MAX_ATTEMPTS;
	const base: Row = { case: c.id, family: c.family, split: c.split, config: a.config, lang: a.lang, repeat: a.repeat, model: a.model, verdict: "fail", attemptsUsed: 0, firstJudgePassAttempt: null, firstAttemptSuccess: false, publicPass: false, publicPassLost: false, compileCalls: 0, simCalls: 0, interactiveSimRequests: 0, interactiveSimMs: 0, simGuardSkips: 0, publicMs: 0, judgeMs: 0, lintFindings: 0, integrityFindings: 0, refsDelivered: 0, refsUsed: 0, refIds: [], modelCalls: 0, promptTokensFirst: 0, promptTokensLast: 0, outputTokens: 0, ms: 0, edits: 0, wholeFileRewrites: 0, linesChanged: 0, infra: false, attempts: [], refsUsedMethod: "text-match-heuristic", attemptSeconds: a.seconds ?? ATTEMPT_SECONDS, ...((a.server as { seconds?: number }).seconds !== undefined ? { serverTimeoutSeconds: (a.server as { seconds?: number }).seconds } : {}) };
	const t0 = Date.now();
	const infra = (reason: string): Row => ({ ...base, verdict: "infra", infra: true, infraReason: reason, ms: Date.now() - t0 });
	if (a.deps.checkContext) {
		const chk = await a.deps.checkContext(a.server);
		if (!chk.ok) return infra(`served context ${chk.loaded ?? "unknown"} != ${CONTEXT}`);
	}
	// Only workspace/ is copied; sealed/ never is.
	const root = await mkdtemp(path.join(tmpdir(), `d3-${c.id}-${a.config}-`));
	const ws = path.join(root, "workspace");
	try {
		await cp(path.join(a.caseDir, "workspace"), ws, { recursive: true });
		const runsDir = path.join(a.outDir, "traces");
		const tools = cfg.runSim ? [...EDIT_TOOLS, "run_sim"] : EDIT_TOOLS;
		let prompt = firstPrompt(c, a.lang);
		let prev: { publicPass: boolean; firstFailure?: string } | undefined;
		let publicEverPassed = false;
		// Retrieval sees what Factory's reproduce step sees: the public bench's first failure on the starting design.
		// Harness-side, so it is not counted as a solver sim call. Needed for Japanese reports, whose words do not match the English index.
		let reproduced: string | undefined;
		if (cfg.refs && (cfg.frozenRefs ? a.deps.retrieveFrozen : a.deps.retrieve)) {
			const r = await a.deps.runPublic(c.id, ws);
			base.reproduction = { simCalls: 1, ms: r.ms, pass: r.pass, infra: Boolean(r.infra) };
			if (r.infra) return infra(`public bench infrastructure (reproduction): ${r.firstFailure ?? ""}`.slice(0, 200));
			if (!r.pass) reproduced = r.firstFailure;
		}
		// Per task: delivered reference ids grouped by public failure identity. Each task starts empty.
		const delivered = new Map<string, Set<string>>();
		const refId = (r: RefLike) => String(r.id ?? r.module ?? "?");
		for (let attempt = 1; attempt <= maxAttempts; attempt++) {
			const before = await snapshot(ws, c.editable);
			let text = prompt;
			let refs: RefLike[] = [];
			let refReason: RefReason = "off";
			let excludeIds: string[] = [];
			// Current public evidence only: after a public pass there is no failure line, never the stale initial one.
			const evidence = prev ? (prev.publicPass ? undefined : prev.firstFailure) : reproduced;
			if (cfg.frozenRefs && a.deps.retrieveFrozen && a.deps.formatFrozen) {
				// Original 0808918 behavior: query = report + last failure (or the reproduction), no per-task dedup.
				const source = [...before.values()].join("\n");
				refs = a.deps.retrieveFrozen({ text: `${c.report[a.lang]}\n${prev?.firstFailure ?? reproduced ?? ""}`, source }, { limit: 3, maxTokens: 500 });
				refReason = refs.length ? "delivered" : "none-retrieved";
				if (refs.length) text += `\n\n${a.deps.formatFrozen(refs)}`;
			} else if (cfg.refs && a.deps.retrieve && a.deps.format) {
				const source = [...before.values()].join("\n");
				const key = failureIdentity(evidence);
				const seen = delivered.get(key) ?? new Set<string>();
				excludeIds = [...seen];
				refs = a.deps.retrieve({ text: `${c.report[a.lang]}\n${evidence ?? ""}`, source }, { limit: 3, maxTokens: 500, excludeIds }).filter((r) => !seen.has(refId(r)));
				const block = refs.length ? a.deps.format(refs) : "";
				if (!block) refs = [];
				refReason = refs.length ? "delivered" : excludeIds.length ? "repeat-suppressed" : "none-retrieved";
				if (refs.length) {
					text += `\n\n${block}`;
					for (const r of refs) seen.add(refId(r));
					delivered.set(key, seen);
				}
			}
			const options: RunOptions & { editLint?: boolean; editIntegrity?: boolean } = {
				agentDir: path.join(REPO, "agents", "fpga"), workspace: ws, task: text, server: a.server, serverName: a.serverName, commands: a.commands, runsDir,
				overrides: { tools }, protect: protectFor(c.publicBench), compileAfterEdit: true, errorLibraryHints: true, captureEdits: true,
				exec: a.exec, fetchFn: a.deps.fetchFn, maxSeconds: base.attemptSeconds, editLint: cfg.editLint, editIntegrity: cfg.editIntegrity,
			};
			const res = await a.deps.runAgent(options);
			const events = res.traceDir ? await readTrace(res.traceDir) : [];
			const tc = countTrace(events, c.editable);
			const after = await snapshot(ws, c.editable);
			const pub = await a.deps.runPublic(c.id, ws);
			const judged = await a.deps.judge(c.id, ws);
			const serverFail = Boolean(res.serverFailure);
			const ar: AttemptRow = {
				attempt, judge: judged.verdict, publicPass: pub.pass, stop: res.reason, serverFailure: serverFail, modelCalls: res.modelCalls, toolCalls: res.toolCalls,
				compileCalls: (res.features?.compileAfterEdit.checks ?? 0) + tc.compileTool, simCalls: tc.simTool + 1, interactiveSimRequests: tc.simRequests, interactiveSimMs: tc.simMs, simGuardSkips: tc.simGuardSkips, publicMs: pub.ms, judgeMs: judged.ms, lintFindings: tc.lint, integrityFindings: tc.integrity,
				refIds: refs.map(refId), refScores: refs.map((r) => Number(r.score ?? 0)), refsUsed: refUsed(refs, tc.workerText, res.finalText),
				edits: tc.edits, wholeFileRewrites: tc.rewrites, linesChanged: changedLines(before, after), promptTokensFirst: res.firstPromptTokens, promptTokensLast: res.lastPromptTokens,
				outputTokens: res.outputTokens, ms: res.ms, traceDir: res.traceDir, attemptSeconds: base.attemptSeconds,
				refReason, refEvidence: evidence ? "public-failure" : "none", refsSuppressed: excludeIds, judgePassPublicFail: judged.verdict === "pass" && !pub.pass && !pub.infra,
			};
			base.attempts.push(ar);
			base.attemptsUsed = attempt;
			base.compileCalls += ar.compileCalls; base.simCalls += ar.simCalls; base.interactiveSimRequests += ar.interactiveSimRequests; base.interactiveSimMs += ar.interactiveSimMs; base.simGuardSkips += ar.simGuardSkips; base.publicMs += ar.publicMs; base.judgeMs += ar.judgeMs; base.lintFindings += ar.lintFindings; base.integrityFindings += ar.integrityFindings;
			base.refsDelivered += refs.length; base.refsUsed += ar.refsUsed; base.refIds.push(...ar.refIds); base.modelCalls += ar.modelCalls;
			base.promptTokensFirst += ar.promptTokensFirst; base.promptTokensLast += ar.promptTokensLast; base.outputTokens += ar.outputTokens;
			base.edits += ar.edits; base.wholeFileRewrites += ar.wholeFileRewrites; base.linesChanged += ar.linesChanged; base.publicPass = pub.pass;
			if (pub.pass) publicEverPassed = true;
			else if (publicEverPassed) base.publicPassLost = true;
			if (serverFail) { return { ...base, verdict: "infra", infra: true, infraReason: `model server failure: ${res.error ?? res.reason}`, ms: Date.now() - t0 }; }
			if (pub.infra) return { ...base, verdict: "infra", infra: true, infraReason: `public bench infrastructure: ${pub.firstFailure ?? ""}`.slice(0, 200), ms: Date.now() - t0 };
			if (judged.verdict === "infra") return { ...base, verdict: "infra", infra: true, infraReason: `judge infrastructure: ${judged.detail ?? judged.firstFailure ?? ""}`.slice(0, 200), ms: Date.now() - t0 };
			// Success needs both the sealed judge and the public bench; a judge-only pass is a false-pass risk.
			if (judged.verdict === "pass" && pub.pass) { base.verdict = "pass"; base.firstJudgePassAttempt = attempt; base.firstAttemptSuccess = attempt === 1; break; }
			prev = { publicPass: pub.pass, firstFailure: pub.pass ? undefined : pub.firstFailure };
			prompt = retryPrompt(c, a.lang, prev, compactDiff(before, after));
		}
		return { ...base, ms: Date.now() - t0 };
	} finally {
		await rm(root, { recursive: true, force: true }).catch(() => {});
	}
}

export interface MatrixTask { label: string; run: () => Promise<Row> }
export const STOP_FILE = "STOP";

/** Refuses an existing nonempty outDir before any work, so results.jsonl never mixes invocations. */
export function assertFreshOutDir(outDir: string): void {
	if (existsSync(outDir) && readdirSync(outDir).length) throw new Error(`output folder is not empty: ${outDir} (choose a new --out; nothing was run or overwritten)`);
}

/** Strictly sequential. Checks <outDir>/STOP before each task and rewrites summary.md after each, so a stop keeps the partial summary. No resume. */
export async function runMatrix(m: { outDir: string; tasks: MatrixTask[]; log?: (s: string) => void }): Promise<{ rows: Row[]; stopped: boolean }> {
	assertFreshOutDir(m.outDir);
	mkdirSync(m.outDir, { recursive: true });
	const rows: Row[] = [];
	let stopped = false;
	const write = () => writeFileSync(path.join(m.outDir, "summary.md"), summaryTable(rows) + (stopped ? `\nStopped by outDir/${STOP_FILE} after ${rows.length}/${m.tasks.length} tasks.\n` : ""));
	for (const t of m.tasks) {
		if (existsSync(path.join(m.outDir, STOP_FILE))) { stopped = true; break; }
		const row = await t.run();
		rows.push(row);
		m.log?.(`${t.label}: ${row.verdict}${row.infra ? ` (${row.infraReason})` : ""} attempts=${row.attemptsUsed} calls=${row.modelCalls}`);
		write();
	}
	write();
	return { rows, stopped };
}

export function summaryTable(rows: Row[]): string {
	const lines = ["| config | tasks | pass | first-attempt | infra | public pass | compile | sim calls | interactive sim requests/ms | public/judge ms | sim guard skips | lint | integrity | refs delivered/used (heuristic) | model calls | prompt tok (last) | out tok | ms | edits | rewrites | lines | public lost |", "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|"];
	for (const cfg of [...new Set(rows.map((r) => r.config))].sort()) {
		const rs = rows.filter((r) => r.config === cfg);
		const live = rs.filter((r) => !r.infra);
		const sum = (f: (r: Row) => number) => rs.reduce((s, r) => s + f(r), 0);
		lines.push(`| ${cfg} | ${live.length}${rs.length !== live.length ? `+${rs.length - live.length} infra` : ""} | ${live.filter((r) => r.verdict === "pass").length} | ${live.filter((r) => r.firstAttemptSuccess).length} | ${rs.length - live.length} | ${live.filter((r) => r.publicPass).length} | ${sum((r) => r.compileCalls)} | ${sum((r) => r.simCalls)} | ${sum((r) => r.interactiveSimRequests)}/${sum((r) => r.interactiveSimMs)} | ${sum((r) => r.publicMs)}/${sum((r) => r.judgeMs)} | ${sum((r) => r.simGuardSkips)} | ${sum((r) => r.lintFindings)} | ${sum((r) => r.integrityFindings)} | ${sum((r) => r.refsDelivered)}/${sum((r) => r.refsUsed)} | ${sum((r) => r.modelCalls)} | ${sum((r) => r.promptTokensLast)} | ${sum((r) => r.outputTokens)} | ${sum((r) => r.ms)} | ${sum((r) => r.edits)} | ${sum((r) => r.wholeFileRewrites)} | ${sum((r) => r.linesChanged)} | ${live.filter((r) => r.publicPassLost).length} |`);
	}
	const repro = rows.filter((r) => r.reproduction);
	if (repro.length) lines.push("", `Harness public reproductions (not in sim or attempts): ${repro.length}, ${repro.reduce((s, r) => s + r.reproduction!.ms, 0)} ms.`);
	lines.push("", "| case | split | config | lang | rep | verdict | first judge pass | attempts | public |", "|---|---|---|---|---|---|---|---|---|");
	for (const r of rows) lines.push(`| ${r.case} | ${r.split} | ${r.config} | ${r.lang} | ${r.repeat} | ${r.verdict}${r.infra ? ` (${r.infraReason ?? "infra"})` : ""} | ${r.firstJudgePassAttempt ?? "-"} | ${r.attemptsUsed} | ${r.publicPass ? "pass" : "fail"} |`);
	return lines.join("\n") + "\n";
}

function parseArgs(argv: string[]): Record<string, string> {
	const o: Record<string, string> = {};
	for (let i = 0; i < argv.length; i++) if (argv[i]!.startsWith("--")) o[argv[i]!.slice(2)] = argv[i + 1] && !argv[i + 1]!.startsWith("--") ? argv[++i]! : "true";
	return o;
}

export function serverFor(kind: string, model: string): ServerConfig {
	if (kind === "lmstudio") return { baseUrl: "http://127.0.0.1:1234/v1", lmStudio: true, model, temperature: 0.2, seconds: 900, contextTokens: CONTEXT };
	return { baseUrl: "http://localhost:11434/v1", model, temperature: 0.2, seconds: 900, contextTokens: CONTEXT };
}

async function main(): Promise<void> {
	const o = parseArgs(process.argv.slice(2));
	const model = o.model ?? "";
	if (!model) throw new Error("--model is required");
	const kind = o.server ?? "lmstudio";
	const configs = (o.configs ?? "A").split(",").map((s) => s.trim().toUpperCase()) as ConfigId[];
	for (const c of configs) if (!CONFIGS[c]) throw new Error(`unknown config ${c}`);
	const lang = (o.lang ?? "en") as "en" | "ja";
	const repeat = Number(o.repeat ?? 1);
	const outDir = path.resolve(REPO, o.out ?? `runs/d3/${Date.now()}`);
	assertFreshOutDir(outDir);

	const cases = await import(pathToFileURL(path.join(REPO, "evals/d3/cases.ts")).href).catch((e) => { throw new Error(`evals/d3/cases.ts is not available: ${e.message}`); }) as { listCases: () => Array<{ id: string }>; caseDir: (id: string) => string };
	const judgeMod = await import(pathToFileURL(path.join(REPO, "evals/d3/judge.ts")).href).catch((e) => { throw new Error(`evals/d3/judge.ts is not available: ${e.message}`); }) as { judge: Deps["judge"] };
	const publicMod = await import(pathToFileURL(path.join(REPO, "evals/d3/public.ts")).href).catch((e) => { throw new Error(`evals/d3/public.ts is not available: ${e.message}`); }) as { runPublic: Deps["runPublic"] };
	const frozenMod = configs.some((c) => CONFIGS[c].frozenRefs)
		? await import(pathToFileURL(path.join(REPO, "evals/d3/frozen-0808918/rtl-refs.ts")).href) as { retrieveRtlReferences: Deps["retrieveFrozen"]; formatRtlReferences: Deps["formatFrozen"] }
		: undefined;
	const refsMod = configs.some((c) => CONFIGS[c].refs && !CONFIGS[c].frozenRefs)
		? await import(pathToFileURL(path.join(REPO, "src/knowledge/rtl-refs.ts")).href).catch((e) => { throw new Error(`src/knowledge/rtl-refs.ts is not available: ${e.message}`); }) as { retrieveRtlReferences: Deps["retrieve"]; formatRtlReferences: Deps["format"] }
		: undefined;

	const ids = o.cases && o.cases !== "all" ? o.cases.split(",") : cases.listCases().map((c) => c.id);
	const cfgJson = JSON.parse(readFileSync(path.join(REPO, "config.json"), "utf8")) as { commands: RunOptions["commands"] };
	// Icarus on PATH for this process and its children.
	const env = withIcarusOnPath(process.env as Record<string, string>);
	for (const [k, v] of Object.entries(env)) if (typeof v === "string" && process.env[k] !== v) process.env[k] = v;
	const server = serverFor(kind, model);
	const deps: Deps = {
		runAgent, judge: judgeMod.judge, runPublic: publicMod.runPublic, retrieve: refsMod?.retrieveRtlReferences, format: refsMod?.formatRtlReferences, retrieveFrozen: frozenMod?.retrieveRtlReferences, formatFrozen: frozenMod?.formatRtlReferences,
		checkContext: async (s) => { const loaded = await fetchLoadedContextTokens({ ...s, contextTokens: undefined }); return { ok: loaded === CONTEXT || o["skip-context-check"] === "true", loaded }; },
	};
	// Strictly sequential: repeat, case, config.
	const tasks: MatrixTask[] = [];
	for (let rep = 1; rep <= repeat; rep++) for (const id of ids) for (const config of configs) {
		tasks.push({ label: `${id} ${config} ${lang} #${rep}`, run: () => runTask({ caseDir: cases.caseDir(id), config, lang, repeat: rep, model, server, serverName: kind, outDir, commands: cfgJson.commands, deps }) });
	}
	const { rows, stopped } = await runMatrix({ outDir, tasks, log: (s) => console.log(s) });
	console.log(summaryTable(rows));
	if (stopped) console.log(`Stopped by ${path.join(outDir, STOP_FILE)} after ${rows.length}/${tasks.length} tasks.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
