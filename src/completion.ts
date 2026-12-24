// Daily H8: whether a turn delivered what its request asked for, judged from the request's own operation and the files the
// turn actually changed (file events from real diffs), never from the wording of the model's answer.
import * as path from "node:path";
import type { AutoIntent } from "./factory/auto.ts";
import { benchHeaders } from "./tbgen.ts";
import { asksToChangeTestbench, looksLikeTestbench } from "./tools/edit_policy.ts";

/**
 * True when the user asked for a change (modify) or a repair (debug) and this turn changed no project file. A repair needs
 * a change outside testbenches: a new bench alone shows the defect but does not fix it. RFSoC board t05: the agent ran the
 * existing bench, changed nothing and answered that the counter now works.
 */
export function missingRequestedChange(operation: AutoIntent, changed: readonly string[], request?: string): boolean {
	// SE5: a bench or a helper script the request did not ask for is scratch, not the change.
	if (request !== undefined) changed = changed.filter((rel) => !isScratch(rel, request));
	if (operation === "modify") return changed.length === 0;
	if (operation === "debug") return !changed.some((rel) => !looksLikeTestbench(rel));
	return false;
}

const SCRIPT_FILE = /\.(?:tcl|py|sh|ps1|bat|cmd|txt|log|md)$/i;
const ASKS_SCRIPT = /\b(?:scripts?|tcl|python|shell|bash|powershell|readme|notes?|documentation|docs?|markdown)\b|スクリプト|ドキュメント|メモ|説明書/i;

/** SE5: a testbench, or a script or text file, that the request neither asks for by kind nor names. */
function isScratch(rel: string, request: string): boolean {
	const name = rel.split("/").at(-1) ?? rel;
	if (looksLikeTestbench(rel)) return !asksToChangeTestbench(request);
	return SCRIPT_FILE.test(name) && !ASKS_SCRIPT.test(request) && !request.includes(name);
}

const CHANGE_VERB = /^(?:(?:please|also|now|then|and)\s+)*(?:add|fix|change|modify|edit|implement|update|make|rewrite|refactor|repair|correct|create|write|rename|insert|remove|delete|replace|extend|increase|decrease|set|resize|widen|narrow)\b/i;
const JA_CHANGE = /(?:修正|追加|変更|編集|実装|削除|作成|書き換え|置き換え|直)(?:し|え)?て(?:ください|下さい|ほしい|欲しい|くれ|もらえ)?(?![いる])|(?:修正|追加|変更|編集|実装|削除|作成)(?:する|しろ|せよ)(?:こと)?[。.]?$|(?<!どの|この|その|あの)ように(?:して|変えて|直して)(?:ください|下さい|ほしい|欲しい)?(?![いる])/m;

/**
 * True when the request itself instructs a change: an English clause that starts with a change verb, or a Japanese
 * request form (修正して, 追加してください). A question that only mentions such a word ("what is X set to?") is not one.
 */
export function asksForChange(request: string): boolean {
	if (JA_CHANGE.test(request)) return true;
	return request.split(/[.,;:!?\n]|\band\b|\bthen\b/i).some((clause) => {
		const text = clause.trim();
		// SE5: "can you add …", "could you …"; "I want …" asks for a thing, "I want to …" for what the verb says.
		const wish = /^i\s+(?:want|would\s+like|'d\s+like|need)\b\s*(.*)$/i.exec(text);
		if (wish) return /^(?:you\s+)?to\b/i.test(wish[1]!) ? CHANGE_VERB.test(wish[1]!.replace(/^(?:you\s+)?to\s+/i, "")) : wish[1]!.length > 0;
		return CHANGE_VERB.test(text.replace(/^(?:can|could|would|will)\s+you\s+(?:please\s+|kindly\s+)?/i, ""));
	});
}

const BUILD_WORDS = /\b(?:synth(?:esis|esize|esise|esized|esised)?|implementation|place[- ]and[- ]route|bitstreams?|bit\s*files?|timing|utili[sz]ation|run\s+vivado)\b|\bbuild\s+(?:it|this|the\s+(?:project|design|bitstream|hardware))\b|\b(?:implement|route)\s+the\s+(?:design|project)\b|合成|インプリ|配置配線|タイミング|ビットストリーム|ビルド/i;

/** SE5: the request asks for a build: synthesis, implementation, timing or a bitstream (English and Japanese). */
export function asksForBuild(request: string): boolean {
	return BUILD_WORDS.test(request);
}

/** SE5: a shell command that runs synthesis, implementation or a bitstream in Vivado. */
export function isBuildCommand(command: string): boolean {
	return /\b(?:launch_runs|synth_design|opt_design|place_design|route_design|write_bitstream|synth_1|impl_1)\b/.test(command)
		|| (/\bvivado\b/i.test(command) && /-source\s+\S*(?:build|synth|impl|bitstream|run_all)\S*\.tcl\b/i.test(command));
}

export interface ParameterCase { name: string; values: string[] }

/** Overridable parameters (Verilog parameter, VHDL generic) declared in the given source texts. localparams cannot be set. */
function declaredParameters(sources: readonly string[]): Set<string> {
	const names = new Set<string>();
	for (const text of sources) {
		for (const m of text.matchAll(/\bparameter\s+(?:(?:integer|int|logic|bit|reg|signed|unsigned|real|\[[^\]]*\])\s*)*([A-Za-z_]\w*)\s*=/g)) names.add(m[1]!);
		for (const g of text.matchAll(/\bgeneric\s*\(([\s\S]*?)\)\s*;/gi)) for (const m of g[1]!.matchAll(/([A-Za-z_]\w*)\s*:/g)) names.add(m[1]!);
	}
	return names;
}

/**
 * Parameter values the request itself names for parameters the design declares: "fails when LIMIT is 8 or 16" gives
 * LIMIT 8 and 16. Each value is read up to the end of the clause or the next declared name. Nothing is guessed: a value
 * with no parameter name, or a name with no value, gives no case.
 */
export function requestedParameterCases(request: string, sources: readonly string[]): ParameterCase[] {
	const declared = declaredParameters(sources);
	const found: { name: string; at: number; end: number }[] = [];
	for (const name of declared) for (const m of request.matchAll(new RegExp(`\\b${name}\\b`, "g"))) found.push({ name, at: m.index!, end: m.index! + name.length });
	found.sort((a, b) => a.at - b.at);
	const out: ParameterCase[] = [];
	found.forEach((hit, i) => {
		const next = found[i + 1]?.at ?? request.length;
		const window = request.slice(hit.end, next).split(/[.;:!?。！？\n]/)[0]!;
		const values = [...window.matchAll(/(?<![\w.])\d+(?![\w.])/g)].map((m) => m[0]);
		if (!values.length) return;
		const prior = out.find((c) => c.name === hit.name);
		if (prior) prior.values = [...new Set([...prior.values, ...values])];
		else out.push({ name: hit.name, values: [...new Set(values)] });
	});
	return out;
}

/** HDL text without comments: an override in a comment sets nothing (Codex CR-04). -- comments only in VHDL. */
function code(text: string): string {
	const out = text.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, "");
	return /\b(?:entity|architecture)\b/i.test(out) ? out.replace(/--[^\n]*/g, "") : out;
}

/** The cases no simulated input visibly sets (instance override, defparam, -P/generic assignment). Unseen is not "failed". */
export function uncoveredCases(cases: readonly ParameterCase[], inputs: readonly string[]): ParameterCase[] {
	const text = inputs.map(code).join("\n");
	return cases.flatMap((c) => {
		const missing = c.values.filter((v) => !new RegExp(`\\.${c.name}\\s*\\(\\s*${v}\\s*\\)|\\b${c.name}\\s*=>?\\s*${v}(?!\\w)`).test(text));
		return missing.length ? [{ name: c.name, values: missing }] : [];
	});
}

/** One simulation that ran (passed or failed), with its inputs' text as it was when it ran. */
export interface CaseRun { passed: boolean; texts: string[]; /** Position of the run in the session's events. */ at: number }

/**
 * Codex CR-04: which reported cases no run set (open: unknown, not failed) and which only failing runs set (failing:
 * exercised, not passed). A case a passing run set is neither.
 */
export function caseCoverage(cases: readonly ParameterCase[], runs: readonly CaseRun[]): { open: ParameterCase[]; failing: ParameterCase[] } {
	const unset = (subset: readonly CaseRun[]) => uncoveredCases(cases, subset.flatMap((run) => run.texts));
	const open = unset(runs);
	const notPassed = unset(runs.filter((run) => run.passed));
	const failing = notPassed.flatMap((c) => {
		const still = open.find((o) => o.name === c.name)?.values ?? [];
		const values = c.values.filter((v) => !still.includes(v));
		return values.length ? [{ name: c.name, values }] : [];
	});
	return { open, failing };
}

const caseList = (cases: readonly ParameterCase[]) => cases.map((c) => `${c.name} = ${c.values.join(", ")}`).join("; ");

/** The design file and module that declare the first case's parameter, from this turn's HDL files; testbenches aside. */
export function caseDesign(cases: readonly ParameterCase[], files: readonly { rel: string; text: string }[]): { design: string; module: string } | undefined {
	const name = cases[0]?.name;
	if (!name) return undefined;
	for (const file of files) {
		if (looksLikeTestbench(file.rel)) continue;
		const header = benchHeaders(file.text)?.find((h) => h.parameters.some((p) => new RegExp(`^${name}\\s*=`).test(p.trim())));
		if (header) return { design: file.rel.replace(/\\/g, "/"), module: header.name };
	}
	return undefined;
}

/**
 * design: the file that declares the first case's parameter. With it the reminder gives a ready tb_skeleton call for the
 * first value, in a new file beside the design (RFSoC board t05 c7880aa4-s1: the model tried the given bench and stopped).
 */
export function casesReminder(cases: readonly ParameterCase[], ja: boolean, design?: { design: string; module: string }): string {
	const first = cases[0]!;
	const value = first.values[0]!;
	const call = design ? `@tool tb_skeleton\ndesign: ${design.design}\npath: ${path.posix.join(path.posix.dirname(design.design), `tb_${design.module}_${first.name.toLowerCase()}_${value.replace(/\W+/g, "_")}.sv`)}\nparameters: ${first.name}=${value}\n@end` : "";
	const more = cases.length > 1 || first.values.length > 1;
	return ja
		? `依頼では ${caseList(cases)} の場合が挙げられていますが、このターンのシミュレーションではその値が設定されていません (既定値のみ)。各値でデザインをインスタンス化するテストベンチ (例: #(.${first.name}(${value}))) を実行し、報告された動作を確認してください。${call ? `既存のテストベンチは変更せず、新しいファイルを作ってください:\n${call}\nその後 tb_checks で確認を加え、run_sim で実行してください${more ? "。残りの値も同じようにしてください" : ""}。\n` : ""}実行できない場合は、未確認であることを明記してください。`
		: `The request names the cases ${caseList(cases)}, but no simulation in this turn set those values (only defaults ran). Run a testbench that instantiates the design with each value (for example #(.${first.name}(${value}))) and checks the reported behavior. ${call ? `Leave the existing bench as it is and create a new one:\n${call}\nThen add checks with tb_checks and run it with run_sim${more ? ", then the same for the other values" : ""}.\n` : ""}If you cannot, say that these cases are not verified.`;
}

export function casesStatus(cases: readonly ParameterCase[], ja: boolean, failing: readonly ParameterCase[] = []): string {
	const open = cases.length === 0 ? "" : ja
		? `（状況: 依頼で挙げられた ${caseList(cases)} の場合は、このターンのシミュレーションで確認されていません。）`
		: `(Status: the reported cases ${caseList(cases)} were not exercised by any simulation in this turn, so they are not verified.)`;
	const failed = failing.length === 0 ? "" : ja
		? `（状況: 依頼で挙げられた ${caseList(failing)} の場合は、このターンでは失敗したシミュレーションでのみ実行されました。）`
		: `(Status: the reported cases ${caseList(failing)} ran only in failing simulations in this turn.)`;
	return [open, failed].filter(Boolean).join("\n");
}

/** The open requirements for the turn's card, in the session's language (RFSoC board t05 c7880aa4-s1: the card said passed). */
export function openRequirements(open: readonly ParameterCase[], failing: readonly ParameterCase[], changeMissing: boolean, ja: boolean): string[] {
	return [
		...(changeMissing ? [ja ? "依頼された変更は行われていません" : "Requested change not made"] : []),
		...(open.length ? [ja ? `依頼の ${caseList(open)} の場合はシミュレーションで確認されていません` : `Reported cases ${caseList(open)} not exercised by a simulation`] : []),
		...(failing.length ? [ja ? `依頼の ${caseList(failing)} の場合は失敗したシミュレーションでのみ実行されました` : `Reported cases ${caseList(failing)} ran only in failing simulations`] : []),
	];
}

/** files: project files the request names and this turn has not changed (Daily t09), named as the next step. */
export function changeReminder(operation: AutoIntent, ja: boolean, files: readonly string[] = []): string {
	const tbOnly = operation === "debug";
	const named = files.slice(0, 3).join(", ");
	return ja
		? `依頼は${tbOnly ? "設計の修正" : "変更"}を求めていますが、このターンではプロジェクトのファイルは${tbOnly ? "(テストベンチ以外) " : ""}変更されていません。${named ? `依頼は ${named} を挙げています。${named} を read_file で読み、edit_text で変更してください。` : ""}変更が必要なら、今すぐ編集ツールで変更して確認してください。変更できない場合や不要な場合は、そのことと不足しているものを明記してください。`
		: `The request asks for a ${tbOnly ? "fix" : "change"}, but no project file has been changed in this turn${tbOnly ? " (testbenches aside)" : ""}.${named ? ` The request names ${named}: read it with read_file, then change it with edit_text.` : ""} If a change is needed, make it now with an edit tool and check it. If you cannot make it, or none is needed, say so plainly and name what is missing.`;
}

/** RV1c: every changed file is of a type with no built-in check, and the project lists none, so nothing could check it. */
export function uncheckedStatus(files: readonly string[], ja: boolean): string {
	const list = files.length > 3 ? `${files.slice(0, 3).join(", ")} (+${files.length - 3})` : files.join(", ");
	return ja
		? `（状況: ${list} を確認できるチェックがここにはないため、この変更は実行も確認もされていません。）`
		: `(Status: no check available here covers ${list}, so this change was not run or checked.)`;
}

export function changeStatus(ja: boolean): string {
	return ja
		? "（状況: このターンではプロジェクトのファイルは変更されていないため、依頼された変更はまだ行われていません。）"
		: "(Status: no project file was changed in this turn, so the requested change has not been made.)";
}

/**
 * Codex CR-05: the request limits the work to the files it names ("only look at regs.v", "regs.v だけを見て"), so tools
 * must not widen a search beyond them. An ordinary request ("start with base.bd") leaves exploration open.
 */
const LIMIT_EN = /\b(?:only|just)\s+(?:look|search|read|inspect|check|use|open)\b|\b(?:look|search|read|inspect|check)\s+(?:only|just)\b|\b(?:only|just)\s+(?:this|that|the)\s+(?:file|files|module)\b|\b(?:check|read|search|inspect)\s+just\s+this\b|\bnothing else\b|\bno other files?\b|\bdo(?:n't| not)\s+(?:look|search|read)\s+(?:at\s+|in\s+)?(?:any\s+)?other\b/i;
const LIMIT_JA = /(?:だけ|のみ)(?:を|で)?(?:見|読|調べ|確認|検索)|他のファイル(?:は|を)(?:見|読|調べ)ない/;

export function limitsToNamedFiles(request: string): boolean {
	return LIMIT_EN.test(request) || LIMIT_JA.test(request);
}
