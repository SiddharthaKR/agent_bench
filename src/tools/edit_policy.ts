import { readFile } from "node:fs/promises";
import { resolveInWorkspace } from "./paths.ts";
import { splitLines } from "./util.ts";
import { lineDiff } from "../diff.ts";
import type { ToolContext } from "../types.ts";

export type ProtectedContext = ToolContext & { protect?: string[]; noTestbench?: boolean; factoryOutputs?: string[] };

/** Sent when a run whose task does not ask for a testbench tries to write one. */
export const NO_TESTBENCH = "The task does not ask for a testbench, so do not write one. A testbench of your own with a wrong expected value damages a correct design. Check the design with compile; when it compiles and matches the spec line by line, finish with a short summary.";

export function looksLikeTestbench(rel: string): boolean {
	const name = (rel.split("/").at(-1) ?? "").toLowerCase();
	// This guard is for HDL evaluation testbenches. Ordinary software tests
	// under test/ (for example *.test.js) must stay writable.
	if (!/\.(?:v|sv|vh|svh|vhd|vhdl)$/i.test(name)) return false;
	return /(?:^|\/)(?:tb|test|tests|testbench|sim)\//i.test(rel) || /^(?:tb_.*|tb\..*|.*_tb\.[^.]*|testbench.*|.*_testbench\.[^.]*|.*_test\.[^.]*|test_.*)$/.test(name);
}

/** True when the task text asks for a testbench or names one to simulate. */
export function taskWantsTestbench(task: string): boolean {
	// A prohibition mentions the same words as a request. Remove a short
	// negative clause first, while leaving a later "run simulation" request.
	const positive = task.replace(/\b(?:do not|don't|never|must not)\b[^.!?\n]{0,80}(?:test\s?-?bench|\btb\b|\btb[_\/]|_tb\b)/gi, "");
	return /test\s?-?bench|\btb\b|\btb[_\/]|_tb\b|run_sim|simulat/i.test(positive);
}

const CHANGE_VERBS = "write|create|add|update|modify|edit|fix|change|extend|improve|rewrite|make|build|generate|complete|correct|repair|adjust|replace";
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Codex CR-12: whether the request asks to write or change a testbench, or names this bench file as something to change
 * (English and Japanese). Asking for a simulation, a check or a fix of the design does not. Negated clauses do not count.
 */
export function asksToChangeTestbench(request: string, benchNames: readonly string[] = []): boolean {
	const names = benchNames.filter(Boolean).flatMap((name) => [name, name.replace(/\.[^.]+$/, "")]).map(escape);
	const bench = `test\\s?-?bench(?:es)?|benches|bench|tb${names.length ? `|${names.join("|")}` : ""}`;
	const positive = request
		.replace(new RegExp(`\\b(?:do not|don't|never|must not|without)\\b[^.!?\\n]{0,80}?(?:${bench})\\b`, "gi"), "")
		.replace(/テストベンチ[^。！？\n]{0,20}?(?:変更|修正|編集|書き換え|触)(?:し|せ|さ)(?:ない|ず)[^。！？\n]*/g, "");
	// Codex review 8: an instruction to keep the bench, or to put new tests in another file, wins over generic words such as
	// "add tests"; only a change aimed at this bench by its file name still counts.
	const keep = new RegExp(`\\b(?:do not|don't|never|must not)\\s+(?:[\\w'-]+\\s+){0,2}?(?:change|modify|edit|touch|alter|rewrite|update|replace)\\w*\\s+(?:[\\w'-]+\\s+){0,3}?(?:${bench})\\b|\\b(?:keep|leave)\\s+(?:[\\w'-]+\\s+){0,3}?(?:${bench})\\s+(?:as\\s+it\\s+is|as\\s+is|unchanged|intact|untouched)`, "i").test(request)
		|| /テストベンチ[^。！？\n]{0,20}?(?:変更|修正|編集|書き換え|触)(?:し|せ|さ)(?:ない|ず)/.test(request)
		|| /\b(?:separate|new|another|different)\s+(?:test\s?-?bench\s+|test\s+)?files?\b|別(?:の)?ファイル|新しい(?:テストベンチ)?ファイル/i.test(request);
	if (keep) {
		if (!names.length) return false;
		const named = names.join("|");
		return new RegExp(`\\b(?:${CHANGE_VERBS})\\s+(?:[\\w'-]+\\s+){0,3}?(?:${named})(?!\\w)`, "i").test(positive)
			|| new RegExp(`(?:${named})\\s*(?:を|に|へ)[^。、！？\\n]{0,8}?(?:修正|変更|追加|更新|直し|直す|編集|書き換え)`).test(positive);
	}
	// The bench is the verb's object: "write a self-checking testbench", "fix tb_x.sv", "add a case to the testbench".
	// "Fix the design so the testbench passes" names the bench as the judge, not as something to change.
	if (new RegExp(`\\b(?:${CHANGE_VERBS})\\s+(?:[\\w'-]+\\s+){0,3}?(?:${bench})\\b`, "i").test(positive)) return true;
	if (new RegExp(`\\b(?:add|append|insert|put)\\b[^.!?\\n]{0,60}?\\b(?:to|in|into)\\s+(?:the\\s+|this\\s+|that\\s+|its\\s+|existing\\s+)*(?:${bench})\\b`, "i").test(positive)) return true;
	if (new RegExp(`(?:${bench})\\b[^.!?\\n]{0,30}?\\b(?:needs?|should|must)\\s+(?:to\\s+)?(?:be\\s+)?(?:fixed|changed|updated|extended|rewritten|corrected)`, "i").test(positive)) return true;
	// "Add checks", "write tests", "add assertions": authoring verification, which lives in the bench.
	if (/\b(?:add|write|create|extend)\s+(?:[\w'-]+\s+){0,2}?(?:checks?|tests?|assertions?|test\s?cases?)\b/i.test(positive)) return true;
	if (/(?:チェック|テスト|アサーション)(?:ケース)?\s*(?:を|に)[^。、！？\n]{0,8}?(?:追加|作成|書)/.test(positive)) return true;
	return new RegExp(`(?:テストベンチ|${names.length ? names.join("|") : "(?!)"})\\s*(?:ファイル)?\\s*(?:を|に|へ)[^。、！？\\n]{0,8}?(?:作成|作っ|作る|作り|書い|書く|書き|修正|変更|追加|更新|直し|直す|改善|拡張|編集)`).test(positive);
}

/** Codex CR-12: the refusal for an existing testbench on a request that does not ask to change it. */
export function givenBenchRefusal(rel: string, ja: boolean): string {
	const name = rel.split("/").at(-1) ?? rel;
	const extra = name.replace(/^(tb_?|test_?)?(.*?)(\.[^.]+)$/i, (_m, prefix: string | undefined, stem: string, ext: string) => `${prefix ? prefix : "tb_"}${stem}_cases${ext}`);
	return ja
		? `${rel} はプロジェクトに既にあるテストベンチで、依頼はその変更を求めていないため、変更しませんでした。このベンチは判定基準としてそのまま使い、デザインを修正してください。このベンチが扱わない場合 (別のパラメータ値など) を確かめるには、新しいファイル (例: ${extra}) にテストベンチを書き、デザインと一緒に run_sim で実行してください。元のベンチも run_sim で実行してください。`
		: `${rel} is the project's existing testbench, and the request does not ask to change it, so nothing was written. Keep it as the judge and fix the design. To check cases it does not cover (for example other parameter values), write a new testbench file such as ${extra} and run it with the design in run_sim; run the original bench as well.`;
}

/**
 * RFSoC board c6d8-s2 t03: whether a testbench is the only thing the request asks to write or change (English and Japanese).
 * Asked only for a bench, the design it checks is the subject, not something to rewrite until the bench passes.
 */
export function asksOnlyForTestbench(request: string): boolean {
	if (!asksToChangeTestbench(request)) return false;
	const bench = "test\\s?-?bench(?:es)?|benches|bench|tb";
	const rest = request
		.replace(new RegExp(`\\b(?:${CHANGE_VERBS})\\s+(?:[\\w'-]+\\s+){0,3}?(?:${bench})\\b`, "gi"), "")
		.replace(/テストベンチ\s*(?:ファイル)?\s*(?:を|に|へ)[^。、！？\n]{0,8}?(?:作成|作っ|作る|作り|書い|書く|書き|修正|変更|追加|更新|直し|直す|改善|拡張|編集)/g, "");
	return !/\b(?:fix|fixes|fixing|repair|correct|debug|bugs?|broken|modify|change|update|implement|refactor|rewrite|edit|add|extend|improve)\b/i.test(rest)
		&& !/修正|直し|直す|直して|変更|実装|追加|改善|バグ|不具合|書き換え/.test(rest);
}

/** RFSoC board c6d8-s2 t03: the refusal for an edit to the design on a request that asks only for a testbench. */
export function designUnderTestRefusal(rel: string, ja: boolean): string {
	return ja
		? `${rel} はテストベンチが確かめるデザインで、依頼はテストベンチだけを求めているため、デザインは変更しませんでした。テストベンチを、書かれているとおりのデザインのポートと動作に合わせてください。デザインが誤っているように見える場合は変更せず、それを示すシミュレーション出力とともに回答で伝えてください。`
		: `${rel} is the design the testbench checks, and the request asks only for a testbench, so the design was not changed. Make the testbench match the design's ports and behaviour as written. If the design looks wrong, leave it unchanged and say so in your answer, with the simulation output that shows it.`;
}

export function protectedRefusal(tool: string, args: Record<string, unknown>, ctx: ProtectedContext): string | undefined {
	if (tool !== "write_file" && tool !== "replace_lines" && tool !== "edit_text") return undefined;
	const resolved = resolveInWorkspace(ctx.workspace, String(args.path ?? ""));
	if (!resolved.ok) return undefined;
	const fold = (value: string) => process.platform === "win32" ? value.toLowerCase() : value;
	const target = fold(resolved.rel);
	// SE5: a block design written as text breaks it (seen live: every later change failed).
	if (/\.bd$/i.test(resolved.rel)) return ctx.ja
		? `${resolved.rel} は Vivado のブロックデザインです。テキストとして編集すると壊れるため、何も書き込んでいません。bd_info で読み、bd_edit で変更してください。`
		: `${resolved.rel} is a Vivado block design. Editing it as text breaks it, so nothing was written. Read it with bd_info and change it with bd_edit.`;
	if (ctx.factoryOutputs && !ctx.factoryOutputs.some(name => fold(name) === target)) return `Factory step cannot edit undeclared output ${resolved.rel}.`;
	for (const entry of ctx.protect ?? []) {
		const given = resolveInWorkspace(ctx.workspace, entry);
		if (!given.ok) continue;
		const name = fold(given.rel);
		const folder = /[\\/]\s*$/.test(entry);
		if (target !== name && !(folder && (name === "." || target.startsWith(`${name}/`)))) continue;
		const testbench = /(?:^|\/)tb\//i.test(resolved.rel) || /^(?:tb_.*|.*_tb\.[^.]*)$/i.test(resolved.rel.split("/").at(-1) ?? "");
		return `${resolved.rel} is given and must not be changed.${testbench ? " Fix the design instead, and run run_sim with this file." : ""}`;
	}
	if (ctx.noTestbench && looksLikeTestbench(resolved.rel)) return NO_TESTBENCH;
	return undefined;
}

export async function smallFileRefusal(tool: string, args: Record<string, unknown>, workspace: string, limit = 0): Promise<string | undefined> {
	if (tool !== "replace_lines" || limit <= 0) return undefined;
	const resolved = resolveInWorkspace(workspace, String(args.path ?? ""));
	if (!resolved.ok) return undefined;
	// Only small HDL files: rewriting a whole module helped small models; for docs, scripts and data it only wastes turns.
	if (!/\.(v|sv|vh|svh)$/i.test(resolved.rel)) return undefined;
	try {
		const count = splitLines(await readFile(resolved.abs, "utf8")).length;
		if (count <= limit) return `${resolved.rel} has ${count} lines. For a file this small, read it and rewrite the whole file with write_file.`;
	} catch { /* The tool reports unreadable files. */ }
	return undefined;
}

export type EditPolicy = "rewrite" | "minimal";
export const EDIT_POLICIES: readonly EditPolicy[] = ["rewrite", "minimal"];

export interface EditPolicyResolution {
	/** What the step asked for; "rewrite" when unset. */
	requested: EditPolicy;
	/** What the prompt actually follows. */
	effective: EditPolicy;
	/** Set when minimal was requested but could not be followed. */
	fallback?: string;
}

/** Minimal editing needs replace_lines. Without it the run keeps the rewrite instructions. Never adds a tool. */
export function resolveEditPolicy(requested: EditPolicy | undefined, tools: ReadonlySet<string>): EditPolicyResolution {
	const asked = requested ?? "rewrite";
	if (asked === "minimal" && !tools.has("replace_lines")) return { requested: asked, effective: "rewrite", fallback: "replace_lines unavailable" };
	return { requested: asked, effective: asked };
}

export interface EditSummary {
	path: string;
	method: "write_file" | "replace_lines" | "edit_text";
	created: boolean;
	linesBefore: number;
	linesAfter: number;
	linesRemoved: number;
	linesAdded: number;
	/** Lines touched: the larger of removed and added. */
	linesChanged: number;
	range?: { from: number; to: number };
}

/** Counts the lines a successful edit removed and added. Exact up to a few thousand lines, a changed-span estimate beyond. */
export function summarizeEdit(path: string, method: EditSummary["method"], before: string | undefined, after: string, range?: { from: number; to: number }): EditSummary {
	const a = before === undefined ? [] : splitLines(before);
	const b = splitLines(after);
	let start = 0;
	while (start < a.length && start < b.length && a[start] === b[start]) start++;
	let endA = a.length;
	let endB = b.length;
	while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
	let removed = endA - start;
	let added = endB - start;
	if (removed * added <= 4_000_000) {
		const diff = lineDiff(before ?? "", after, 0);
		removed = diff.filter(line => line.kind === "del").length;
		added = diff.filter(line => line.kind === "add").length;
	}
	return { path, method, created: before === undefined, linesBefore: a.length, linesAfter: b.length, linesRemoved: removed, linesAdded: added, linesChanged: Math.max(removed, added), ...(range ? { range } : {}) };
}
