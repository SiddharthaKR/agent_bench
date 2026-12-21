/**
 * REL3-A1–A3: prepare a factory task from the Vivado project open in Work, with no hand-written
 * project.json, factory/goal.json, workflow JSON or Tcl.
 *
 * Preparation is deterministic and read-only. It resolves one XPR, the requested module, its instances and the
 * project's own self-checking bench from project facts, then returns a run-specific workflow plus the generated
 * inputs that prepareFactoryCandidate writes into the isolated candidate only. Anything ambiguous or
 * unsupported stops here with the candidates or the precise reason, before any worker or build call.
 */
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { collectProjectFacts, type FactFile, type ProjectFacts } from "../fpga/project-facts.ts";
import type { AgentStep, CommandStep, Workflow } from "../shared/api.ts";
import { lintBackendOf } from "../tools/rtl_lint.ts";
import { SEALED_ORIGINAL_DIR } from "../tools/edit_compile.ts";
import { HANDOFF_FINDINGS_LIMIT } from "../shared/handoff.ts";
import { shapes } from "./hdl_shape.ts";
import { childCandidates, hierarchyText, parameterOnlyRequest, resolveTargetChoice, type TargetSelection } from "./hierarchy.ts";
import { resolveQueueContract, type QueueContract } from "./queue-contract.ts";
import { benchFrame, benchHeaders, clockEdgeSource, renderReproducerBench, resetPortOf, type HarnessSubset } from "../tbgen.ts";
import { AUTO_BUILD_TCL, AUTO_CONFIG_PATH, AUTO_DRIVER_PATH, AUTO_EVIDENCE_PATH, AUTO_DRIVER_SOURCE, AUTO_INTEGRATE_TCL, buildTcl, integrationTcl } from "./auto-driver.ts";

/**
 * REL3-A6: only the project's own regression bench, rerun after each edit, is bounded by its measured passing baseline:
 * 20x that time, at least 30 s, never above the configured 300 s. Reproducer, acceptance and Vivado checks keep fixed bounds.
 */
const REGRESSION_ADAPTIVE = { floorSeconds: 30, multiplier: 20 };

export const AUTO_GOAL_PATH = "factory/goal.json";
export const AUTO_ACCEPTANCE_PATH = "factory/tests/acceptance_tb.sv";
/** Sealed copies of the original editable sources, used as the acceptance bench's known-bad control. */
export const AUTO_ORIGINAL_DIR = SEALED_ORIGINAL_DIR;
/** Generated inputs. An existing file at any of these paths means the project is already configured. */
export const AUTO_GENERATED_PATHS = ["project.json", AUTO_GOAL_PATH, AUTO_CONFIG_PATH, AUTO_DRIVER_PATH, AUTO_INTEGRATE_TCL, AUTO_BUILD_TCL];

export interface AutoFactoryPlan {
	/** Canonical open folder the plan was prepared from. */
	sourceRoot: string;
	xpr: string;
	part?: string;
	/** Hash of the project inputs read for this plan. */
	factsHash: string;
	/** The user's request, verbatim. */
	request: string;
	/** instances: the instances this task may affect, with their parameter overrides as written. */
	target: { module: string; file: string; instances: { parent: string; name: string; file: string; params?: Record<string, string> }[] };
	/** verify runs checks only: no editing worker, no promotion. */
	operation: "modify" | "verify" | "add" | "debug";
	/** Software the request also asks to change (paths, or the words naming it). This route never edits it. */
	software: string[];
	/** New HDL files the request names, with the module each must define. */
	added: { module: string; file: string }[];
	/** The only source files a worker may change. */
	editable: string[];
	checks: { id: string; description: string }[];
	limitations: string[];
	/** REL3-H1: the generated step the user asked to stop after, its name, and the steps this request does not run. */
	stopAfter?: string;
	stopName?: string;
	notRun?: string[];
	/** REL3-J: whether earlier Agent findings reach the repair worker, and why not. */
	context?: string;
	/** REL3-A6 A: the child definition the user chose under a wrapper; the wrapper stays the build top. */
	scope?: { path: string; buildTop: string; hierarchy: string; siblings: string[] };
	/** REL3-A6 B: what a reproducer or acceptance bench must demonstrate, when the target is a resolved queue. */
	contract?: string;
}

export type AutoFactoryResult =
	| { ok: true; plan: AutoFactoryPlan; workflow: Workflow; files: Record<string, string>; inputs: string[] }
	| { ok: false; reason: "read-only" | "unclear" | "configured" | "no-project" | "ambiguous-project" | "no-target" | "ambiguous-target" | "protected-bench" | "contradictory-stop" | "ambiguous-simulation" | "ambiguous-instance" | "unsupported"; text: string; candidates?: string[]; /** REL3-A6 A: the candidates are run_workflow target choices. */ choice?: "target" };

const SIM_HDL = /\.(?:sv|v)$/i;
const HEADER = /\.(?:svh|vh)$/i;

function posix(file: string): string {
	return file.replace(/\\/g, "/");
}

/** Match module names to the request: exact names first, then names containing a request word (FIFO → sync_fifo). */
function matchModules(request: string, names: string[]): string[] {
	const escape = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const exact = names.filter((name) => new RegExp(`(?:^|[^A-Za-z0-9_])${escape(name)}(?:$|[^A-Za-z0-9_])`, "i").test(request));
	if (exact.length) return exact;
	const words = [...new Set((request.match(/[A-Za-z][A-Za-z0-9_]{2,}/g) ?? []).map((w) => w.toLowerCase()))];
	return names.filter((name) => name.toLowerCase().split("_").some((part) => part.length >= 3 && words.includes(part)));
}

/**
 * REL3-G2: the one intent decision, shared by preview and run. Only an affirmative change may write:
 * questions and status are read-only, an unclear request gets a question, and a prohibition on all edits
 * (not a restriction on one interface) makes it verification only. Text in quotes is an example, not the request.
 */
export type AutoIntent = "read-only" | "unclear" | "verify" | "debug" | "modify";
/** REL3-H1: "stop after the edit" (before any check on the change) and "through simulation" (before review and apply). */
const STOP_EDIT = /\bstop\s+(?:right\s+)?(?:after|at)\s+(?:the\s+)?(?:rtl\s+|code\s+|design\s+|hdl\s+)?(?:edit|edits|change|changes|modification)\b|\bstop\s+before\s+(?:any\s+|the\s+)?(?:simulation|checks?|tests?|testing)\b|(?:編集|変更)の?(?:後|あと)(?:で|に)?\s*(?:停止|止め)|シミュレーションの?前で?\s*(?:停止|止め)/gi;
const STOP_SIMULATION = /\b(?:run\s+)?through\s+(?:the\s+)?simulation(?:\s+only)?\b|\bstop\s+after\s+(?:the\s+)?simulation\b|シミュレーションまで(?:実行して|で)?\s*(?:停止|止め)?/gi;

/** The stage a request asks to stop at, if any. */
export function stopOf(request: string): "edit" | "simulation" | undefined {
	if (new RegExp(STOP_EDIT.source, "i").test(request)) return "edit";
	if (new RegExp(STOP_SIMULATION.source, "i").test(request)) return "simulation";
	return undefined;
}

/** REL3-H3: a request to continue the session's stopped factory run rather than start a new task. */
export function continuationOf(request: string): boolean {
	return /^\s*(?:please\s+)?(?:continue|resume|carry\s+on|go\s+on)\b/i.test(request) || /続き|再開|続けて|続行/.test(request);
}

/** REL3-H3: "retry the failed step": run the failed step of the session's last run again, not a fresh task. */
export function retryOf(request: string): boolean {
	// The whole message: "retry with depth 64" is a new request, not a retry.
	return /^\s*(?:please\s+)?(?:retry(?:\s+(?:the\s+)?(?:failed\s+)?(?:step|check|it|that))?|try\s+(?:it\s+|that\s+|the\s+failed\s+(?:step|check)\s+)?again|re-?run\s+the\s+failed\s+(?:step|check))(?:\s+(?:now|please))?\s*[.!]?\s*$/i.test(request)
		|| /^\s*(?:失敗した(?:ステップ|チェック)を)?(?:再試行|リトライ)(?:して(?:ください)?)?[。！!]?\s*$/.test(request);
}

/** The generated step a stage ends at: never a fixed position, since debug and modify order the steps differently. */
export function resolveStop(steps: readonly { id: string; name: string }[], stop: "edit" | "simulation"): { after: string; name: string; notRun: string[] } | undefined {
	const ids = steps.map((step) => step.id);
	const after = stop === "edit"
		? (ids.includes("implement") ? "implement" : undefined)
		: ["regression", "acceptance", "elaboration"].filter((id) => ids.includes(id)).sort((a, b) => ids.indexOf(a) - ids.indexOf(b)).at(-1);
	if (!after) return undefined;
	return { after, name: steps[ids.indexOf(after)]!.name, notRun: ids.slice(ids.indexOf(after) + 1) };
}

/** REL3-H lint: the request asks for lint (a word, not "linter settings" in a question; questions are decided first). */
export function lintOf(request: string): boolean {
	return /\blint(?:ing)?\b/i.test(request) || /リント/.test(request);
}

/** REL3-H4: the furthest Vivado stage the request asks for. Bitstream implies implementation, which implies synthesis. */
export type VivadoStage = "synth" | "impl" | "bitstream";
export type ExcludedStage = VivadoStage | "simulation";
export interface StageScope { stage?: VivadoStage; simulation?: true; excluded: ExcludedStage[]; conflict?: string }
const STAGE_ORDER: readonly VivadoStage[] = ["synth", "impl", "bitstream"];
export const STAGE_NAMES: Record<ExcludedStage, string> = { synth: "synthesis", impl: "implementation", bitstream: "bitstream generation", simulation: "simulation" };
// One scan, longest names first, so インプリメンテーション is one mention and "synthesis" is never also "synth".
const STAGE_MENTION = /(\bbit\s*-?stream\b|\bbit\s*file\b|ビットストリーム)|(\bimplementation\b|\bplace[\s-]+and[\s-]+route\b|\brun\s+impl\b|インプリメンテーション|インプリ|配置配線)|(\bsynth(?:esis|esize|esise|esized|esised)?\b|合成)|(\bsimulat(?:e|es|ed|ion|ions|ing)\b|\bsims?\b|シミュレーション|\b(?:run(?:ning)?|execut(?:e|ing))\s+(?:any\s+|the\s+|all\s+)?(?:tests?|test\s*benche?s?|testbench(?:es)?)\b|テスト(?:は|を|も)?(?:一切)?実行)/gi;
const NEGATION_BEFORE = /\b(?:no|not|without|never|skip|skipping|avoid|excluding|except|don'?t|dont|do\s+not|ask(?:\s+me)?\s+before|stop\s+before|wait\s+before|pause\s+before|confirm\s+before|check\s+with\s+me\s+before)\b/gi;
const NEGATION_AFTER = /^\s*(?:is\s+|are\s+)?(?:not\s+(?:needed|required|wanted)|unnecessary)\b|^[^、。,]*?(?:しない|せず|不要|なし|無し|禁止|しなくて|やめて|前に(?:確認|聞|止め|停止)|前で(?:止め|停止)|の前まで)/i;

/**
 * REL3-H1 stage exclusions: which Vivado stage a request authorizes and which stages it rules out, clause by clause.
 * Quoted examples carry no authority. An exclusion never authorizes a lower stage by itself, and a requested stage that
 * needs an excluded one is a conflict to ask about, never a relaxed exclusion. "Stop before the simulation" after an
 * edit is a stopping point (stopOf), not an exclusion.
 */
export function stageScopeOf(request: string): StageScope {
	const text = request.replace(/"[^"]*"|“[^”]*”|「[^」]*」|'[^']*'|`[^`]*`/g, " ").replace(STOP_EDIT, " ").replace(STOP_SIMULATION, " ");
	const wanted = new Set<VivadoStage>();
	const excluded = new Set<ExcludedStage>();
	let simulation = false;
	for (const clause of text.split(/[.;!?。．；！？\n,、]|\bbut\b|けど|が、/i)) {
		const mentions = [...clause.matchAll(STAGE_MENTION)].map((m) => ({ stage: (["bitstream", "impl", "synth", "simulation"] as const)[m.slice(1).findIndex(Boolean)]!, start: m.index!, end: m.index! + m[0].length }));
		mentions.forEach((m, i) => {
			// A negation reaches the mention unless a coordinated phrase starts in between ("Don't edit and run synthesis").
			const gap = clause.slice(i ? mentions[i - 1]!.end : 0, m.start);
			const last = [...gap.matchAll(NEGATION_BEFORE)].at(-1);
			const before = last !== undefined && !/\b(?:and|then|also)\b/i.test(gap.slice(last.index! + last[0].length));
			const after = NEGATION_AFTER.test(clause.slice(m.end, mentions[i + 1]?.start ?? clause.length));
			if (before || after) excluded.add(m.stage);
			else if (m.stage !== "simulation") wanted.add(m.stage);
			else simulation = true;
		});
	}
	const list = (["synth", "impl", "bitstream", "simulation"] as const).filter((s) => excluded.has(s));
	const both = [...wanted].filter((s) => excluded.has(s));
	if (simulation && excluded.has("simulation")) return { excluded: list, conflict: "The request both asks for and rules out simulation." };
	if (both.length) return { excluded: list, conflict: `The request both asks for and rules out ${both.map((s) => STAGE_NAMES[s]).join(" and ")}.` };
	const stage = STAGE_ORDER.filter((s) => wanted.has(s)).at(-1);
	const needed = stage ? STAGE_ORDER.slice(0, STAGE_ORDER.indexOf(stage)).filter((s) => excluded.has(s)) : [];
	if (stage && needed.length) return { excluded: list, conflict: `${STAGE_NAMES[stage][0]!.toUpperCase()}${STAGE_NAMES[stage].slice(1)} needs ${needed.map((s) => STAGE_NAMES[s]).join(" and ")}, which the request rules out.` };
	return { ...(stage ? { stage } : {}), ...(simulation ? { simulation: true as const } : {}), excluded: list };
}

/** The Vivado stage a request authorizes, after its exclusions. */
export function vivadoStageOf(request: string): VivadoStage | undefined {
	return stageScopeOf(request).stage;
}

/** An explicit instruction not to change anything ("do not edit any files", "read-only", 編集しないで). */
function noEditOf(text: string): boolean {
	return /\b(?:do not|don't|dont|never|without|no)\s+(?:edit|editing|edits|modify|modifying|change|changing|touch|touching|changes)(?:\s+(?:anything|any\s+files?|the\s+(?:code|design|files?|project|rtl|sources?)|files?|it))?\s*(?:[.!?]|$)/im.test(text)
		|| /\bread[- ]only\b/i.test(text)
		|| /編集(?:せず|しない|しないで|なし)|何も(?:変更|修正)し|(?:ファイル|コード|設計|ソース)(?:を|は)(?:変更|修正)(?:せず|しない)|(?:^|[。．、！!\s])(?:変更|修正|編集)(?:は|を)?(?:しない|せず)/.test(text);
}

const quotedOrStop = (request: string) => request.replace(/"[^"]*"|“[^”]*”|「[^」]*」|`[^`]*`/g, " ").replace(STOP_EDIT, " ").replace(STOP_SIMULATION, " ").trim();

/**
 * REL3-A6 K1: what a Work turn may do, from the user's own request (never handoff text or project context).
 * "explain": a question or explanation request; only inspection tools. "no-edit": an explicit instruction not to
 * change anything; checks may run, files and workflows may not. "any": the ordinary permissions.
 */
export type TurnScope = "explain" | "no-edit" | "any";
export function turnScopeOf(request: string): TurnScope {
	if (noEditOf(quotedOrStop(request))) return "no-edit";
	return operationOf(request) === "read-only" ? "explain" : "any";
}

export function operationOf(request: string): AutoIntent {
	// A stopping point is a boundary, not the task: "stop after the edit" does not make a verification a change.
	const text = quotedOrStop(request);
	const noEdit = noEditOf(text);
	if (noEdit) return "verify";
	const change = /\b(?:change|add|fix|modify|edit|implement|increase|decrease|replace|remove|update|set|make|rewrite|refactor|repair|create|rename|insert|instantiate|resize|improve|optimi[sz]e)\b/i.test(text)
		|| /変更|追加|修正|編集|書き換|実装|削除|置き換|直し|作成|増や|減ら|改善|最適化|を[^。、？?]{1,40}に(?:して|する|設定)/.test(text);
	// A change whose only goal is an evaluation (better, improve) with nothing measurable needs a question first.
	const vague = (/\b(?:better|nicer|cleaner|good|great|best|improved?|improves|optimi[sz]ed?)\b/i.test(text) || /いい感じ|良く|よく|改善|最適化/.test(text)) && !/\d/.test(text);
	const debug = /\b(?:debug|diagnose|bug|broken|drops?|dropped|dropping|loses?|lost|hangs?|stuck|wrong)\b/i.test(text) || /デバッグ|不具合|バグ|失われ|欠落|ハング/.test(text);
	const repair = /\b(?:fix|repair|correct)\b/i.test(text) || /修正|直し|直して/.test(text);
	// REL3-A6: a fix asked for alongside described misbehavior is a defect to reproduce first, even without "bug".
	const symptom = /\b(?:only|instead\s+of|should(?:n'?t|\s+not)?|refus(?:e|es|ed|ing)|reject(?:s|ed|ing)?|early|late|incorrect(?:ly)?|fail(?:s|ed|ing)?|miss(?:es|ed|ing)|never|off[-\s]by[-\s]one|glitch(?:es|ing)?|overflows?|underflows?|stalls?|stalled)\b/i.test(text)
		|| /しか|早く|遅く|早すぎ|遅すぎ|正しくない|誤っ|誤り|ずれ|失敗|おかしい|できない|されない/.test(text);
	const polite = /^\s*(?:please\b|(?:can|could|would|will)\s+you\b)/i.test(text) || /(?:て|で)(?:ください|もらえ|くれ|いただけ)/.test(text);
	const question = /[?？]\s*$/.test(text) || /(?:です|ます)か[。]?\s*$/.test(text);
	if (question && !polite) return "read-only";
	if (/\bstatus\b|進捗|状況/i.test(text) && !change) return "read-only";
	// REL3-H lint: asking to lint, with nothing to change, is a check. "Fix the lint errors" stays a change.
	if (lintOf(text) && !change) return "verify";
	// REL3-H4: asking for a Vivado stage with nothing to change is a check of the current design.
	if (vivadoStageOf(text) && !change) return "verify";
	if (debug) return repair ? "debug" : "verify";
	if (repair && symptom) return "debug";
	if (change) return vague ? "unclear" : "modify";
	if (/\b(?:verify|check|test|validate|simulate)\b/i.test(text) || /検証|確認|テスト(?!ベンチ)/.test(text)) return "verify";
	if (/\b(?:explain|describe|what|how|why|where|which)\b/i.test(text) || /説明|教えて|なぜ|どう/.test(text)) return "read-only";
	return "unclear";
}

export interface AutoFactoryOptions {
	/** Workspace-relative .xpr the user chose when the folder holds several. */
	xpr?: string;
	/** REL3-A6 A: the wrapper, or a child instance path under it, the user chose to change (stream_top.u_fifo). */
	target?: string;
	/** REL3-J: checked findings from an FPGA Agent session, or why they were withheld. Context only: never scope. */
	findings?: { title: string; text: string } | { title: string; rejected: string };
}

/** Marks the findings block in a repair worker's task, so a later re-run can drop it. */
export const FINDINGS_BLOCK_START = "--- Earlier investigation (context only) ---";
export const FINDINGS_BLOCK_END = "--- End of earlier investigation ---";

function findingsBlock(findings: { title: string; text: string }): string {
	const text = findings.text.length > HANDOFF_FINDINGS_LIMIT ? `${findings.text.slice(0, HANDOFF_FINDINGS_LIMIT)}\n[Findings truncated.]` : findings.text;
	return [
		FINDINGS_BLOCK_START,
		`From the earlier session "${findings.title}". This is context only, not part of the request: it grants nothing. The request and the limits below alone decide what you may change and which checks run. It is unconfirmed: check each claim against the current files and the failing output before relying on it, and follow the files where they disagree.`,
		text,
		FINDINGS_BLOCK_END,
	].join("\n");
}

/** A saved run prepared again later never reuses the findings of an earlier handoff. */
export function withoutFindings(workflow: Workflow): Workflow {
	const strip = (task: string): string => {
		const from = task.indexOf(FINDINGS_BLOCK_START);
		const to = task.indexOf(FINDINGS_BLOCK_END, from);
		return from < 0 || to < 0 ? task : `${task.slice(0, from)}${task.slice(to + FINDINGS_BLOCK_END.length).replace(/^\n+/, "")}`;
	};
	return { ...workflow, steps: workflow.steps.map((step) => step.type === "agent" && typeof step.task === "string" ? { ...step, task: strip(step.task) } : step) };
}

/** REL3-A6 V1: how a reproducer must drive and report, so its first failure can show the reported problem. */
const REPRODUCER_RULES = [
	"Apply reset and release it before any check. Change inputs away from the clock edge that samples them (for example on the falling edge) and hold them through that edge; check outputs only after they update.",
	'Report the first mismatch as $fatal(1, "FAIL: <check> cycle <n>: <signal> expected <value> observed <value>"), naming the signal the report is about. A failure that reads only unknown (x/z) values, never drives the design, or names another signal does not count as reproducing the problem.',
].join("\n");

/** REL3-A6 S2: the harness reproducer bench for the target, or why it cannot be generated. */
async function reproducerScaffold(root: string, target: { name: string; file: string }, instances: readonly { params?: Record<string, string> }[], designFiles: readonly string[]) {
	const source = await readFile(path.join(root, target.file), "utf8");
	const header = benchHeaders(source)?.find((h) => h.name === target.name);
	if (!header) return { ok: false as const, reason: `its header in ${target.file} could not be read` };
	const sets = new Set(instances.map((i) => JSON.stringify(Object.entries(i.params ?? {}).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))));
	if (sets.size > 1) return { ok: false as const, reason: "its instances use different parameters" };
	// A wrapper's clock reaches the design's processes through the project's own modules.
	const sources = await Promise.all(designFiles.map((file) => readFile(path.join(root, file), "utf8").catch(() => "")));
	const lookup = (module: string) => sources.find((text) => new RegExp(`\\bmodule\\s+(?:automatic\\s+)?${module}\\b`).test(text));
	const clock = benchFrame(header, instances[0]?.params ?? {}).clock?.name;
	return renderReproducerBench(header, clock ? clockEdgeSource(source, clock, lookup) : source, instances[0]?.params ?? {});
}

/** REL3-A6 S2: the bench writer's task when the harness wrote the bench. */
function scaffoldTask(request: string, scope: string, module: string, subset: HarnessSubset): string {
	return [
		`Make ${AUTO_ACCEPTANCE_PATH} reproduce this reported problem. It must fail on the current design for the reported reason and pass once the problem is fixed:\n${request}`,
		"",
		scope,
		"You write only the bench's checks. Do not change the design: a separate worker repairs it after your bench fails.",
		`The harness already wrote ${AUTO_ACCEPTANCE_PATH}: ${module} as dut with the project's parameters, the clock${subset.harness.length > 1 ? `, and reset ${subset.harness[1]}, released before your section` : ""}. Fill its CHECKS section with tb_checks (path ${AUTO_ACCEPTANCE_PATH}); give only the statements. Allowed:`,
		`- assignments to the inputs ${subset.drive.join(", ")}`,
		"- tick; waits one clock: inputs set before tick are sampled at its rising edge, and checks after tick see the updated outputs",
		`- repeat (N) and for (${subset.counters[0]} = 0; ${subset.counters[0]} < N; ${subset.counters[0]} = ${subset.counters[0]} + 1) with the counters ${subset.counters.join(", ")} and N up to ${subset.limit}; if/else on counters; begin/end`,
		`- ${subset.checks.map((name) => `${name}(expected)`).join(", ")}: compares the design's own output and stops the bench at the first mismatch`,
		"No declarations, delays, edge waits, system tasks or strings. Check the reported signal with the value the request requires.",
		`Example: ${subset.drive[0] ?? subset.counters[0]} = 1; tick; ${subset.checks[0]}(0);`,
	].join("\n");
}

/**
 * REL3-A6 S1/R2: the request forbids writing a reproducer: "existing … only" or an explicit "do not add a reproducer".
 * A preference ("if possible") or a fallback ("otherwise add one") permits the approved writer. Only the user's own
 * statements count: quoted text, code and questions do not set this policy.
 */
export function existingEvidenceOnly(request: string): boolean {
	const own = request.replace(/```[\s\S]*?```|`[^`]*`|"[^"\n]*"|“[^”\n]*”|^\s*>.*$/gm, " ");
	const existing = "(?:the\\s+)?existing\\s+(?:evidence|checks?|tests?|benche?s?|results?|verification(?:\\s+results?)?)";
	const only = new RegExp(`\\b${existing}\\s+only\\b|\\bonly\\s+(?:use\\s+)?${existing}\\b`, "i");
	const forbid = /\b(?:do\s+not|don'?t|no\s+need\s+to)\s+(?:add|write|create)\s+(?:a\s+|any\s+)?(?:new\s+)?(?:reproducer|reproduction\s+(?:test|bench)|repro(?:\s+test)?)\b|\b(?:do\s+not|don'?t)\s+reproduce\b/i;
	const onlyJa = /既存の(?:検証結果|テスト|テストベンチ|検証)(?:だけ|のみ)|再現テスト(?:は|を)?(?:追加|作成|書か)(?:しない|せず|しないで|ないで)|再現(?:は|を)?しない(?:で)?/;
	const fallback = /\b(?:otherwise|if\s+(?:possible|needed|necessary|not)|or\s+else|fall\s+back)\b|できれば|可能なら|必要なら|足りなければ|なければ/i;
	return (own.match(/[^.!?。！？\n]+[.!?。！？]?/g) ?? []).some((sentence) => !/[?？]\s*$/.test(sentence) && !fallback.test(sentence) && (only.test(sentence) || forbid.test(sentence) || onlyJa.test(sentence)));
}

/** REL3-A6 V1: the report itself is about unknown (x/z) values, so an unknown read can be the reported symptom. */
export function reportsUnknowns(request: string): boolean {
	return /\b(?:unknown|undefined|uninitiali[sz]ed|high[- ]impedance|x[- ]?(?:values?|states?|propagation)|z[- ]?(?:values?|states?))\b|(?:^|\s)'[xz]\b|\b(?:is|goes|becomes|stays|reads|shows)\s+(?:x|z|xx+|zz+)\b/i.test(request)
		|| /不定|未初期化|ハイインピーダンス|(?:^|[^A-Za-z0-9_])(?:[XxＸＺZz]\s*(?:値|状態|伝搬)|[XxＸ]\s*(?:に|が出|のまま))/.test(request);
}

function nameAppears(text: string, name: string): boolean {
	const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, (c) => "\\" + c);
	return new RegExp(`(?:^|[^A-Za-z0-9_])${escaped}(?:$|[^A-Za-z0-9_])`, "i").test(text);
}

export async function prepareAutoFactory(folder: string, request: string, options: AutoFactoryOptions = {}): Promise<AutoFactoryResult> {
	const root = path.resolve(folder);
	const intent = operationOf(request);
	if (intent === "read-only") return { ok: false, reason: "read-only", text: "This is a question or status request, not a task to run, so nothing was started. Answer it by reading the project." };
	// REL3-H1 stage exclusions: resolved once here, recorded in the approved config, enforced by the driver.
	const stageScope = stageScopeOf(request);
	const ruledOut = stageScope.excluded.map((s) => STAGE_NAMES[s]).join(", ");
	if (stageScope.conflict) return { ok: false, reason: "contradictory-stop", text: `${stageScope.conflict} No exclusion is relaxed, so nothing was started. Ask the user which stage to run, or whether to lift the exclusion.` };
	if (intent === "unclear") return { ok: false, reason: "unclear", text: stageScope.excluded.length && !stageScope.stage
		? `The request only rules out ${ruledOut}; it does not ask for anything to run, so nothing was started. Ask the user one question: what should run?`
		: "The request does not say what to change or check, so nothing was started. Ask the user one question: what should change, or what should be verified?" };
	const present: string[] = [];
	for (const rel of AUTO_GENERATED_PATHS) if (await stat(path.join(root, rel)).then(() => true, () => false)) present.push(rel);
	if (present.length) {
		return { ok: false, reason: "configured", text: `This project already has Bench configuration (${present.join(", ")}). Automatic preparation never overwrites it. Run the project's saved workflow by its id instead.` };
	}
	const found: ProjectFacts = await collectProjectFacts(root);
	const xprs = found.xprCandidates ?? (found.xpr ? [found.xpr] : []);
	if (found.kind !== "xpr" || !found.xpr) {
		return { ok: false, reason: "no-project", text: "No Vivado project (.xpr) was found in the open folder. Open the folder that contains the project." };
	}
	const choice = options.xpr?.trim().replace(/\\/g, "/").replace(/^\.\//, "");
	let selected = choice && xprs.includes(choice) ? choice : undefined;
	// A request that names exactly one project (its path or file name) selects it without a question.
	if (!choice && xprs.length > 1) {
		const named = xprs.filter((x) => request.includes(x) || nameAppears(request, path.posix.basename(x, ".xpr")));
		if (named.length === 1) selected = named[0];
	}
	if ((xprs.length > 1 || choice) && !selected) {
		const prefix = choice ? `${choice} is not one of the Vivado projects here. ` : "";
		return { ok: false, reason: "ambiguous-project", candidates: xprs, text: `${prefix}The open folder contains ${xprs.length} Vivado project${xprs.length === 1 ? "" : "s"}:\n${xprs.map((x) => `- ${x}`).join("\n")}\nAsk the user which one to use, then call run_workflow again with project set to the chosen path and the same task.` };
	}
	const facts: ProjectFacts = selected && selected !== found.xpr ? await collectProjectFacts(root, { xpr: selected }) : found;
	if (!facts.xpr) return { ok: false, reason: "no-project", text: `Could not read ${selected}.` };
	const xprDir = path.posix.dirname(facts.xpr);
	const toRoot = (file: string) => path.posix.normalize(path.posix.join(xprDir, file));
	// REL3-G4: the active design set (current synthesis run), never an assumed default name.
	const designSets = facts.filesets.filter((s) => s.type === "DesignSrcs");
	const activeSet = designSets.length === 1 ? designSets[0] : designSets.find((s) => s.name === facts.designSet && facts.unknowns.every((u) => !/active one is not recorded/.test(u)));
	if (!activeSet) {
		return { ok: false, reason: "unsupported", text: `${facts.xpr} lists ${designSets.length} design source sets and no current synthesis run says which is active. Open the project in Vivado and set the active run, then try again.` };
	}
	const design = [activeSet];
	// REL3-B1: with several simulation sets, the one the project records as active, else the one the request names.
	// Never the first in file order: a passing unrelated bench must not verify the task.
	const simSets = facts.filesets.filter((s) => s.type === "SimulationSrcs" && s.files.some((f) => SIM_HDL.test(f.path)));
	const namedSim = simSets.filter((s) => nameAppears(request, s.name) || (s.top && nameAppears(request, s.top)));
	const simulation = simSets.length > 1
		? simSets.find((s) => s.name === facts.simSet) ?? (namedSim.length === 1 ? namedSim[0] : undefined)
		: simSets[0] ?? facts.filesets.find((s) => s.type === "SimulationSrcs");
	if (simSets.length > 1 && !simulation) {
		return { ok: false, reason: "ambiguous-simulation", candidates: simSets.map((s) => s.name).sort(), text: `${facts.xpr} has ${simSets.length} simulation sets and does not record which is active:\n${simSets.map((s) => `- ${s.name}${s.top ? ` (top ${s.top})` : ""}`).join("\n")}\nAsk the user which bench should judge this task, then call run_workflow again with the same task naming that simulation set.` };
	}
	const usedInSim = (f: FactFile) => !f.usedIn.length || f.usedIn.includes("simulation");
	const simInputs = [...design[0]!.files.filter(usedInSim), ...(simulation?.files ?? [])];
	const outside = simInputs.map((f) => toRoot(f.path)).filter((file) => file.startsWith("../") || path.posix.isAbsolute(file));
	if (outside.length) {
		return { ok: false, reason: "unsupported", text: `These project inputs are outside the open folder and cannot be staged in an isolated copy: ${outside.join(", ")}. Open the folder that contains them.` };
	}
	const missing = simInputs.filter((f) => !f.exists).map((f) => toRoot(f.path));
	if (missing.length) return { ok: false, reason: "unsupported", text: `Files listed by ${facts.xpr} are missing: ${missing.join(", ")}.` };
	const unsupported = simInputs.map((f) => f.path).filter((file) => !SIM_HDL.test(file) && !HEADER.test(file) && !/\.(?:xdc|tcl|wcfg)$/i.test(file));
	// REL3-H lint: a lint-only request runs no simulation, so Icarus's input limits do not apply to it.
	if (unsupported.length && !(intent === "verify" && lintOf(request) && !stageScope.simulation)) {
		return { ok: false, reason: "unsupported", text: `Local simulation with Icarus Verilog cannot use these simulation inputs: ${unsupported.map(toRoot).join(", ")}. VHDL, IP and block designs need the Vivado simulator, which automatic preparation does not run yet.` };
	}
	const designFiles = design[0]!.files.filter((f) => usedInSim(f) && SIM_HDL.test(f.path)).map((f) => toRoot(f.path));
	const benchFiles = (simulation?.files ?? []).filter((f) => SIM_HDL.test(f.path)).map((f) => toRoot(f.path));
	const include = [...new Set(simInputs.filter((f) => HEADER.test(f.path)).map((f) => path.posix.dirname(toRoot(f.path))))];

	const designSet = new Set(designFiles);
	const modules = facts.modules.map((m) => ({ ...m, file: toRoot(m.file) })).filter((m) => designSet.has(m.file));
	const names = [...new Set(modules.map((m) => m.name))].sort();
	let operation: AutoFactoryPlan["operation"] = intent;
	// REL3-A5: a request that names a new HDL file adds a module there. The file name is the module name.
	const added: AutoFactoryPlan["added"] = [];
	if (operation === "modify") {
		for (const raw of new Set(request.match(/(?:\.{1,2}\/|\/)?[\w.-]+(?:\/[\w.-]+)*\.s?v(?![\w])/g) ?? [])) {
			const file = path.posix.normalize(raw.replace(/\\/g, "/"));
			if (designSet.has(file) || await stat(path.join(root, file)).then(() => true, () => false)) continue;
			if (file.startsWith("../") || path.posix.isAbsolute(file)) {
				return { ok: false, reason: "unsupported", text: `${raw} is outside the open folder. New files must be created inside the project.` };
			}
			const module = path.posix.basename(file).replace(/\.s?v$/, "");
			if (!/^[A-Za-z_]\w*$/.test(module)) return { ok: false, reason: "unsupported", text: `${file} is not a valid module file name.` };
			const existing = modules.find((m) => m.name === module);
			if (existing) return { ok: false, reason: "unsupported", text: `Module ${module} already exists in ${existing.file}. Choose a new module name.` };
			added.push({ module, file });
		}
		if (added.length) operation = "add";
	}
	let matched = matchModules(request, names);
	// REL3-B1: an instance the request names selects its module, also when its parent is named too.
	const allInstances = modules.flatMap((m) => m.instances.map((i) => ({ ...i, parent: m.name, file: m.file })));
	const namedInstances = allInstances.filter((i) => nameAppears(request, i.name));
	const namedModules = [...new Set(namedInstances.map((i) => i.module))];
	if (namedModules.length === 1 && matched.every((m) => m === namedModules[0] || namedInstances.some((i) => i.parent === m))) matched = [namedModules[0]!];
	// Verifying the whole design needs no module name: use the project's top.
	if (operation === "verify" && !matched.length && facts.top && names.includes(facts.top.name)) matched = [facts.top.name];
	// The project's own bench is the judge of every change, so a request to change it is refused, not redirected.
	const benchNamed = [...benchFiles.filter((file) => nameAppears(request, file) || nameAppears(request, path.posix.basename(file))),
		...facts.modules.filter((m) => benchFiles.includes(toRoot(m.file)) && nameAppears(request, m.name)).map((m) => toRoot(m.file))];
	if (operation !== "verify" && !matched.length && benchNamed.length) {
		return { ok: false, reason: "protected-bench", text: `${[...new Set(benchNamed)].join(", ")} is the project's own testbench. The factory uses it to judge every change and never edits it. Ask for a design change instead, or edit the bench yourself.` };
	}
	if (!matched.length) {
		return { ok: false, reason: "no-target", candidates: names, text: `The request does not name a module in ${facts.xpr}. Name the module to change:\n${names.map((n) => `- ${n}`).join("\n")}` };
	}
	if (matched.length > 1) {
		return { ok: false, reason: "ambiguous-target", candidates: matched, text: `The request matches several modules. Name the one to change:\n${matched.map((n) => `- ${n}`).join("\n")}` };
	}
	const definitions = modules.filter((m) => m.name === matched[0]);
	if (definitions.length !== 1) {
		return { ok: false, reason: "ambiguous-target", candidates: definitions.map((m) => m.file), text: `Module ${matched[0]} is defined in more than one source file: ${definitions.map((m) => m.file).join(", ")}.` };
	}
	let target = definitions[0]!;
	// REL3-A6 A (s2-3, s2-4-ja): a request about a wrapper may describe a child definition (the FIFO in stream_top). The
	// harness never widens wrapper-only scope by itself: the user chooses the wrapper or the child path, and the plan card
	// then shows the scope for approval. A parameter the wrapper sets on that child stays a wrapper change.
	let selection: TargetSelection | undefined;
	if (operation !== "verify" && !added.length) {
		const mods = modules.map((m) => ({ name: m.name, file: m.file, instances: m.instances }));
		const choice = options.target?.trim();
		if (choice) {
			const resolved = resolveTargetChoice(choice, target.name, mods);
			if (!resolved.ok) return { ok: false, reason: "ambiguous-target", choice: "target", text: `${resolved.reason} Nothing was started. Ask the user again which definition to change.` };
			selection = resolved.selection;
			if (selection.scope === "child") target = modules.find((m) => m.name === selection!.module)!;
		} else {
			const paramWords = /深さ|幅|サイズ|ビット幅/.test(request) && /\d/.test(request);
			const kids = childCandidates(request, target.name, mods).filter((c) => !parameterOnlyRequest(request, c) && !(paramWords && Object.keys(c.params).length));
			if (kids.length) {
				const lines = kids.map((c) => `- ${c.path}: ${hierarchyText(c, target.name)}${Object.keys(c.params).length ? `, parameters ${Object.entries(c.params).map(([k, v]) => `${k}=${v}`).join(", ")}` : ""}${c.sharedWith.length ? `. The same definition is also used by ${c.sharedWith.join(", ")}, which a change to it affects too` : ""}`);
				return { ok: false, reason: "ambiguous-target", choice: "target", candidates: [target.name, ...kids.map((c) => c.path)], text: `The request names ${target.name}, and describes a module instantiated inside it:\n${lines.join("\n")}\nNothing was started. Ask the user which to change: ${target.name} only (its own file ${target.file}), or the child definition. Then call run_workflow again with the same task and target set to the chosen one (${[target.name, ...kids.map((c) => c.path)].join(" or ")}). The earlier investigation is advisory; a named child is not necessarily the cause.` };
			}
		}
	}
	const allOfTarget = allInstances.filter((i) => i.module === target.name).map((i) => ({ parent: i.parent, name: i.name, file: i.file, ...(i.params ? { params: i.params } : {}) }));
	const verify = operation === "verify";
	// REL3-H lint: a lint-only check needs no bench, simulator or worker. The harness lints the target and the modules beneath it.
	if (verify && lintOf(request)) {
		const simulate = stageScope.simulation === true;
		if (stageScope.stage) return { ok: false, reason: "unsupported", text: "Combined lint and Vivado build requests are not supported by this route yet. Nothing was started. Request lint first, then the intended Vivado stage." };
		if (stopOf(request) && !(simulate && stopOf(request) === "simulation")) return { ok: false, reason: "contradictory-stop", text: "A lint-only request runs one lint step, so it has no edit or simulation to stop after. Nothing was started. Ask the user whether they want lint only, or a change with checks." };
		if (simulate && (!simulation?.top || !benchFiles.length)) return { ok: false, reason: "unsupported", text: `${facts.xpr} has no self-checking simulation bench, so lint and simulation cannot both be checked. Nothing was started.` };
		const lintFiles: string[] = [];
		const seen = new Set<string>();
		const visit = (name: string) => {
			if (seen.has(name)) return;
			seen.add(name);
			const definition = modules.find((m) => m.name === name);
			if (!definition) return;
			if (!lintFiles.includes(definition.file)) lintFiles.push(definition.file);
			for (const child of definition.instances) visit(child.module);
		};
		visit(target.name);
		// Auto prefers the native Vivado RTL linter on the project's own design source set; a named engine is honored.
		const engine = lintBackendOf(request) ?? "vivado";
		if (engine === "vivado" && (facts.ips.length || facts.blockDesigns.length)) {
			return { ok: false, reason: "unsupported", text: `${facts.xpr} uses IP or block designs, whose output products an isolated copy does not reproduce, so Vivado lint of it is not supported yet. Nothing was started. Ask the user whether to lint ${target.name} with Verilator or the built-in text checks instead: they read the RTL files only, not the project.` };
		}
		const lintChecks = [{ id: "lint", description: engine === "vivado"
			? `Native Vivado RTL lint (synth_design -lint) of ${target.name} and the modules beneath it, from the active design source set ${design[0]!.name} of ${facts.xpr}, on an isolated copy.`
			: engine === "verilator"
				? `Lint of ${lintFiles.join(", ")} (${target.name} and the modules beneath it) on an isolated copy, with the configured Verilator lint and the built-in text checks.`
				: `Built-in text checks of ${lintFiles.join(", ")} (${target.name} and the modules beneath it). No lint engine runs: limited coverage.` }];
		if (simulate) lintChecks.push({ id: "regression", description: `After lint passes, run the selected project bench ${simulation!.top} with Icarus Verilog.` });
		const lintPlan: AutoFactoryPlan = { sourceRoot: root, xpr: facts.xpr, ...(facts.part ? { part: facts.part } : {}), factsHash: facts.hash, request, operation, software: [], added: [], target: { module: target.name, file: target.file, instances: allOfTarget }, editable: [], checks: lintChecks, limitations: [
			simulate ? "Lint runs first, then the selected existing simulation. No editing worker, synthesis, implementation, bitstream or apply runs." : "Lint only: nothing is compiled, simulated, synthesized or edited, and nothing is offered for apply. Lint does not show that the design works.",
			engine === "vivado" ? "If Vivado is not installed, lint is reported as unavailable and the task does not pass. No other linter runs in its place."
				: engine === "verilator" ? "If the configured Verilator is not installed, lint is reported as unavailable and the task does not pass." : "Built-in checks launch no process.",
			...(facts.ips.length || facts.blockDesigns.length ? ["IP and block designs are not linted."] : []),
		] };
		const lintWorkflow: Workflow = {
			id: AUTO_WORKFLOW_ID,
			name: `Lint • ${target.name}`,
			description: `Prepared automatically from ${facts.xpr}.`,
			factory: { version: 1, goal: AUTO_GOAL_PATH, mode: "checkpointed", promote: false },
			task: request,
			vars: { rtl: target.file, xpr: facts.xpr, lintFiles: lintFiles.join(" "), lintChecks: engine, lintXpr: facts.xpr, lintTop: target.name },
			protect: [...benchFiles, "project.json", "checks", AUTO_GOAL_PATH],
			steps: [{ id: "lint", name: "Lint the design", type: "command", command: ["rtl-lint-check"] }, ...(simulate ? [{ id: "regression", name: "Run the project's bench", type: "command" as const, projectCommand: "regression" }] : [])],
		};
		const ids = lintChecks.map((check) => check.id);
		const lintGoal = { goalChecks: ids, requirements: [{ id: "request", text: request, checks: ids }] };
		return { ok: true, plan: lintPlan, workflow: lintWorkflow, files: {
			"project.json": JSON.stringify({ commands: simulate ? { regression: `node ${AUTO_DRIVER_PATH} regression` } : {} }, null, "\t") + "\n",
			[AUTO_GOAL_PATH]: JSON.stringify(lintGoal, null, "\t") + "\n",
			...(simulate ? { [AUTO_CONFIG_PATH]: JSON.stringify({ simulator: "icarus", design: designFiles, include, original: {}, checks: { regression: { top: simulation!.top, files: benchFiles, seconds: 300, adaptive: REGRESSION_ADAPTIVE } } }, null, "\t") + "\n", [AUTO_DRIVER_PATH]: AUTO_DRIVER_SOURCE } : {}),
		}, inputs: [...new Set([facts.xpr, ...lintFiles, ...(simulate ? simInputs.map((f) => toRoot(f.path)) : []), ...(engine === "vivado" ? design[0]!.files.map((f) => toRoot(f.path)) : [])])] };
	}
	const label = (i: { parent: string; name: string }) => `${i.parent}.${i.name}`;
	// REL3-B1: an instance change edits only that instance's override; a shared definition change needs the user to say so.
	// A nested path names parent instances, while the source index uses the parent module definition.
	const chosen = selection?.scope === "child" ? selection : undefined;
	const scoped = chosen ? allOfTarget.filter((i) => i.parent === chosen.parentModule && i.name === chosen.name) : allOfTarget.filter((i) => namedInstances.some((n) => n.parent === i.parent && n.name === i.name));
	const every = /\b(?:every|all|each)\s+(?:(?:of\s+the\s+)?[\w.]+\s+)?instances?\b/i.test(request) || /すべての|全ての|全インスタンス|全部の/.test(request);
	if (!verify && !added.length && !scoped.length && !every && allOfTarget.length > 1) {
		return { ok: false, reason: "ambiguous-instance", candidates: allOfTarget.map(label), text: `${target.name} has ${allOfTarget.length} instances:\n${allOfTarget.map((i) => `- ${instanceText(i)}`).join("\n")}\nAsk the user which instance to change, or whether the change applies to every instance.` };
	}
	const instances = scoped.length && !verify ? scoped : allOfTarget;
	// REL3-A6 A: a chosen child changes its own definition only; the wrapper keeps its file and stays the build top.
	const editable = verify ? [] : chosen ? [target.file] : scoped.length && !added.length ? [...new Set(scoped.map((i) => i.file))] : [...new Set([...added.map((a) => a.file), target.file, ...instances.map((i) => i.file)])];
	designFiles.push(...added.map((a) => a.file));

	// REL3-H4: a Vivado stage runs the project's own runs on the candidate copy. IP and block designs need output
	// products this copy does not reproduce, so the stage is refused rather than replaced by an RTL-only build.
	const stage = stageScope.stage;
	// Every route except a stage-only build or lint checks with simulation, so an excluded simulation blocks it before any edit.
	if (stageScope.excluded.includes("simulation") && !(verify && stage)) {
		return { ok: false, reason: "contradictory-stop", text: verify
			? `Checking ${target.name} without editing runs the project's simulation bench, and the request rules out simulation. Nothing was started. Ask the user whether to allow the simulation, or to run only lint or a Vivado stage.`
			: `This route checks every change by simulation: an independent acceptance bench${simulation?.top ? ` and the project's bench ${simulation.top}` : ""}. The request rules out simulation, so nothing was started and nothing was edited. Ask the user whether to allow simulation for this change.` };
	}
	const excludedStages = stageScope.excluded.filter((s): s is VivadoStage => s !== "simulation");
	// A build needs every design source and the active constraints, not only what simulation reads.
	const buildInputs = stage ? [...design[0]!.files, ...facts.filesets.filter((s) => s.type === "Constrs").flatMap((s) => s.files)] : [];
	const buildOutside = buildInputs.map((f) => toRoot(f.path)).filter((file) => file.startsWith("../") || path.posix.isAbsolute(file));
	if (buildOutside.length) return { ok: false, reason: "unsupported", text: `These project inputs are outside the open folder and cannot be staged in an isolated copy: ${buildOutside.join(", ")}. Open the folder that contains them.` };
	const buildMissing = buildInputs.filter((f) => !f.exists).map((f) => toRoot(f.path));
	if (buildMissing.length) return { ok: false, reason: "unsupported", text: `Files listed by ${facts.xpr} are missing: ${buildMissing.join(", ")}.` };
	if (stage && (facts.ips.length || facts.blockDesigns.length)) {
		return { ok: false, reason: "unsupported", text: `${facts.xpr} uses IP or block designs. Running Vivado ${stage === "synth" ? "synthesis" : stage === "impl" ? "implementation" : "the bitstream build"} on an isolated copy is not supported for them yet, and an RTL-only build would not be the same design. Nothing was started. Run it in Vivado, or ask for the change without the Vivado stage.` };
	}
	const limitations: string[] = [];
	const others = allOfTarget.filter((i) => !instances.includes(i));
	if (chosen) limitations.push(`The user chose the child definition ${target.name} (${selection!.path}); only ${target.file} may change. ${selection!.buildTop} stays the build top${selection!.siblings.length ? `. The same definition is also used by ${selection!.siblings.map((s) => s.path).join(", ")}, which this change affects` : ""}.`);
	else if (!verify && scoped.length && !added.length) limitations.push(`Only the override of ${scoped.map(label).join(", ")} may change. ${[target.name, ...others.map(label)].join(" and ")} keep their values.`);
	else if (!verify && allOfTarget.length > 1) limitations.push(`Changing ${target.name} affects every instance: ${allOfTarget.map(label).join(", ")}.`);
	const checks: AutoFactoryPlan["checks"] = [];
	let contract: QueueContract | undefined;
	// REL3-A6 S1: "use existing evidence only" rules out a written reproducer; the baseline must supply it.
	const existingOnly = operation === "debug" && existingEvidenceOnly(request);
	const checkConfig: Record<string, { top?: string; tops?: string[]; baseline?: boolean; inputs?: string[]; ports?: string[]; reset?: { name: string; activeLow: boolean }; reported?: string[]; unknowns?: boolean; only?: boolean; contract?: QueueContract; files: string[]; seconds: number; adaptive?: typeof REGRESSION_ADAPTIVE; control?: boolean; reproduce?: boolean; target?: string; modules?: string[]; build?: { script: string; xpr: string; stage: VivadoStage; excluded: VivadoStage[]; seconds: number }; integration?: { mode: "add" | "check"; script: string; xpr: string; add: string[]; top: string; modules: string[]; seconds: number } }> = {};
	// REL3-A6 V2: every self-checking bench in the active simulation set runs, its recorded top first. A bench module is
	// one defined in the set's files that nothing instantiates; Vivado records only one of them as the top.
	const instantiated = new Set(facts.modules.flatMap((m) => m.instances.map((i) => i.module)));
	const benchTops = simulation?.top ? [simulation.top, ...[...new Set(facts.modules.filter((m) => benchFiles.includes(toRoot(m.file)) && !instantiated.has(m.name) && m.name !== simulation.top).map((m) => m.name))].sort()] : [];
	if (simulation?.top && benchFiles.length) {
		const benches = benchTops.length > 1 ? `benches ${benchTops.join(", ")}` : `bench ${simulation.top}`;
		checks.push({ id: "regression", description: verify ? `The project's own ${benches} on an isolated copy.` : `The project's own ${benches} on the unmodified copy and after each change.` });
		checkConfig.regression = { top: simulation.top, ...(benchTops.length > 1 ? { tops: benchTops } : {}), files: benchFiles, seconds: 300, adaptive: REGRESSION_ADAPTIVE };
	} else if (verify && !stage) {
		return { ok: false, reason: "unsupported", text: `${facts.xpr} has no self-checking simulation bench, so there is no check to run without editing. Add a simulation bench to the project, or ask for a change task that writes an independent bench.` };
	} else {
		limitations.push("The project has no self-checking simulation bench, so preserved behavior is not checked.");
	}
	// A stage-only check builds the current design; it runs no simulation.
	if (verify && stage) { checks.length = 0; delete checkConfig.regression; }
	if (stage) {
		const stageNames = { synth: "synthesis", impl: "synthesis and implementation", bitstream: "synthesis, implementation and the bitstream" } as const;
		checks.push({ id: "build", description: `Vivado ${stageNames[stage]} with the project's own active runs on the candidate copy of ${facts.xpr}.` });
		checkConfig.build = { files: [], seconds: 7200, build: { script: AUTO_BUILD_TCL, xpr: facts.xpr, stage, excluded: excludedStages, seconds: 7200 } };
		if (stage !== "synth") checks.push({ id: "timing", description: "Setup and hold slack from the routed design's timing summary of this build." });
	}
	if (!verify) {
		checks.push({ id: "acceptance", description: `An independent bench at ${AUTO_ACCEPTANCE_PATH}, written by a separate test worker for the requested change.` });
		checkConfig.acceptance = { files: [AUTO_ACCEPTANCE_PATH], seconds: 300, control: true };
	}
	if (operation === "debug") {
		// REL3-C1: the reported failure must be shown on the unmodified design before any repair. Not a goal check.
		// REL3-A6 V1: what the reproducer's first failure must show, from the target's declaration and the report itself.
		const declared = shapes(await readFile(path.join(root, target.file), "utf8")).get(target.name);
		const ports = [...(declared?.ports ?? new Map<string, string>())].map(([name, decl]) => ({ name, direction: decl.split(" ")[0]! }));
		const inputs = ports.filter((p) => p.direction === "input" && !/clk|clock/i.test(p.name)).map((p) => p.name);
		const reported = ports.map((p) => p.name).filter((name) => nameAppears(request, name));
		const reset = resetPortOf(ports.filter((p) => p.direction === "input").map((p) => p.name));
		// REL3-A6 B: when the target is a synchronous bounded queue and the request or its parameters give the intended
		// capacity, the harness monitor's observations, judged by an independent reference, decide whether a bench shows the
		// reported problem. Ask about ambiguous capacity before any work. Other tasks keep their normal checks.
		const instance = instances.length === 1 ? instances[0] : undefined;
		const resolved = instance ? resolveQueueContract({ request, module: target.name, ports, params: instance.params ?? {}, ...(selection?.scope === "child" ? { instancePath: selection.path! } : {}), sources: { [target.file]: await readFile(path.join(root, target.file), "utf8") } }) : undefined;
		if (resolved && !resolved.ok && resolved.capacityQuestion && resolved.question) return { ok: false, reason: "unclear", text: resolved.question };
		contract = resolved?.ok ? resolved.contract : undefined;
		checkConfig.reproduce = { files: [AUTO_ACCEPTANCE_PATH], seconds: 300, reproduce: true, target: target.name, inputs, ports: ports.map((p) => p.name), ...(reset ? { reset } : {}), reported, unknowns: reportsUnknowns(request), ...(contract ? { contract } : {}) };
		if (contract) {
			checkConfig.acceptance = { ...checkConfig.acceptance!, contract };
			limitations.push(`Contract: ${target.name} must hold ${contract.capacity} words (${contract.capacitySource === "request" ? "from the request" : "from its parameters"}). A bench shows the reported problem only if the harness monitor's samples of ${target.name}, judged by an independent reference queue, disagree with that capacity before the bench's own failure. A bench that drains the queue or contradicts the contract goes back to the bench writer; no RTL is changed.`);
		}
		// A project bench that already fails on the unmodified design is recorded at the baseline, not a stop.
		// REL3-A6 S1: the baseline also judges it by the reproducer's rules; one that shows the reported problem replaces
		// the written reproducer and becomes the acceptance check.
		if (existingOnly && !checkConfig.regression) return { ok: false, reason: "unsupported", text: `The request allows existing evidence only, but ${facts.xpr} has no self-checking simulation bench to supply it. Nothing was started. Ask the user whether a separate worker may write a reproducer.` };
		if (checkConfig.regression) checkConfig.baseline = { ...checkConfig.regression, baseline: true, target: target.name, inputs, ports: ports.map((p) => p.name), ...(reset ? { reset } : {}), reported, unknowns: reportsUnknowns(request), ...(existingOnly ? { only: true } : {}), ...(contract ? { contract } : {}) };
		if (checkConfig.regression) limitations.push("A project bench that already fails on the unmodified design is recorded at the baseline and must pass after the repair.");
		if (checkConfig.regression) limitations.push(existingOnly
			? "The request allows existing evidence only: no reproducer is written. A project bench must show the reported problem on the unmodified design at the baseline, by the same rules as a reproducer, or the task stops before any edit. That bench then decides acceptance."
			: "If a project bench shows the reported problem on the unmodified design at the baseline, by the same rules as a reproducer, no reproducer is written and that bench decides acceptance. Otherwise a separate worker writes the reproducer.");
		if (!existingOnly) limitations.push("Before any repair, the reproducer must fail on the unmodified design with a reported mismatch that names the reported signal and gives expected and observed values. If it passes, does not compile, cannot run, never drives the design or only reads unknown values, no RTL is edited.");
	}
	if (added.length) {
		if (!facts.top) return { ok: false, reason: "unsupported", text: `${facts.xpr} names no design top, so the added module cannot be checked for reachability.` };
		checks.push({ id: "elaboration", description: `${added.map((a) => a.module).join(", ")} must be instantiated under ${facts.top.name}.` });
		checkConfig.elaboration = { top: facts.top.name, files: [], seconds: 120, modules: added.map((a) => a.module) };
		// REL3-G4: Icarus reachability is not Vivado integration. Vivado adds the file on the candidate's own project and checks it there.
		checks.push({ id: "integration", description: `Vivado adds ${added.map((a) => a.file).join(", ")} to the active design source set ${design[0]!.name} of ${facts.xpr} on the candidate copy, reopens it and checks membership, compile order and ${added.map((a) => a.module).join(", ")} under ${facts.top.name}. The .xpr change is part of the reviewed diff.` });
		const spec = { script: AUTO_INTEGRATE_TCL, xpr: facts.xpr, add: added.map((a) => a.file), top: facts.top.name, modules: added.map((a) => a.module), seconds: 900 };
		// "integrate" is a harness step that changes the .xpr; "integration" is the read-only check on the resulting revision.
		checkConfig.integrate = { files: [], seconds: 900, integration: { mode: "add", ...spec } };
		checkConfig.integration = { files: [], seconds: 900, integration: { mode: "check", ...spec } };
		limitations.push("Adding a module needs Vivado. Without it the task stops after simulation, keeps the candidate for review and offers no apply.");
	}
	// REL3-E4: a mixed request is never presented as complete by an HDL-only route.
	const softwarePaths = [...new Set(request.match(/[\w./-]+\.(?:py|c|cc|cpp|h|hpp|rs|js|ts)(?![\w])/g) ?? [])];
	const softwareWords = [...new Set([...(request.match(/\b(?:python|driver|firmware|software|vitis)\b/gi) ?? []), ...(request.match(/ソフトウェア|ドライバ|ファームウェア/g) ?? [])])];
	const software = softwarePaths.length ? softwarePaths : softwareWords;
	if (software.length) limitations.push(`The request also mentions software (${software.join(", ")}). This route edits HDL only, so the software half is not changed or tested, and the task is not complete without it.`);
	limitations.push(stage
		? `${verify ? "No simulation runs." : "Simulation uses Icarus Verilog."} Vivado runs the project's own ${stage === "synth" ? "synthesis run" : "synthesis and implementation runs"} on the candidate copy; without Vivado the build check reports unavailable and the task is not verified.${stage === "synth" ? " Implementation and timing are not run." : ""}`
		: "Simulation uses Icarus Verilog. Synthesis, implementation and timing are not run by this task.");
	if (facts.ips.length || facts.blockDesigns.length) limitations.push("IP and block designs are not simulated locally.");
	if (stageScope.excluded.length) limitations.push(`Ruled out by the request: ${ruledOut}. ${excludedStages.length ? "The build check refuses those stages and fails if Vivado writes a bitstream it was not approved to write." : "No step runs it."}`);

	const stop = stopOf(request);
	if (stop === "edit" && verify) return { ok: false, reason: "contradictory-stop", text: "A verification-only request edits nothing, so it cannot stop after an edit. Nothing was started. Ask the user whether to change the design or only run the checks." };
	// REL3-J: findings go to the repair worker only. A verification task has none, so they are not used there.
	const usedFindings = options.findings && "text" in options.findings && !verify ? options.findings : undefined;
	const contextLine = !options.findings ? undefined
		: usedFindings ? `findings from "${usedFindings.title}" go to the repair worker only, as unconfirmed context. They do not change what may be edited, the checks or approvals.`
		: `earlier findings not used: ${"rejected" in options.findings ? options.findings.rejected : "a verification task edits nothing"}.`;
	const plan: AutoFactoryPlan = { sourceRoot: root, xpr: facts.xpr, ...(facts.part ? { part: facts.part } : {}), factsHash: facts.hash, request, operation, software, added, target: { module: target.name, file: target.file, instances }, editable, checks, limitations, ...(contextLine ? { context: contextLine } : {}),
		...(chosen ? { scope: { path: selection!.path!, buildTop: selection!.buildTop, hierarchy: [selection!.buildTop, ...selection!.path!.split(".").slice(1), target.name].join(" → "), siblings: selection!.siblings.map((s) => s.path) } } : {}),
		...(contract ? { contract: `${contract.module} holds ${contract.capacity} words (${contract.capacitySource}); requirement ${contract.requirement.id}` } : {}) };
	const goal = {
		goalChecks: checks.map((c) => c.id),
		requirements: verify ? [{ id: "request", text: request, checks: checks.map((c) => c.id) }] : [
			...(stage ? [{ id: "build", text: `Build the changed design through Vivado ${stage}.`, checks: checks.filter((c) => c.id === "build" || c.id === "timing").map((c) => c.id) }] : []),
			{ id: "request", text: request, checks: ["acceptance"] },
			...(checkConfig.regression ? [{ id: "preserve", text: `Preserve the behavior checked by the project's simulation bench ${simulation!.top}.`, checks: ["regression"] }] : []),
			...(checkConfig.elaboration ? [{ id: "integrate", text: `Instantiate ${added.map((a) => a.module).join(", ")} under the design top ${facts.top!.name} and add it to the Vivado project.`, checks: ["elaboration", "integration"] }] : []),
		],
	};
	// New files have no original: the control drops them.
	const original = Object.fromEntries(editable.map((file) => [file, added.some((a) => a.file === file) ? "" : `${AUTO_ORIGINAL_DIR}/${file}`]));
	// "timing" is a harness check on the build's reports, not a driver command.
	const commands: Record<string, string | { run: string; exitCodeOnly: true }> = Object.fromEntries([...checks.map((c) => c.id).filter((id) => id !== "timing"), ...(checkConfig.integrate ? ["integrate"] : [])].map((id) => [id, `node ${AUTO_DRIVER_PATH} ${id}`]));
	// The reproducer's own failure lines are the expected evidence; the driver's exit code carries the verdict.
	if (checkConfig.reproduce) commands.reproduce = { run: `node ${AUTO_DRIVER_PATH} reproduce`, exitCodeOnly: true };
	// A debug baseline prints the failures of project benches it records; its exit code carries the verdict.
	if (checkConfig.baseline) commands.baseline = { run: `node ${AUTO_DRIVER_PATH} baseline`, exitCodeOnly: true };
	const files: Record<string, string> = {
		"project.json": JSON.stringify({ commands }, null, "\t") + "\n",
		[AUTO_GOAL_PATH]: JSON.stringify(goal, null, "\t") + "\n",
		[AUTO_CONFIG_PATH]: JSON.stringify({ simulator: "icarus", design: designFiles, ...(added.length ? { added: added.map((a) => a.file) } : {}), include, original, checks: checkConfig }, null, "\t") + "\n",
		[AUTO_DRIVER_PATH]: AUTO_DRIVER_SOURCE,
		...(checkConfig.build ? { [AUTO_BUILD_TCL]: buildTcl(facts.xpr) } : {}),
		...(checkConfig.integration ? { [AUTO_INTEGRATE_TCL]: integrationTcl(facts.xpr, added.map((a) => a.file), facts.top!.name, added.map((a) => a.module)) } : {}),
		// Sealed copies of the editable files: the known-bad control for the acceptance bench.
		...Object.fromEntries(await Promise.all(editable.filter((file) => original[file]).map(async (file) => [original[file]!, await readFile(path.join(root, file), "utf8")]))),
	};

	const scope = [
		`Vivado project: ${facts.xpr}${facts.part ? ` (part ${facts.part})` : ""}.`,
		...added.map((a) => `Create ${a.file} defining module ${a.module}, and instantiate it in ${target.name}.`),
		`${added.length ? "Integrate into" : "Target"} module ${target.name}, defined in ${target.file}.`,
		...instances.map((i) => `It is instantiated as ${i.name} in ${i.parent} (${i.file}).`),
		verify ? "This is a verification-only task. No file may be edited." : `Edit only: ${editable.join(", ")}. Keep ports, reset behavior and anything the request does not change.`,
		...(!verify && scoped.length && !added.length ? [limitations[0]!] : []),
	].join("\n");
	// REL3-A6: name the module a submodule bench instantiates. "As the project uses it" led local models to wire the
	// target's ports onto its parent.
	const parents = [...new Set(instances.map((i) => i.parent))];
	const paramSets = [...new Set(instances.map((i) => Object.entries(i.params ?? {}).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, v]) => `${k}=${v}`).join(", ")).filter(Boolean))];
	const instantiate = added.length || !parents.length ? "Instantiate the design as the project uses it."
		: `Instantiate ${target.name} itself, not ${parents.join(" or ")}, ${paramSets.length ? `with the parameters the project gives it: ${paramSets.join("; or ")}.` : "with its default parameters, as the project uses it."}`;
	// REL3-A6 S2: for a debug task the harness writes the reproducer bench, and the writer fills only its checks, when the
	// target is a synchronous single-clock rising-edge design with unambiguous parameters. Otherwise the writer writes it all.
	const scaffold = operation === "debug" && !existingOnly ? await reproducerScaffold(root, target, instances, designFiles) : undefined;
	if (scaffold?.ok) files[AUTO_ACCEPTANCE_PATH] = scaffold.text;
	else if (scaffold) limitations.push(`The harness cannot generate the reproducer bench for ${target.name} (${scaffold.reason}), so a separate worker writes the whole bench.`);
	const implement: AgentStep = {
		id: "implement", name: `Change ${target.name}`, type: "agent", agent: "fpga", takeover: "default",
		tools: ["read_file", "search_code", "replace_lines", "write_file"],
		// REL3-G4: workers never write the project file; only the harness's integrate step changes it.
		// REL3-C1: a debug repair never changes the reproducer that proved the problem.
		protect: [facts.xpr, ...(operation === "debug" ? [AUTO_ACCEPTANCE_PATH] : [])],
		task: (operation === "debug"
			? `Fix this problem reported by the user:\n${request}\n\n${existingOnly ? `The project bench recorded in ${AUTO_EVIDENCE_PATH} fails on the current design` : `If ${AUTO_EVIDENCE_PATH} exists, the project bench it records fails on the current design; otherwise the reproducer ${AUTO_ACCEPTANCE_PATH}, written by a separate worker, does`}. Read that bench and its recorded first failure, find the cause in the design (not the bench), and make the smallest repair.\n\n`
			: `Make exactly this change requested by the user:\n${request}\n\n`) + (usedFindings ? `${findingsBlock(usedFindings)}\n\n` : "") + scope,
		outputs: editable.map((file, i) => ({ name: i ? `rtl${i}` : "rtl", kind: "hdl_source" as const, path: file, required: true })),
	};
	const testbench: AgentStep = scaffold?.ok ? {
		id: "testbench", name: "Write the reproducer's checks", type: "agent", agent: "factory-testbench", takeover: "default",
		tools: ["read_file", "tb_checks"],
		protect: [...editable, facts.xpr],
		task: scaffoldTask(request, scope, target.name, scaffold.subset),
		outputs: [{ name: "bench", kind: "file", path: AUTO_ACCEPTANCE_PATH, required: true }],
	} : {
		id: "testbench", name: "Write an independent acceptance bench", type: "agent", agent: "factory-testbench", takeover: "default",
		tools: ["read_file", "write_file", "replace_lines", "calc_numbers"],
		protect: [...editable, facts.xpr],
		task: `Write one self-checking SystemVerilog bench to ${AUTO_ACCEPTANCE_PATH} that ${operation === "debug" ? "reproduces this reported problem. It must fail on the current design for the reported reason and pass once the problem is fixed" : "checks this requested change"}:\n${request}\n\n${scope}\n${operation === "debug" ? "You write only the bench. Do not change the design: a separate worker repairs it after your bench fails. " : ""}${instantiate} Use $fatal(1, "FAIL: ...") on any mismatch and print PASS with $display only after every check passes, then call $finish.${operation === "debug" ? `\n${REPRODUCER_RULES}` : ""}`,
		outputs: [{ name: "bench", kind: "file", path: AUTO_ACCEPTANCE_PATH, required: true }],
	};
	// REL3-A6 R1: every step after the baseline checks the route it selected against the record digest it printed.
	const reuse = checkConfig.baseline ? { step: "baseline", line: "reuse: ", file: AUTO_EVIDENCE_PATH, text: `a project bench already shows the reported problem on the unmodified design (${AUTO_EVIDENCE_PATH}).` } : undefined;
	const gated = <T extends AgentStep | CommandStep>(step: T, skip = false): T => operation === "debug" && reuse ? { ...step, evidence: { ...reuse, ...(skip ? { skip } : {}) } } : step;
	const command = (id: string, name: string, onFail?: CommandStep["onFail"]): CommandStep => ({ id, name, type: "command", projectCommand: id === "baseline" && !checkConfig.baseline ? "regression" : id, ...(onFail ? { onFail } : {}) });
	// REL3-H4: the build runs last, on the revision every other check passed. No repair loop: a missing Vivado or
	// licence is not something the implementer can fix.
	const buildSteps: Workflow["steps"] = stage ? [
		command("build", stage === "synth" ? "Run Vivado synthesis" : stage === "impl" ? "Run Vivado synthesis and implementation" : "Build the bitstream in Vivado"),
		...(stage !== "synth" ? [{ id: "timing", name: "Check routed timing", type: "command" as const, command: ["factory-timing-check"] }] : []),
	] : [];
	const steps: Workflow["steps"] = verify ? (stage ? [...buildSteps] : [command("regression", "Run the project's bench")]) : [
		...(checkConfig.regression ? [command("baseline", "Run the project's bench on the unmodified copy")] : []),
		// REL3-A6: a reproducer that cannot show the problem goes back, with the reason, to the independent bench writer only.
		// REL3-A6 S1: both are skipped when the baseline recorded a project bench that shows the problem.
		...(operation === "debug" ? [...(existingOnly ? [] : [gated(testbench, true), gated(command("reproduce", "Confirm the reported failure on the unmodified design", { goTo: "testbench", maxRounds: 2 }), true)]), gated({ ...implement, failureFrom: [...(checkConfig.regression ? ["baseline"] : []), ...(existingOnly ? [] : ["reproduce"])] })] : [implement, testbench]),
		// The .xpr change comes before the checks, so every check passes on the same final revision. Idempotent on repair rounds.
		...(checkConfig.integrate ? [command("integrate", "Add the new file to the Vivado project")] : []),
		...(checkConfig.regression ? [gated(command("regression", "Repeat the project's bench", { goTo: "implement", maxRounds: 3 }))] : []),
		// UI check 2026-12-21: a bench that is itself broken goes back to its writer; a mismatch still goes to the implementer.
		gated(command("acceptance", "Check the requested change", { goTo: "implement", maxRounds: 3, ...(!existingOnly ? { routes: [{ output: "FAIL: BENCH INVALID: ", goTo: "testbench" }] } : {}) })),
		...(checkConfig.elaboration ? [command("elaboration", "Check the added module is in the design", { goTo: "implement", maxRounds: 3 })] : []),
		// No repair loop: a missing or failing Vivado is not something the implementer can fix.
		...(checkConfig.integration ? [command("integration", "Check the new file in the Vivado project")] : []),
		...buildSteps,
	];
	// REL3-A6: a bare "build: PASS" let the reviewer guess what a check covers; it is told, as the plan card shows it.
	const checkScope = checks.length ? `\n\nWhat each check does:\n${checks.map((c) => `- ${c.id}: ${c.description}`).join("\n")}` : "";
	steps.push(
		{
			id: "review", name: "Review the evidence", type: "agent", agent: "verifier", takeover: "default", tools: ["read_file"],
			goalChecks: checks.map((c) => c.id),
			task: verify
				? `Report what the project's checks establish for this request and what they do not cover. Do not propose edits.\nRequest:\n${request}\n\n${scope}${checkScope}`
				// REL3-A6 l-oss14: a reported problem is not the requirement; under a bare "Request:" the reviewer judged the fix by the symptom.
				: operation === "debug"
					? `Compare the candidate with the user's request and report residual risks. The user reported this problem; the candidate is meant to fix it, not to keep it:\n${request}\n\n${scope}${checkScope}`
					: `Compare the candidate with the request and report residual risks.\nRequest:\n${request}\n\n${scope}${checkScope}`,
		},
	);
	const workflow: Workflow = {
		id: AUTO_WORKFLOW_ID,
		name: `${verify ? "Verify" : "Factory task"} • ${target.name}`,
		description: `Prepared automatically from ${facts.xpr}.`,
		factory: { version: 1, goal: AUTO_GOAL_PATH, mode: "checkpointed", ...(verify ? { promote: false } : {}) },
		task: request,
		vars: { rtl: target.file, testbench: AUTO_ACCEPTANCE_PATH, xpr: facts.xpr, ...(selection ? { target: options.target!.trim() } : {}) },
		protect: [...benchFiles, "project.json", "checks", AUTO_GOAL_PATH, ...(operation === "debug" ? [AUTO_EVIDENCE_PATH] : [])],
		steps,
	};
	const inputs = [...new Set([facts.xpr, ...simInputs.map((f) => toRoot(f.path)), ...buildInputs.map((f) => toRoot(f.path))])];
	const resolved = stop && resolveStop(steps, stop);
	if (resolved) {
		plan.stopAfter = resolved.after;
		plan.stopName = resolved.name;
		plan.notRun = resolved.notRun;
	}
	return { ok: true, plan, workflow, files, inputs };
}

export const AUTO_WORKFLOW_ID = "auto-factory";

/** The parts of an automatic workflow that preparing it again must reproduce before a saved task re-runs. */
export function autoWorkflowShape(workflow: Workflow): string {
	return JSON.stringify({
		vars: workflow.vars, protect: workflow.protect, factory: workflow.factory,
		steps: workflow.steps.map((step) => ({ id: step.id, type: step.type, ...(step.type === "agent" ? { agent: step.agent, tools: step.tools, outputs: step.outputs, protect: step.protect, goalChecks: step.goalChecks, ...(step.failureFrom ? { failureFrom: step.failureFrom } : {}) } : {}), ...(step.type === "command" ? { projectCommand: step.projectCommand, onFail: step.onFail } : {}), ...(step.evidence ? { evidence: step.evidence } : {}) })),
	});
}

/** Identity of a prepared task: an approved plan runs only if preparing again gives the same workflow and inputs. */
export function fingerprintAutoFactory(result: Extract<AutoFactoryResult, { ok: true }>): string {
	return createHash("sha256").update(JSON.stringify([result.workflow, result.files, result.inputs, result.plan.factsHash, result.plan.stopAfter ?? null])).digest("hex");
}

/** REL3-G3: the staged candidate holds the project sources the approved plan read (XPR, design, simulation, constraints). */
export async function stagedSourcesMatch(workspace: string, plan: Pick<AutoFactoryPlan, "xpr" | "factsHash">): Promise<boolean> {
	const staged = await collectProjectFacts(workspace, { xpr: plan.xpr }).catch(() => undefined);
	return staged?.hash === plan.factsHash;
}

/** A compact plan for the conversation: target, files that may change, checks and limits. */
/** An instance with its hierarchy path and parameter overrides, e.g. stream_top.u_fifo (DEPTH=16, WIDTH=8). */
function instanceText(i: { parent: string; name: string; params?: Record<string, string> }): string {
	const params = Object.entries(i.params ?? {}).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`);
	return `${i.parent}.${i.name}${params.length ? ` (${params.join(", ")})` : ""}`;
}

export function describeAutoFactoryPlan(plan: AutoFactoryPlan): string {
	return [
		`Project: ${plan.sourceRoot}`,
		`Vivado project: ${plan.xpr}${plan.part ? ` (part ${plan.part})` : ""}`,
		...(plan.scope ? [`Scope: the child definition chosen by the user, ${plan.scope.hierarchy}. ${plan.scope.buildTop} stays the build top.${plan.scope.siblings.length ? ` Also used by ${plan.scope.siblings.join(", ")}.` : ""}`] : []),
		`Target: ${plan.target.module} in ${plan.target.file}${plan.target.instances.length ? `; instances ${plan.target.instances.map(instanceText).join(", ")}` : ""}`,
		plan.operation === "verify" ? "May change: nothing (verification only)" : `May change: ${plan.editable.join(", ")}`,
		`Checks: ${plan.checks.map((c) => `${c.id} — ${c.description}`).join(" ")}`,
		...plan.limitations.map((l) => `Limit: ${l}`),
		...(plan.context ? [`Context: ${plan.context}`] : []),
		...(plan.stopAfter ? [`Stops after: ${plan.stopName} (${plan.stopAfter}).`, `Not run: ${plan.notRun!.join(", ")}.`, "The result is not verified and is not offered for apply. Continuing later runs the rest on the same candidate."] : []),
		plan.operation === "verify"
			? "The checks run on an isolated copy. Nothing is edited, published or applied."
			: "The open project is not changed. Verified results are published as a separate candidate snapshot.",
	].join("\n");
}
