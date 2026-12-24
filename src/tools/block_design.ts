// IL4: bd_info and bd_apply, the block design commands of the presets, offered to the FPGA agent when the open folder has
// a Vivado project with a block design. bd_info reads the design (project opened read-only). bd_apply runs Tcl on a
// disposable copy first, shows the user the Tcl and the real difference, always asks, then applies the same Tcl to the
// project with a backup, and restores it on any error.
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BD_INFO_TCL, SINGLE_WIRE_TCL } from "../command-presets.ts";
import { streamGroups } from "../fpga/bd-stream-groups.ts";
import { EDIT_TCL, editFailure, editNotes, editTcl, openPinsHint, parseEditList, resolveModules, starSetsNote } from "./bd_edit.ts";
import { checkBlockDesignTcl, diffBlockDesigns, formatBlockDesignChanges, formatBlockDesignDiff, slashed, type BdDesignDiff } from "../fpga/bd-connectivity.ts";
import { collectProjectFacts } from "../fpga/project-facts.ts";
import type { ToolContext, ToolOutput, ToolSpec } from "../types.ts";
import { findVivado, runVivado, VIVADO_NOT_FOUND } from "./vivado_build.ts";
import type { BdCall, BdVivado, ProjectCopy } from "./bd_vivado.ts";

const SECONDS = 600;
const REPORT_DIR = ".agentbench/bd";
const BACKUP_DIR = ".agentbench/bd_backups";
const MAX_REPORT_CHARS = 12_000;

export interface BdProject { xpr: string; designs: { name: string; rel: string }[] }
interface Target { xpr: string; bd: string; name: string }
/** The session's shared Vivado (see bd_vivado.ts), when the session keeps one. */
const sharedVivado = (ctx: ToolContext): BdVivado | undefined => { const v = ctx.bdVivado; return v?.usable ? v : undefined; };
function sharedCall(ctx: ToolContext, vivado: string, target: Target, dir: string): BdCall {
	const ws = path.resolve(ctx.workspace);
	return { vivado, workspace: ws, xprAbs: path.join(ws, target.xpr), bdAbs: path.join(ws, target.bd), makeCopy: () => projectCopy(ws, target), dir, timeoutMs: SECONDS * 1000, signal: ctx.signal };
}
const SESSION_LOG = `${REPORT_DIR}/vivado-session.log`;
/**
 * GP1a: Vivado turns a collection of more than 500 objects into a Tcl list only when this parameter is 0; otherwise
 * `foreach p [get_bd_pins -of_objects $c]` on a large core fails with Common 17-736. The app sets it outside the
 * agent's safe interpreter, where set_param stays unavailable.
 */
const LIST_LIMIT_OFF = "set_param tcl.collectionResultDisplayLimit 0";

/** Every Vivado project in the folder (workspace-relative .xpr) with the block designs its file sets list. */
export async function blockDesignProjects(workspace: string): Promise<BdProject[]> {
	const found = await collectProjectFacts(workspace).catch(() => undefined);
	if (!found?.xpr) return [];
	const xprs = found.xprCandidates?.length ? found.xprCandidates : [found.xpr];
	const out: BdProject[] = [];
	for (const xpr of xprs) {
		const facts = xpr === found.xpr ? found : await collectProjectFacts(workspace, { xpr }).catch(() => undefined);
		const dir = path.posix.dirname(xpr);
		const designs = new Map<string, { name: string; rel: string }>();
		for (const set of facts?.filesets ?? []) for (const file of set.files) {
			if (!/\.bd$/i.test(file.path) || !file.exists) continue;
			const rel = path.posix.normalize(path.posix.join(dir, file.path));
			designs.set(rel, { name: path.posix.basename(rel, path.posix.extname(rel)), rel });
		}
		out.push({ xpr, designs: [...designs.values()] });
	}
	return out;
}

/** The FPGA agent's tools with bd_info, bd_edit (SE4: the first choice) and bd_apply added when the folder has a Vivado project with a block design. */
export async function withBlockDesignTools(specs: ToolSpec[], workspace: string): Promise<ToolSpec[]> {
	if (specs.some((spec) => spec.name === bdInfo.name)) return specs;
	const projects = await blockDesignProjects(workspace);
	return projects.some((p) => p.designs.length > 0) ? [...specs, bdInfo, bdEdit, bdApply] : specs;
}

const norm = (text: string) => text.trim().replace(/\\/g, "/").replace(/^\.\//, "");

/** The project and design to use: an explicit valid choice, or the only one. Several: nothing runs and they are listed. */
async function resolveTarget(ctx: ToolContext, args: Record<string, unknown>, tool: string): Promise<{ ok: true; target: Target } | { ok: false; text: string }> {
	const ja = ctx.ja === true;
	const projects = await blockDesignProjects(ctx.workspace);
	if (!projects.some((p) => p.designs.length)) return { ok: false, text: ja ? "開いているフォルダーに、ブロックデザインを含む Vivado プロジェクトはありません。" : "The open folder has no Vivado project with a block design." };
	const describe = (p: BdProject) => p.designs.length ? `${p.xpr} (${ja ? "ブロックデザイン" : "block design"}: ${p.designs.map((d) => d.rel).join(", ")})` : `${p.xpr} (${ja ? "ブロックデザインなし" : "no block design"})`;
	const choice = norm(String(args.project ?? ""));
	const project = choice ? projects.find((p) => p.xpr.toLowerCase() === choice.toLowerCase()) : projects.length === 1 ? projects[0] : undefined;
	if (!project) {
		const head = choice ? (ja ? `${choice} はここにある Vivado プロジェクトではありません。` : `${choice} is not one of the Vivado projects here. `) : "";
		return { ok: false, text: ja
			? `${head}開いているフォルダーには Vivado プロジェクトが ${projects.length} 個あります:\n${projects.map((p) => `- ${describe(p)}`).join("\n")}\n何も実行していません。どれを使うかユーザーに確認し、project にそのパスを指定して ${tool} をもう一度呼んでください。`
			: `${head}The open folder contains ${projects.length} Vivado projects:\n${projects.map((p) => `- ${describe(p)}`).join("\n")}\nNothing was run. Ask the user which one to use, then call ${tool} again with project set to the chosen path.` };
	}
	if (!project.designs.length) return { ok: false, text: ja ? `${project.xpr} にはブロックデザインがありません。` : `${project.xpr} has no block design.` };
	const wanted = norm(String(args.design ?? ""));
	const byPath = project.designs.filter((d) => d.rel.toLowerCase() === wanted.toLowerCase());
	const byName = project.designs.filter((d) => d.name === wanted.replace(/\.bd$/i, ""));
	const matches = !wanted ? project.designs : byPath.length ? byPath : byName;
	if (matches.length !== 1) {
		const list = project.designs.map((d) => `- ${d.rel}`).join("\n");
		return { ok: false, text: ja
			? `${wanted ? `${project.xpr} で ${wanted} を一つに決められません。` : `${project.xpr} にはブロックデザインが複数あります。`}\n${list}\n何も実行していません。design にパスを指定して ${tool} をもう一度呼んでください。`
			: `${wanted ? `${wanted} does not name exactly one block design of ${project.xpr}.` : `${project.xpr} has several block designs.`}\n${list}\nNothing was run. Call ${tool} again with design set to one of these paths.` };
	}
	return { ok: true, target: { xpr: project.xpr, bd: matches[0]!.rel, name: matches[0]!.name } };
}

/** A path inside braces for Vivado's Tcl; braces in the path itself cannot be quoted safely and are refused. */
function tclPath(abs: string): string {
	const slashed = abs.replace(/\\/g, "/");
	if (/[{}]/.test(slashed)) throw new Error(`the path ${slashed} contains a brace, which Vivado's Tcl cannot be given safely`);
	return `{${slashed}}`;
}

const sha = async (file: string) => createHash("sha256").update(await readFile(file)).digest("hex");
/** Vivado's ERROR and CRITICAL WARNING lines, each with the object paths Vivado lists on the lines under it (such as unconnected pins). */
export function errorLines(output: string): string[] {
	const lines = output.split(/\r?\n/);
	const out: string[] = [];
	for (let i = 0; i < lines.length && out.length < 6; i++) {
		if (!/^(?:ERROR|CRITICAL WARNING):/.test(lines[i]!)) continue;
		const listed: string[] = [];
		for (let j = i + 1; j < lines.length && listed.length < 8 && /^\s*\/\S+\s*$/.test(lines[j]!); j++) listed.push(lines[j]!.trim());
		out.push(`${lines[i]!.trimEnd()}${listed.length ? ` ${listed.join(" ")}` : ""}`.slice(0, 400));
	}
	return out;
}

/**
 * A get_bd_pins / get_bd_intf_pins of one plain name that found nothing stops the change with the block's real pins
 * (AB_NOTFOUND) or, when the block does not exist, the blocks at that level (AB_NOCELL); this says it in words.
 */
export function lookupText(text: string, ja: boolean): string {
	const list = (names: string) => names.trim() ? names.trim().split(",").join(", ") : (ja ? "なし" : "none");
	return text
		.replace(/AB_NOTFOUND (\S+) (\S+) \| (\S+) \| ([^|]*) \| ([^|\n]*)/, (_m, getter: string, name: string, cell: string, pins: string, intf: string) => {
			const top = cell === "/";
			return ja
				? `${getter} で ${name} が見つかりませんでした。${top ? "デザインのポート" : `${cell} のピン`} (get_bd_${top ? "ports" : "pins"}, connect_bd_net): ${list(pins)}。インターフェース${top ? "ポート" : "ピン"} (get_bd_intf_${top ? "ports" : "pins"}, connect_bd_intf_net): ${list(intf)}。この中の名前を使ってください (存在を確かめるだけなら -quiet を付けます)。`
				: `${getter} found nothing for ${name}. ${top ? "The design's ports" : `${cell} has pins`} (get_bd_${top ? "ports" : "pins"}, connect_bd_net): ${list(pins)}; interface ${top ? "ports" : "pins"} (get_bd_intf_${top ? "ports" : "pins"}, connect_bd_intf_net): ${list(intf)}. Use one of these names (add -quiet only to test whether one exists).`;
		})
		.replace(/AB_NOCELL (\S+) (\S+) \| (\S+) \| ([^|\n]*)/, (_m, getter: string, name: string, cell: string, cells: string) => ja
			? `${getter} で ${name} が見つかりませんでした。ブロック ${cell} がありません。同じ階層のブロック: ${list(cells)}。`
			: `${getter} found nothing for ${name}: there is no block ${cell}. Blocks at that level: ${list(cells)}.`);
}

/**
 * Plain-word explanations for three Tcl mistakes whose Vivado error does not say what to change (live reruns,
 * 2026-12-23): text inside braces passed as if it were a variable, a block from an earlier failed call, and a pin
 * of the wrong kind (AB_KIND, from the connect check in SAFE_BD_TCL).
 */
export function tclHints(text: string, tcl: string, ja: boolean): string {
	const hints: string[] = [];
	// Vivado echoes the unreplaced text in several messages ("Invalid option value '${a}'", "Interface Pin ... ${a} not found").
	const literal = /(?<![\w\\])(\$\{\w+\}|\$[A-Za-z_]\w*)/.exec(text)?.[1];
	if (literal) hints.push(ja
		? `Vivado は変数の値ではなく「${literal}」という文字そのものを受け取りました。波かっこ { } の中では Tcl は $名前 を置き換えません。リストは [list $a $b] や [concat $a $b] で作り、{ } は決まった文字だけに使ってください。`
		: `Vivado received the text "${literal}" itself, not the variable's value: inside curly braces { } Tcl does not replace $name. Build lists with [list $a $b] or [concat $a $b]; use { } only for fixed text.`);
	const missing = /AB_NOCELL \S+ \S+ \| (\S+) \|/.exec(text)?.[1];
	// The block counts as made here when this Tcl creates a cell of that name.
	const created = missing && tcl.split("\n").some((line) => /\bcreate_bd_cell\b/.test(line) && line.split(/[\s\]]+/).includes(missing.split("/").pop()!));
	if (missing && !created) hints.push(ja
		? `bd_apply は毎回保存済みのデザインから始まり、失敗した呼び出しは何も変えません。そのため前の呼び出しで作ろうとした ${missing} はありません。変更全体 (create_bd_cell、set_property、すべての接続) を 1 回の bd_apply に入れてください。`
		: `Each bd_apply call starts from the saved design, and a call that failed changed nothing, so ${missing} from an earlier call does not exist. Put the whole change (create_bd_cell, set_property and every connection) in one bd_apply call.`);
	return hints.map((h) => `\n${h}`).join("");
}

/** AB_KIND from the connect check: the pin is of the other kind than the command joins. */
function kindText(text: string, ja: boolean): string {
	return text.replace(/AB_KIND (\S+) (intf|pin) (\S+)/, (_m, cmd: string, kind: string, name: string) => kind === "intf"
		? (ja
			? `${name} はインターフェースピン (AXI や AXI-Stream のバス全体) なので ${cmd} では接続できません。connect_bd_intf_net を使ってください: connect_bd_intf_net [get_bd_intf_pins ${name}] [get_bd_intf_pins <相手のピン>]`
			: `${name} is an interface pin (a whole AXI or AXI-Stream bus), so ${cmd} cannot connect it. Use connect_bd_intf_net: connect_bd_intf_net [get_bd_intf_pins ${name}] [get_bd_intf_pins <other pin>]`)
		: (ja
			? `${name} は 1 本の信号のピン (クロックやリセットなど) なので ${cmd} では接続できません。connect_bd_net を使ってください: connect_bd_net [get_bd_pins ${name}] [get_bd_pins <相手のピン>]`
			: `${name} is a single-wire pin (such as a clock or reset), so ${cmd} cannot connect it. Use connect_bd_net: connect_bd_net [get_bd_pins ${name}] [get_bd_pins <other pin>]`));
}

const BD_KIND_COMMANDS = /\b(create_bd_cell|connect_bd_intf_net|connect_bd_net|set_property|delete_bd_objs|get_bd_\w+|validate_bd_design)\b/;

/**
 * GP2a: the kind of a failed trial, for counting repeats: the command (from the Tcl line the error names, or validate),
 * then the first error code that is not the generic Common 17-39, or else the first sentence of the message with
 * quoted text, paths and numbers replaced by _. Names and values differ between attempts; the kind does not.
 */
export function bdFailureKind(text: string, tcl: string): string {
	const at = /\bline (\d+): /.exec(text);
	const command = at
		? BD_KIND_COMMANDS.exec(tcl.split("\n")[Number(at[1]) - 1] ?? "")?.[1] ?? "tcl"
		: /validate_bd_design/.test(text) ? "validate_bd_design" : "run";
	const codes = [...text.matchAll(/\[([A-Za-z]+ \d+-\d+)\]/g)].map((m) => m[1]!);
	const code = codes.find((c) => c !== "Common 17-39") ?? codes[0];
	if (code) return `${command}: ${code}`;
	const message = (at ? text.slice(at.index + at[0].length) : text.slice(text.indexOf(": ") + 2)).split("\n")[0]!
		.replace(/^ERROR:\s*/, "").split(/\.(?:\s|$)/)[0]!
		.replace(/"[^"]*"|'[^']*'/g, "_").replace(/\S*\/\S*/g, "_").replace(/\d+/g, "_").replace(/\s+/g, " ").trim();
	return `${command}: ${message}`;
}

/**
 * GP3c: the request names an existing single-wire pin or port (its exact name, as a whole word) and no new connection
 * touches a net that pin is on. A note for the user and the model, not a block; paths as Vivado gives them.
 */
export function namedPinNote(request: string | undefined, pins: readonly string[], diff: BdDesignDiff, ja: boolean): string {
	if (!request || !pins.length) return "";
	const touched = new Set([...(diff.newNetPins ?? []).flatMap((l) => [l.driver, ...l.pins, ...l.others]), ...diff.addedNetConnections.flat()].map((r) => r.replace(/^\//, "")));
	const byName = new Map<string, string[]>();
	for (const p of pins) byName.set(p.split("/").pop()!, [...(byName.get(p.split("/").pop()!) ?? []), p]);
	const notes: string[] = [];
	for (const [name, paths] of byName) {
		if (!name || !new RegExp(`(?<![\\w/])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w])`).test(request)) continue;
		if (paths.some((p) => touched.has(p.replace(/^\//, "")))) continue;
		const list = `${paths.slice(0, 3).join(", ")}${paths.length > 3 ? ` (+${paths.length - 3})` : ""}`;
		notes.push(ja ? `依頼には \`${name}\` がありますが、この変更は ${list} を接続していません。` : `Your request mentions \`${name}\`; this change does not connect ${list}.`);
	}
	return notes.join("\n");
}

/** GP2a: a failed trial; its last error is the first line, and the line of the error that named the kind when that is another line. */
export function bdTrialFailed(kind: string, text: string): import("../types.ts").BdTrial {
	const lines = text.split("\n");
	const code = /: ([A-Za-z]+ \d+-\d+)$/.exec(kind)?.[1];
	const real = code ? lines.find((l) => l.includes(`[${code}]`))?.trim() : undefined;
	return { failed: true, kind, last: real && !lines[0]!.includes(real) ? `${lines[0]!.trim()} ${real}` : lines[0]!.trim() };
}

/** AB_NOPROP from set_property: a setting the block does not have, which Vivado only warns about and does not set. */
export function propertyText(text: string, ja: boolean): string {
	return text.replace(/AB_NOPROP (\S+) \| (\S+) \| ?(\S*)/, (_m, name: string, obj: string, alt: string) => ja
		? `set_property ${name} は効果がありません: ${obj} にはこの名前の設定がないため、Vivado は何も設定しませんでした。${alt ? `${alt} を使ってください。` : "IP の設定は ip_params で一覧できます。"}`
		: `set_property ${name} had no effect: ${obj} has no setting of that name, so Vivado set nothing. ${alt ? `Use ${alt}.` : "ip_params lists the settings of an IP."}`);
}

/** The Syntax lines and first example of a command's own Vivado help (its -help text), for an error about its options. */
export function vivadoUsage(help: string): { syntax: string; example?: string } | undefined {
	const lines = help.split(/\r?\n/);
	const section = (name: string) => {
		const start = lines.findIndex((l) => l.trim() === `${name}:`);
		if (start < 0) return [];
		const end = lines.findIndex((l, i) => i > start && /^[A-Z][\w ]*:\s*$/.test(l));
		return lines.slice(start + 1, end < 0 ? undefined : end);
	};
	const syntax = section("Syntax").map((l) => l.trim()).filter(Boolean).join(" ").replace(/\s+/g, " ");
	if (!syntax) return undefined;
	const example: string[] = [];
	for (const line of section("Examples")) {
		const code = /^\s{3,}(\S.*)$/.exec(line)?.[1];
		if (code) example.push(code.trim());
		else if (example.length) break;
	}
	return { syntax: syntax.slice(0, 300), ...(example.length ? { example: example.join(" ").replace(/\\\s*/g, "").replace(/\s+/g, " ").trim().slice(0, 300) } : {}) };
}
const folderName = (t: Target) => `${t.xpr.replace(/\.xpr$/i, "")}-${t.name}`.replace(/[^\w.-]+/g, "_");

/* ------------------------------------------------------------------ bd_info */

export const bdInfo: ToolSpec = {
	name: "bd_info",
	summary: "Read a Vivado block design without changing it: blocks, AXI4-Stream connections, clocks, resets and existing debug cores (ILA, VIO).",
	args: [
		{ name: "project", type: "string", required: false, help: "the .xpr path when the folder has several Vivado projects" },
		{ name: "design", type: "string", required: false, help: "the .bd path when the project has several block designs" },
	],
	async run(args, ctx) {
		const ja = ctx.ja === true;
		const resolved = await resolveTarget(ctx, args, "bd_info");
		if (!resolved.ok) return { ok: false, text: resolved.text };
		const { target } = resolved;
		const vivado = findVivado((ctx as { vivadoRoot?: string }).vivadoRoot);
		if (!vivado) return { ok: false, text: VIVADO_NOT_FOUND };
		const relDir = `${REPORT_DIR}/${folderName(target)}`;
		const dir = path.join(ctx.workspace, relDir);
		await mkdir(dir, { recursive: true });
		let run: Awaited<ReturnType<typeof runVivado>> | undefined;
		let log = `${relDir}/bd_info.log`;
		const shared = sharedVivado(ctx);
		if (shared) {
			await rm(path.join(dir, "reports", "bd_info.txt"), { force: true });
			try { run = await shared.info(sharedCall(ctx, vivado, target, dir), `${LIST_LIMIT_OFF}\ncd ${tclPath(dir)}\n${BD_INFO_TCL}\n`); }
			catch (error) { return { ok: false, text: String((error as Error).message) }; }
			if (run) log = SESSION_LOG;
		}
		if (!run) {
		// Vivado may rewrite generated files even when a project is opened read-only, so bd_info reads a disposable copy.
		let copy: Awaited<ReturnType<typeof projectCopy>>;
		try { copy = await projectCopy(ctx.workspace, target); } catch (error) { return { ok: false, text: `${ja ? "プロジェクトのコピーを作れませんでした" : "Could not copy the project"}: ${(error as Error).message}` }; }
		try {
			const script = [LIST_LIMIT_OFF, `open_project -read_only ${tclPath(copy.xpr)}`, `open_bd_design ${tclPath(copy.bd)}`, BD_INFO_TCL, "close_project", "exit", ""].join("\n");
			await writeFile(path.join(dir, "bd_info.tcl"), script);
			await rm(path.join(dir, "reports", "bd_info.txt"), { force: true });
			run = await runVivado(vivado, ["-mode", "batch", "-nojournal", "-log", path.join(dir, "bd_info.log"), "-source", path.join(dir, "bd_info.tcl")], dir, SECONDS * 1000, ctx.signal);
		} catch (error) { return { ok: false, text: String((error as Error).message) }; }
		finally { await copy.dispose().catch(() => undefined); }
		}
		let report = await readFile(path.join(dir, "reports", "bd_info.txt"), "utf8").catch(() => "");
		// SE3: the stream groups go before the per-net list, so a long list is what the size limit cuts first.
		const groups = streamGroups(await readFile(path.join(dir, "reports", "bd_streams.txt"), "utf8").catch(() => ""), ja);
		if (groups && report.trim()) {
			const at = report.indexOf("== AXI4-Stream nets");
			report = at >= 0 ? `${report.slice(0, at)}${groups}\n${report.slice(at)}` : `${report.trimEnd()}\n${groups}\n`;
			await writeFile(path.join(dir, "reports", "bd_info.txt"), report);
		}
		if (run.spawnError || run.timedOut || run.code !== 0 || !report.trim()) {
			const why = run.spawnError ?? (run.timedOut ? `timed out after ${SECONDS} s` : `exit code ${run.code}`);
			return { ok: false, text: [ja ? `bd_info は ${target.bd} を読めませんでした (${why})。` : `bd_info could not read ${target.bd} (${why}).`, ...errorLines(run.output), `${ja ? "ログ" : "Log"}: ${log}`].join("\n") };
		}
		const shown = report.length > MAX_REPORT_CHARS ? `${report.slice(0, MAX_REPORT_CHARS)}\n(${ja ? "以下省略" : "trimmed"})` : report.trimEnd();
		return { ok: true, text: `${ja ? `${target.xpr} のブロックデザイン ${target.bd}（コピーから読みました。プロジェクト自体は開いていません）:` : `Block design ${target.bd} of ${target.xpr} (read from a copy; the project was not opened):`}\n${shown}\n${ja ? "保存先" : "Saved"}: ${relDir}/reports/bd_info.txt` };
	},
};

/* ----------------------------------------------------------------- bd_apply */

/**
 * The change runs in a safe interpreter inside Vivado that has plain control flow and, as aliases, only the allowed
 * block design commands. Names cross the interpreter boundary as text, so each object those commands return is
 * remembered with the command that finds it, and remembered names are turned back into objects. set_property and
 * delete_bd_objs take only block design objects.
 */
export const SAFE_BD_TCL = String.raw`set ::_ab_kind [dict create]
set ::_ab_new {}
proc _ab_record {getter objs} { foreach o $objs { dict set ::_ab_kind $o $getter }; return $objs }
proc _ab_objects {arg} {
  if {[catch {llength $arg} n] || $n == 0} { return [list 0 $arg] }
  set out {}
  foreach item $arg {
    if {![dict exists $::_ab_kind $item]} { return [list 0 $arg] }
    set o [[dict get $::_ab_kind $item] -quiet $item]
    if {[llength $o] != 1} { return [list 0 $arg] }
    lappend out $o
  }
  return [list 1 $out]
}
proc _ab_convert {argv} { set out {}; foreach a $argv { lassign [_ab_objects $a] isobj v; lappend out $v }; return $out }
proc _ab_bd_only {what objs} {
  foreach o $objs { if {![string match bd_* [get_property -quiet CLASS $o]]} { error "$what takes only block design objects, not \"$o\"" } }
}
proc _ab_get {getter args} {
  set r [$getter {*}[_ab_convert $args]]
  if {![llength $r] && [llength $args] == 1 && ($getter eq "get_bd_pins" || $getter eq "get_bd_intf_pins")} {
    set name [lindex $args 0]
    if {[llength $name] == 1 && ![string match -* $name] && ![regexp {[*?]} $name]} { _ab_not_found $getter $name }
  }
  return [_ab_record $getter $r]
}
proc _ab_tails {objs} { set out {}; foreach o $objs { lappend out [file tail $o] }; return [join [lrange [lsort $out] 0 59] ,] }
${SINGLE_WIRE_TCL}
proc _ab_not_found {getter name} {
  set full [expr {[string match /* $name] ? $name : "/$name"}]
  set cell [file dirname $full]
  if {$cell eq "/"} { set i [get_bd_intf_ports -quiet]; error "AB_NOTFOUND $getter $full | / | [_ab_tails [_ab_single [get_bd_ports -quiet] $i]] | [_ab_tails $i]" }
  set c [get_bd_cells -quiet $cell]
  if {[llength $c] == 1} { set i [get_bd_intf_pins -quiet -of_objects $c]; error "AB_NOTFOUND $getter $full | $cell | [_ab_tails [_ab_single [get_bd_pins -quiet -of_objects $c] $i]] | [_ab_tails $i]" }
  set parent [string trimright [file dirname $cell] /]
  error "AB_NOCELL $getter $full | $cell | [_ab_tails [get_bd_cells -quiet $parent/*]]"
}
proc _ab_create_bd_cell {args} { set c [create_bd_cell {*}[_ab_convert $args]]; lappend ::_ab_new $c; return [_ab_record get_bd_cells $c] }
# Input pins and interface pins of the blocks this change created that are still not connected (validation may not ask for them).
proc _ab_unconnected {} {
  set open {}
  foreach c $::_ab_new {
    set c [get_bd_cells -quiet $c]
    if {[llength $c] != 1} continue
    set i [get_bd_intf_pins -quiet -of_objects $c]
    foreach p [_ab_single [get_bd_pins -quiet -of_objects $c -filter {DIR == I}] $i] { if {![llength [get_bd_nets -quiet -of_objects $p]]} { lappend open $p } }
    foreach p $i { if {![llength [get_bd_intf_nets -quiet -of_objects $p]]} { lappend open $p } }
  }
  return [join [lrange $open 0 29] ,]
}
# connect_bd_net joins single wires and connect_bd_intf_net whole buses: a pin of the other kind is named, not passed on.
proc _ab_kind {o} {
  set c [get_property -quiet CLASS $o]
  if {$c ne ""} { return $c }
  if {[llength [get_bd_intf_pins -quiet $o]] || [llength [get_bd_intf_ports -quiet $o]]} { return bd_intf_pin }
  if {[llength [get_bd_pins -quiet $o]] || [llength [get_bd_ports -quiet $o]]} { return bd_pin }
  return ""
}
proc _ab_connect {cmd args} {
  set argv [_ab_convert $args]
  set skip 0; set out {}
  foreach a $argv {
    if {$skip} { set skip 0; lappend out $a; continue }
    if {[string match -* $a]} { if {$a in {-net -intf_net -boundary_type}} { set skip 1 }; lappend out $a; continue }
    set objs {}; set joined 0
    foreach o $a {
      set k [_ab_kind $o]
      if {$cmd eq "connect_bd_net" && $k in {bd_intf_pin bd_intf_port}} { error "AB_KIND connect_bd_net intf $o" }
      if {$cmd eq "connect_bd_intf_net" && $k in {bd_pin bd_port}} { error "AB_KIND connect_bd_intf_net pin $o" }
      # A net given as an object, which Vivado refuses (BD 41-701): a pin or port already on it joins the same net.
      if {$k eq ($cmd eq "connect_bd_net" ? "bd_net" : "bd_intf_net")} {
        set on [expr {$cmd eq "connect_bd_net" ? [concat [get_bd_pins -quiet -of_objects $o] [get_bd_ports -quiet -of_objects $o]] : [concat [get_bd_intf_pins -quiet -of_objects $o] [get_bd_intf_ports -quiet -of_objects $o]]}]
        if {[llength $on]} { set o [lindex $on 0]; set joined 1 }
      }
      lappend objs $o
    }
    lappend out [expr {$joined ? $objs : $a}]
  }
  return [$cmd {*}$out]
}
proc _ab_set_property {args} {
  set argv [_ab_convert $args]
  lassign [_ab_objects [lindex $args end]] isobj objs
  if {!$isobj} { error "set_property takes block design objects from get_bd_* or create_bd_cell as its last argument" }
  _ab_bd_only set_property $objs
  set r [set_property {*}$argv]
  _ab_names_exist $args $objs
  return $r
}
# GP1b: Vivado only warns about a setting a block does not have (C_X without CONFIG., an invented name) and sets
# nothing, so the change would validate without it. Each name set must exist on each object, ignoring case.
proc _ab_names_exist {argv objs} {
  set names {}; set plain {}
  for {set i 0} {$i < [llength $argv] - 1} {incr i} {
    set a [lindex $argv $i]
    if {$a eq "-dict"} { incr i; foreach {k v} [lindex $argv $i] { lappend names $k }; continue }
    if {[string match -* $a]} continue
    lappend plain $a
  }
  if {[llength $plain]} { lappend names [lindex $plain 0] }
  foreach o $objs {
    if {[catch {list_property $o} props]} continue
    foreach n $names {
      if {[string equal -nocase $n NAME] || [lsearch -nocase -exact $props $n] >= 0} continue
      set alt [expr {![string match -nocase config.* $n] && [lsearch -nocase -exact $props CONFIG.$n] >= 0 ? "CONFIG.$n" : ""}]
      error "AB_NOPROP $n | $o | $alt"
    }
  }
}
proc _ab_delete_bd_objs {args} {
  set argv [_ab_convert $args]
  foreach a $argv { _ab_bd_only delete_bd_objs $a }
  return [delete_bd_objs {*}$argv]
}
proc _ab_puts {args} { puts [lindex $args end] }
proc _ab_safe_interp {} {
  set s [interp create -safe]
  set keep {if for foreach while break continue set unset incr expr list lindex llength lappend lrange lsearch lsort lreplace linsert concat join split string format append regexp regsub dict return catch error proc}
  foreach c [$s eval {info commands}] { if {[lsearch -exact $keep $c] < 0} { interp hide $s $c } }
  foreach g {get_bd_cells get_bd_pins get_bd_intf_pins get_bd_nets get_bd_intf_nets get_bd_ports get_bd_intf_ports get_bd_addr_segs get_bd_addr_spaces} { interp alias $s $g {} _ab_get $g }
  foreach c {connect_bd_net connect_bd_intf_net} { interp alias $s $c {} _ab_connect $c }
  interp alias $s create_bd_cell {} _ab_create_bd_cell
  interp alias $s set_property {} _ab_set_property
  interp alias $s delete_bd_objs {} _ab_delete_bd_objs
  interp alias $s puts {} _ab_puts
  return $s
}`;

/** Commands refused before Vivado starts; the safe interpreter refuses them (and anything else not allowed) again at run time. */
const REFUSED = ["exec", "open", "file", "source", "cd", "socket", "load", "eval", "uplevel", "interp", "namespace", "rename", "subst", "after", "vwait", "trace", "package", "glob", "pwd", "exit"];

/** Refused command words at a command position (script start, after a newline, `;`, `[` or `{`). Conservative: may refuse a data word there. */
export function refusedBdCommands(tcl: string): string[] {
	const found = new Set<string>();
	for (const m of tcl.matchAll(/(?:^|[\n;[{])\s*((?:::)?[A-Za-z_][\w:]*)(?![\w:}])/g)) {
		const word = m[1]!.replace(/^::/, "");
		if (REFUSED.includes(word)) found.add(word);
	}
	return [...found];
}

/**
 * The Vivado script for one application of the change: copy (save, close, reopen to read back) or project (save).
 * session: the copy is already open in the session's shared Vivado, so the script neither opens nor closes the
 * project and ends with return instead of exit.
 */
function applyScript(o: { xpr: string; bd: string; change: string; before: string; after: string; reopen: boolean; session?: boolean; edit?: boolean }): string {
	const end = (code: number) => o.session ? "interp delete $_ab_s; return" : code === 0 ? "exit 0" : `close_project; exit ${code}`;
	return [
		"puts AB_STEP_open",
		LIST_LIMIT_OFF,
		...(o.session ? [] : [`open_project ${tclPath(o.xpr)}`, `open_bd_design ${tclPath(o.bd)}`]),
		`write_bd_tcl -force ${tclPath(o.before)}`,
		SAFE_BD_TCL,
		`set _ab_f [open ${tclPath(o.change)} r]; set _ab_text [read $_ab_f]; close $_ab_f`,
		...(o.edit ? [EDIT_TCL] : []),
		"set _ab_s [_ab_safe_interp]",
		// SE4: bd_edit's list goes through the app's own procedure; bd_apply's Tcl never gets it.
		...(o.edit ? ["interp alias $_ab_s _ed_run {} _ed_run"] : []),
		// GP3c: the design's single-wire pins and ports before the change, for a pin the request names.
		"if {![catch {_ab_single [concat [get_bd_pins -hierarchical -quiet] [get_bd_ports -quiet]] [concat [get_bd_intf_pins -hierarchical -quiet] [get_bd_intf_ports -quiet]]} _ab_p]} { puts \"AB_PINS [join $_ab_p ,]\" }",
		"puts AB_STEP_change",
		"if {[$_ab_s eval [list catch $_ab_text _ab_e _ab_o]]} {",
		"  puts \"AB_ERROR change line [$_ab_s eval {dict get $_ab_o -errorline}]: [string map {\\n { }} [$_ab_s eval {set _ab_e}]]\"",
		// An error about a command's options: print that command's own Vivado help (Syntax and Examples are passed on).
		"  set _ab_msg [$_ab_s eval {set _ab_e}]",
		"  set _ab_line [lindex [split $_ab_text \\n] [expr {[$_ab_s eval {dict get $_ab_o -errorline}] - 1}]]",
		"  if {![regexp {please type '(\\S+) -help'} $_ab_msg -> _ab_cmd]} { set _ab_cmd [lindex [regexp -inline {(?:create_bd_cell|set_property|connect_bd_intf_net|connect_bd_net|delete_bd_objs|get_bd_\\w+)} $_ab_line] 0] }",
		"  if {[regexp {^(?:create_bd_cell|set_property|connect_bd_intf_net|connect_bd_net|delete_bd_objs|get_bd_\\w+)$} $_ab_cmd] && [regexp -nocase {option|wrong # args|missing value} $_ab_msg]} { puts AB_HELP_BEGIN; catch {$_ab_cmd -help} _ab_h; puts $_ab_h; puts AB_HELP_END }",
		`  ${end(2)}`,
		"}",
		"puts AB_STEP_validate",
		`if {[catch {validate_bd_design} _ab_v]} { puts "AB_ERROR validate: [string map {\\n { }} $_ab_v]"; ${end(3)} }`,
		"if {![catch {_ab_unconnected} _ab_u]} { puts \"AB_UNCONNECTED $_ab_u\" }",
		"puts AB_STEP_save",
		"save_bd_design",
		...(!o.reopen ? [] : o.session
			? ["close_bd_design [current_bd_design]", "puts AB_STEP_reopen", `open_bd_design ${tclPath(o.bd)}`]
			: ["close_project", "puts AB_STEP_reopen", `open_project -read_only ${tclPath(o.xpr)}`, `open_bd_design ${tclPath(o.bd)}`]),
		`write_bd_tcl -force ${tclPath(o.after)}`,
		...(o.session ? [] : ["close_project"]),
		"puts AB_DONE",
		end(0),
		"",
	].join("\n");
}

interface Applied { ok: true; diff: BdDesignDiff; blocks: [number, number]; unconnected?: string[]; warnings?: string[]; pins?: string[]; hints?: string[]; sets?: string[] }
/** The commands the safe interpreter offers besides plain control flow (kept in step with SAFE_BD_TCL's aliases). */
const BD_COMMANDS = "create_bd_cell, set_property, connect_bd_net, connect_bd_intf_net, delete_bd_objs, get_bd_cells, get_bd_pins, get_bd_intf_pins, get_bd_nets, get_bd_intf_nets, get_bd_ports, get_bd_intf_ports, get_bd_addr_segs, get_bd_addr_spaces, puts";

interface NotApplied { ok: false; stage: "change" | "validate" | "run"; text: string; usage?: { command: string; syntax: string; example?: string }; edit?: string[]; hints?: string[] }

type Captured = Awaited<ReturnType<typeof runVivado>>;

async function applyOnce(vivado: string, dir: string, o: { xpr: string; bd: string; tcl: string; reopen: boolean; edit?: boolean }, signal?: AbortSignal, shared?: { vivado: BdVivado; call: BdCall }): Promise<Applied | NotApplied | undefined> {
	await mkdir(dir, { recursive: true });
	const files = { change: path.join(dir, "change.tcl"), before: path.join(dir, "before.tcl"), after: path.join(dir, "after.tcl"), script: path.join(dir, "apply.tcl") };
	await writeFile(files.change, o.tcl);
	await Promise.all([files.before, files.after].map((f) => rm(f, { force: true })));
	const log = path.join(dir, "apply.log");
	let run: Captured | undefined;
	if (shared) {
		run = await shared.vivado.trial({ ...shared.call, dir }, (copy: ProjectCopy) => applyScript({ xpr: copy.xpr, bd: copy.bd, change: files.change, before: files.before, after: files.after, reopen: true, session: true, edit: o.edit }));
		// undefined: the shared Vivado could not run it; the caller makes its own copy for a one-shot run.
		if (!run) return undefined;
		await writeFile(log, run.output).catch(() => undefined);
	} else {
		await writeFile(files.script, applyScript({ xpr: o.xpr, bd: o.bd, change: files.change, before: files.before, after: files.after, reopen: o.reopen, edit: o.edit }));
		run = await runVivado(vivado, ["-mode", "batch", "-nojournal", "-log", log, "-source", files.script], dir, SECONDS * 1000, signal);
	}
	const change = /^AB_ERROR change (line \d+: .*)$/m.exec(run.output)?.[1];
	if (change) {
		const help = /^AB_HELP_BEGIN\s*$([\s\S]*?)^AB_HELP_END\s*$/m.exec(run.output)?.[1] ?? "";
		const command = help.trim().split(/\s/)[0] ?? "";
		const usage = command ? vivadoUsage(help) : undefined;
		// The help text is not an error; keep its lines out of the error list.
		const output = run.output.replace(/^AB_HELP_BEGIN\s*$[\s\S]*?^AB_HELP_END\s*$/m, "");
		const edit = [...run.output.matchAll(/^AB_EDIT\t(.*)$/gm)].map((m) => m[1]!.trimEnd());
		return { ok: false, stage: "change", text: [change, ...errorLines(output).filter((l) => !change.includes(l.trim()))].join("\n"), ...(usage ? { usage: { command, ...usage } } : {}), ...(edit.length ? { edit } : {}) };
	}
	const hints = [...run.output.matchAll(/^AB_EDIT_HINT\t(.*)$/gm)].map((m) => m[1]!.trimEnd());
	const sets = [...run.output.matchAll(/^AB_EDIT_SET\t(.*)$/gm)].map((m) => m[1]!.trimEnd());
	const validate = /^AB_ERROR validate: (.*)$/m.exec(run.output)?.[1];
	if (validate) return { ok: false, stage: "validate", text: [validate, ...errorLines(run.output)].join("\n"), ...(hints.length ? { hints } : {}) };
	const done = /^AB_DONE\s*$/m.test(run.output);
	const [before, after] = await Promise.all([readFile(files.before, "utf8").catch(() => ""), readFile(files.after, "utf8").catch(() => "")]);
	if (run.spawnError || run.timedOut || run.code !== 0 || !done || !before || !after) {
		const why = run.spawnError ?? (run.timedOut ? `timed out after ${SECONDS} s` : !done ? `stopped before the end (exit code ${run.code})` : `exit code ${run.code}`);
		return { ok: false, stage: "run", text: [why, ...errorLines(run.output)].join("\n") };
	}
	const count = (tcl: string) => Object.keys(checkBlockDesignTcl(tcl).cells).filter((c) => !c.replace(/^\//, "").includes("/")).length;
	const open = /^AB_UNCONNECTED (.*)$/m.exec(run.output)?.[1]?.trim();
	const pins = /^AB_PINS (.*)$/m.exec(run.output)?.[1]?.trim();
	// GP1b: Vivado's CRITICAL WARNING lines of the change and its validation (not of opening, saving or reading back).
	const step = run.output.search(/^AB_STEP_change\s*$/m);
	const saved = run.output.search(/^AB_STEP_save\s*$/m);
	const warnings = step < 0 ? [] : errorLines(run.output.slice(step, saved > step ? saved : undefined)).filter((l) => l.startsWith("CRITICAL WARNING:"));
	return { ok: true, ...(hints.length ? { hints } : {}), diff: diffBlockDesigns(before, after), blocks: [count(before), count(after)], ...(open ? { unconnected: open.split(",") } : {}), ...(warnings.length ? { warnings } : {}), ...(pins ? { pins: pins.split(",") } : {}), ...(sets.length ? { sets } : {}) };
}

const GENERATED = /\.(?:runs|cache|sim|hw|ip_user_files)$/i;

const COPY_PREFIX = "agentbench-bd-";
/** Each copy names the process that made it, so a later start can tell a copy left by a stopped app from one in use. */
const COPY_OWNER = ".agentbench-owner";
const DAY_MS = 24 * 60 * 60 * 1000;
let swept: Promise<string[]> | undefined;
/** Changes whose unconnected pins were already sent back to the model: the same Tcl again goes to the user. */
const openPinsReported = new Set<string>();

function processAlive(pid: number): boolean {
	try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}

/**
 * Deletes project copies a stopped app left in the temp folder (a hard stop skips the exit cleanup): copies whose
 * owner process is gone, and copies from before owners were recorded once they are a day old. Returns what it deleted.
 */
export async function sweepStaleCopies(dir = os.tmpdir(), now = Date.now()): Promise<string[]> {
	const removed: string[] = [];
	for (const name of await readdir(dir).catch(() => [] as string[])) {
		if (!name.startsWith(COPY_PREFIX)) continue;
		const root = path.join(dir, name);
		const owner = Number((await readFile(path.join(root, COPY_OWNER), "utf8").catch(() => "")).trim());
		let stale: boolean;
		if (Number.isInteger(owner) && owner > 0) stale = owner !== process.pid && !processAlive(owner);
		else {
			const info = await stat(root).catch(() => undefined);
			stale = Boolean(info?.isDirectory()) && now - info!.mtimeMs > DAY_MS;
		}
		if (!stale) continue;
		await rm(root, { recursive: true, force: true }).then(() => removed.push(root), () => undefined);
	}
	return removed;
}

/** A disposable copy of the project: its folder without generated runs, plus files it lists from elsewhere in the workspace. */
async function projectCopy(workspace: string, target: Target): Promise<{ root: string; xpr: string; bd: string; dispose: () => Promise<void> }> {
	const ws = path.resolve(workspace);
	const xprAbs = path.join(ws, target.xpr);
	const xprDir = path.dirname(xprAbs);
	const facts = await collectProjectFacts(ws, { xpr: target.xpr });
	const outside = facts.filesets.flatMap((s) => s.files.filter((f) => f.exists).map((f) => path.resolve(xprDir, f.path)))
		.filter((abs) => !abs.startsWith(xprDir + path.sep) && abs.startsWith(ws + path.sep));
	let base = xprDir;
	for (const abs of outside) while (!abs.startsWith(base + path.sep)) base = path.dirname(base);
	// Once per process: clear copies a stopped app left behind (never this process's own).
	swept ??= sweepStaleCopies().catch(() => []);
	const root = await mkdtemp(path.join(os.tmpdir(), COPY_PREFIX));
	await writeFile(path.join(root, COPY_OWNER), String(process.pid));
	const map = (abs: string) => path.join(root, path.relative(base, abs));
	await cp(xprDir, map(xprDir), { recursive: true, filter: (src) => !(GENERATED.test(path.basename(src)) || path.basename(src) === ".Xil") });
	for (const abs of outside) { await mkdir(path.dirname(map(abs)), { recursive: true }); await cp(abs, map(abs), { recursive: true }); }
	const copyXpr = map(xprAbs);
	const xprText = await readFile(copyXpr, "utf8");
	const slash = (p: string) => p.replace(/\\/g, "/");
	await writeFile(copyXpr, xprText.split(slash(xprDir)).join(slash(map(xprDir))).split(xprDir).join(map(xprDir)));
	return { root, xpr: copyXpr, bd: map(path.join(ws, target.bd)), dispose: () => rm(root, { recursive: true, force: true }) };
}

/**
 * SE4b: address segments a new block needs and that have no address. Vivado's validation passes and says so only in a
 * CRITICAL WARNING BD 41-1356 ("Slave segment <seg> is not assigned into address space <space>"); a segment counts when its block or the address
 * space's block is new. A design with such a segment is never called finished.
 */
export function missingAddresses(warnings: readonly string[], addedCells: readonly string[]): string[] {
	const added = addedCells.map((c) => `/${c.replace(/^\//, "")}/`);
	const isNew = (p: string) => added.some((c) => p.startsWith(c));
	const out: string[] = [];
	for (const w of warnings) {
		// Vivado 2025.2 prints "Slave segment <seg> is not assigned into address space <space>" (BD 41-1356); the older wording too.
		const m = /(?:Address block|Slave segment) <([^>]+)> is not (?:mapped|assigned) into (?:address space )?<([^>]+)>/i.exec(w);
		if (m && (isNew(m[1]!) || isNew(m[2]!))) out.push(`${m[1]} → ${m[2]}`);
	}
	return [...new Set(out)];
}
const missingLine = (missing: readonly string[], ja: boolean) => ja
	? `未完了: アドレスがありません: ${missing.join("、")}`
	: `Not finished: no address for ${missing.join(", ")}`;

function diffText(applied: Applied, ja: boolean): string {
	const [b, a] = applied.blocks;
	const open = applied.unconnected?.length ? `\n${ja ? "新しいブロックで未接続のピン" : "Left unconnected on new blocks"}: ${applied.unconnected.join(", ")}` : "";
	const warned = (applied.warnings ?? []).map((w) => `\n${ja ? "Vivado の警告" : "Vivado warned"}: ${w}`).join("");
	const missing = missingAddresses(applied.warnings ?? [], applied.diff.addedCells);
	return `${ja ? "ブロック数" : "Blocks"}: ${b} → ${a}\n${formatBlockDesignChanges(applied.diff, ja)}${open}${missing.length ? `\n${missingLine(missing, ja)}` : ""}${warned}`;
}

/** The backup keeps the project file under another name, so it is not found as a second Vivado project. */
const backupXprName = (xprAbs: string) => `${path.basename(xprAbs)}.backup`;

async function restore(backup: string, bdDir: string, xprAbs: string): Promise<void> {
	await rm(bdDir, { recursive: true, force: true });
	await cp(path.join(backup, "design"), bdDir, { recursive: true });
	await cp(path.join(backup, backupXprName(xprAbs)), xprAbs);
}

/** What a change tool hands to the shared steps: the Tcl to run, and for bd_edit the list it was made from. */
export interface BlockDesignChange {
	tool: "bd_apply" | "bd_edit";
	tcl: string;
	/** SE4: the model's list; its Tcl is the app's own and gets the list commands, which bd_apply's Tcl never gets. */
	list?: string;
	/** SE4: a failed list check, in the session's language, and its kind for the stop rule; undefined to use bd_apply's. */
	listFailure?: (trial: NotApplied, ja: boolean) => { kind: string; text: string } | undefined;
	/** SE4: the open clock and reset pins of new blocks, with the ones the connected streams use. */
	openHint?: (hints: string[], ja: boolean) => string;
	/**
	 * SE4b: run once the project is known: the final Tcl, notes for the card and the result, and whether it must run on
	 * a fresh copy (a list that adds a file changes the project's file list, which the shared Vivado's copy would keep).
	 */
	prepare?: (target: { xpr: string; bd: string }, ja: boolean) => Promise<{ ok: true; tcl: string; notes: string[]; oneShot: boolean } | { ok: false; kind: string; text: string }>;
}

/**
 * The steps shared by bd_apply and bd_edit after their own checks: the trial on a disposable copy, validation, the
 * difference, open pins sent back once, the card that always asks, the hash check, the backup, the same Tcl on the
 * project and its read-back, and the restore on failure.
 */
export async function applyBlockDesignChange(args: Record<string, unknown>, ctx: ToolContext, change: BlockDesignChange): Promise<ToolOutput> {
	const ja = ctx.ja === true;
	const { tool } = change;
	let { tcl } = change;
	const failed = (kind: string, text: string): ToolOutput => ({ ok: false, text, bdTrial: bdTrialFailed(kind, text) });
	const resolved = await resolveTarget(ctx, args, tool);
	if (!resolved.ok) return { ok: false, text: resolved.text };
	const { target } = resolved;
	let notes: string[] = [];
	let oneShot = false;
	if (change.prepare) {
		const prep = await change.prepare(target, ja);
		if (!prep.ok) return { ...failed(prep.kind, prep.text.split("\n").slice(1).join("\n") || prep.text), text: prep.text };
		({ tcl, notes, oneShot } = prep);
	}
	const noted = (text: string) => notes.length ? `${text}\n${notes.join("\n")}` : text;
	const vivado = findVivado((ctx as { vivadoRoot?: string }).vivadoRoot);
	if (!vivado) return { ok: false, text: VIVADO_NOT_FOUND };
	const ws = path.resolve(ctx.workspace);
	const bdAbs = path.join(ws, target.bd);
	const xprAbs = path.join(ws, target.xpr);
	const stamp = new Date().toISOString().replace(/[:.]/g, "-");
	const relDir = `${REPORT_DIR}/${folderName(target)}/${stamp}`;
	const runDir = path.join(ws, relDir);

	// 1. The disposable copy.
	const originalHash = await sha(bdAbs);
	let trial: Applied | NotApplied | undefined;
	const shared = oneShot ? undefined : sharedVivado(ctx);
	if (shared) {
		// The shared Vivado has the copy open already; the trial changes it and it is put back before the next call.
		try { trial = await applyOnce(vivado, path.join(runDir, "copy"), { xpr: "", bd: "", tcl, reopen: true, edit: change.list !== undefined }, ctx.signal, { vivado: shared, call: sharedCall(ctx, vivado, target, runDir) }); }
		catch (error) { trial = { ok: false, stage: "run", text: (error as Error).message }; }
	}
	if (!trial) {
	let copy: Awaited<ReturnType<typeof projectCopy>>;
	try { copy = await projectCopy(ws, target); } catch (error) { return { ok: false, text: `${ja ? "プロジェクトのコピーを作れませんでした" : "Could not copy the project"}: ${(error as Error).message}` }; }
	try { trial = await applyOnce(vivado, path.join(runDir, "copy"), { xpr: copy.xpr, bd: copy.bd, tcl, reopen: true, edit: change.list !== undefined }, ctx.signal); }
	catch (error) { trial = { ok: false, stage: "run", text: (error as Error).message }; }
	finally { await copy.dispose().catch(() => undefined); }
	}
	if (!trial) trial = { ok: false, stage: "run", text: "Vivado did not run" };
	const untouched = ja ? "プロジェクトには触れていません。" : "The project was not touched.";
	if (!trial.ok) {
		// A live run took a failed list as half done and sent only its connects: say that nothing of it is kept.
		const resend = change.list === undefined ? "" : `\n${ja ? "このリストからは何も残っていません。直したリスト全体 (add の行も) をもう一度送ってください。" : "Nothing from this list was kept: send the whole list again, add lines included, with the fix."}`;
		// SE4: the list's own problems, every one of them, in the session's language.
		const listed = change.listFailure?.(trial, ja);
		// The stop rule's "last error" is the first problem, not the heading.
		if (listed) return { ...failed(listed.kind, listed.text.split("\n").slice(1).join("\n")), text: `${listed.text}${resend}\n${untouched} ${ja ? "ログ" : "Log"}: ${relDir}/copy/apply.log` };
		const isList = change.list !== undefined;
		const what = trial.stage === "change" ? (isList ? (ja ? "コピーでリストが失敗しました" : "The list failed on a copy") : ja ? "コピーで Tcl が失敗しました" : "The Tcl failed on a copy") : trial.stage === "validate" ? (ja ? "コピーで validate_bd_design が失敗しました" : "validate_bd_design failed on a copy") : (ja ? "コピーでの実行が失敗しました" : "The run on a copy failed");
		const unknown = trial.stage === "change" && !isList ? /invalid command name "([^"\n]+)"/.exec(trial.text)?.[1] : undefined;
		const offered = unknown ? (ja ? `\n「${unknown}」は bd_apply では使えません。使えるもの: ${BD_COMMANDS}、通常の Tcl 制御構文。` : `\n"${unknown}" is not available in bd_apply. Available: ${BD_COMMANDS} and plain Tcl control flow.`) : "";
		// The list's Tcl is the app's: hints about Tcl lines would point at code the model did not write.
		const hints = isList ? "" : tclHints(trial.text, tcl, ja);
		// The kind is read from the English text in both languages, so it is the same whatever the reply language.
		const english = propertyText(kindText(lookupText(trial.text, false), false), false);
		const kind = bdFailureKind(`${trial.stage === "validate" ? "validate_bd_design failed" : "failed"}: ${english}`, tcl);
		trial.text = propertyText(kindText(lookupText(trial.text, ja), ja), ja);
		const u = trial.usage;
		const usage = !u ? "" : ja
			? `\nVivado のヘルプによる ${u.command} の書き方: ${u.syntax}${u.example ? `\nVivado のヘルプの例: ${u.example}` : ""}`
			: `\nVivado's help for ${u.command}: ${u.syntax}${u.example ? `\nExample from Vivado's help: ${u.example}` : ""}`;
		// SE4: an open clock fails validation; the list gets the clock and reset its streams use, never connected for it.
		const open = trial.hints?.length && change.openHint ? `\n${ja ? "未接続のクロックとリセット" : "Open clock and reset pins"}:\n${change.openHint(trial.hints, ja)}` : "";
		return { ...failed(kind, `${what}: ${trial.text}`), text: `${what}: ${trial.text}${open}${offered}${hints}${usage}${resend}\n${untouched} ${ja ? "ログ" : "Log"}: ${relDir}/copy/apply.log` };
	}
	// From here the trial validated: every later outcome resets the failure counts.
	const valid = { bdTrial: { failed: false } };
	const what = change.list !== undefined ? (ja ? "リスト" : "The list") : "Tcl";
	if (!trial.diff.hasChanges) return { ...valid, ok: false, text: ja ? `${what}はコピーで実行され検証も通りましたが、ブロックデザインは変わりませんでした。何も適用していません。` : `${what === "Tcl" ? "The Tcl" : what} ran on a copy and validated, but the block design did not change. Nothing was applied.` };
	// GP3c: always on the card (telling only the model fixed 1 of 3 in a sample), and in the result.
	const named = namedPinNote(ctx.request, trial.pins ?? [], trial.diff, ja);
	// Fix 2: what a set line with a * changed, and what it left, on the card and in the result.
	const stars = change.list !== undefined && trial.sets?.length ? starSetsNote(trial.sets, change.list, ja) : "";
	const cardNotes = [named, stars].filter(Boolean).join("\n");
	const difference = noted(`${diffText(trial, ja)}${cardNotes ? `\n${cardNotes}` : ""}`);
	// SE4b: an existing address never moves; such a change is not offered to the user.
	if (trial.diff.movedAddresses?.length) {
		const moved = trial.diff.movedAddresses.map(({ before, after }) => ja
			? `- ${slashed(before.segment)} (${slashed(before.space)}): ${before.offsetHex} -> ${after.offsetHex}、範囲 ${before.rangeHex} -> ${after.rangeHex}`
			: `- ${slashed(before.segment)} in ${slashed(before.space)}: ${before.offsetHex} -> ${after.offsetHex}, range ${before.rangeHex} -> ${after.rangeHex}`);
		return failed("address moved", ja
			? `この変更は既存のアドレスを動かすため、適用せず、ユーザーにも聞いていません。既存のアドレスは動かしてはいけません:\n${moved.join("\n")}\n${untouched}`
			: `This change would move an existing address, so nothing was applied and the user was not asked. An existing address must stay where it is:\n${moved.join("\n")}\n${untouched}`);
	}
	const withNote = (out: ToolOutput): ToolOutput => cardNotes ? { ...out, text: `${out.text}\n${cardNotes}` } : out;

	// Validation does not ask for every input (a reset, for one). Pins left open on the new blocks go back to the
	// model once, before the user is asked; the same Tcl again means they stay open on purpose.
	const openKey = `${ws}\u0000${target.bd}\u0000${tcl.trim()}`;
	if (trial.unconnected?.length && !openPinsReported.has(openKey)) {
		openPinsReported.add(openKey);
		const pins = trial.unconnected.join(", ");
		// SE4: for a list, the open pins with the clock and reset its connected streams use; nothing is connected for it.
		if (change.list !== undefined) {
			const hint = change.openHint?.(trial.hints ?? [], ja) ?? "";
			return withNote({ ...valid, ok: false, text: ja
				? `リストはコピーで実行され検証も通りましたが、まだ何も適用しておらず、ユーザーにも聞いていません。新しいブロックのピンがまだ未接続です: ${pins}。${hint ? `\n${hint}\n` : ""}必要なものに connect の行を加え、リスト全体で bd_edit をもう一度呼んでください。使わない入力は未接続のままでかまいません。すべてこのままでよいなら、同じリストで bd_edit をもう一度呼ぶとユーザーに確認します。`
				: `The list ran on a copy and validated, but nothing was applied and the user has not been asked yet: pins of the new blocks are still unconnected: ${pins}.${hint ? `\n${hint}\n` : " "}Add connect lines for the ones the block needs, then call bd_edit again with the whole list. Inputs meant to stay unused can stay open. If all of them should stay as they are, call bd_edit again with the same list and the user will be asked.` });
		}
		return withNote({ ...valid, ok: false, text: ja
			? `Tcl はコピーで実行され検証も通りましたが、まだ何も適用しておらず、ユーザーにも聞いていません。新しいブロックのピンがまだ未接続です: ${pins}。ブロックに必要なもの (クロック、アクティブ Low のリセット: bd_info にある同じクロックドメインのもの、例えば proc_sys_reset の peripheral_aresetn) を同じ Tcl に加え、変更全体で bd_apply をもう一度呼んでください。使わない入力 (余ったプローブやトリガーなど) は未接続のままでかまいません。数を減らすなら set_property を使います。すべてこのままでよいなら、同じ Tcl で bd_apply をもう一度呼ぶとユーザーに確認します。`
			: `The Tcl ran on a copy and validated, but nothing was applied and the user has not been asked yet: pins of the new blocks are still unconnected: ${pins}. Add the ones the block needs to the same Tcl (its clock, and its active-low reset: the one for the same clock domain in bd_info, such as a proc_sys_reset peripheral_aresetn), then call bd_apply again with the whole change. Inputs meant to stay unused (spare probes, triggers) can stay open, or lower their count with set_property. If all of them should stay as they are, call bd_apply again with the same Tcl and the user will be asked.` });
	}

	// SE4b: a segment a new block needs and that has no address goes back once, like open pins. If it stays, the card,
	// the result and the final answer say the design is not finished.
	const missing = missingAddresses(trial.warnings ?? [], trial.diff.addedCells);
	const addressKey = `address\u0000${openKey}`;
	if (missing.length && !openPinsReported.has(addressKey)) {
		openPinsReported.add(addressKey);
		return withNote({ ...valid, ok: false, text: ja
			? `変更はコピーで実行され検証も通りましたが、まだ何も適用しておらず、ユーザーにも聞いていません。新しいブロックのアドレスセグメントにアドレスがありません: ${missing.join("、")}。アドレスのないブロックには届かないため、Vivado が検証を通しても完了ではありません。アドレスを与える (bd_edit では \`address auto\` の行が、アドレスのないセグメントだけにアドレスを与えます) か、与えない理由を答えに書いてください。同じ変更で ${tool} をもう一度呼ぶと、アドレスがないことを示してユーザーに確認します。`
			: `The change ran on a copy and validated, but nothing was applied and the user has not been asked yet: address segments of the new blocks have no address: ${missing.join(", ")}. A block without an address cannot be reached, so the design is not finished even though Vivado validated it. Give them addresses (in bd_edit, the line \`address auto\` gives addresses only to segments that have none), or say in your answer why they stay without. Calling ${tool} again with the same change asks the user and says the addresses are missing.` });
	}

	// 2. Always ask, whatever the session's approval settings.
	if (!ctx.approveBlockDesign) return { ...valid, ok: false, text: `${ja ? `${tool} にはユーザーの承認が必要ですが、この実行では確認できません。何も適用していません。` : `${tool} needs the user's approval, which this run cannot ask for. Nothing was applied.`}\n${difference}` };
	const accepted = await ctx.approveBlockDesign({ bd: target.bd, xpr: target.xpr, tcl, difference, ...(change.list !== undefined ? { list: change.list, tool } : {}) });
	if (!accepted) return withNote({ ...valid, ok: false, text: ja ? `ユーザーが承認しませんでした。${target.bd} には何も適用していません。同じ変更を繰り返さず、どうしたいかユーザーに聞いてください。` : `The user declined. Nothing was applied to ${target.bd}. Do not repeat the change; ask what they want instead.` });

	// 3. The project: unchanged since the copy, backed up, then the same Tcl.
	if (await sha(bdAbs).catch(() => "") !== originalHash) return { ...valid, ok: false, text: ja ? `${target.bd} はコピーを作った後に変更されたため、適用していません。もう一度 ${tool} を呼んでください。` : `${target.bd} changed after the copy was made, so nothing was applied. Call ${tool} again.` };
	const bdDir = path.dirname(bdAbs);
	const backupRel = `${BACKUP_DIR}/${folderName(target)}-${stamp}`;
	const backup = path.join(ws, backupRel);
	await mkdir(backup, { recursive: true });
	await cp(bdDir, path.join(backup, "design"), { recursive: true });
	await cp(xprAbs, path.join(backup, backupXprName(xprAbs)));
	let real: Applied | NotApplied | undefined;
	try { real = await applyOnce(vivado, runDir, { xpr: xprAbs, bd: bdAbs, tcl, reopen: false, edit: change.list !== undefined }, ctx.signal); }
	catch (error) { real = { ok: false, stage: "run", text: (error as Error).message }; }
	if (!real) real = { ok: false, stage: "run", text: "Vivado did not run" };
	if (!real.ok || !real.diff.hasChanges) {
		await restore(backup, bdDir, xprAbs);
		const why = real.ok ? (ja ? "ブロックデザインが変わりませんでした" : "the block design did not change") : real.text;
		return { ...valid, ok: false, text: ja ? `プロジェクトへの適用が失敗しました (${why})。バックアップ ${backupRel} から ${target.bd} を元に戻しました。` : `Applying to the project failed (${why}). ${target.bd} was restored from the backup ${backupRel}.` };
	}
	const same = formatBlockDesignDiff(real.diff) === formatBlockDesignDiff(trial.diff);
	const realMissing = missingAddresses(real.warnings ?? [], real.diff.addedCells);
	// GP3b: what was saved, for the final answer: the read-back difference without its title, and the pins left open.
	const saved = [
		ja ? `${tool} で ${target.bd} に保存しました (Vivado から読み戻した内容):` : `Saved in ${target.bd} with ${tool}, as read back from Vivado:`,
		...formatBlockDesignChanges(real.diff, ja).split("\n").slice(1),
		...(real.unconnected?.length ? [`${ja ? "新しいブロックで未接続のまま" : "Still unconnected on new blocks"}: ${real.unconnected.join(", ")}`] : []),
		...(realMissing.length ? [missingLine(realMissing, ja)] : []),
	].join("\n");
	return withNote({ ok: true, bdTrial: { failed: false, saved: true }, bdSaved: { bd: target.bd, text: saved, tool }, text: [
		ja ? `ユーザーの承認後、${target.bd} に適用し、検証して保存しました。バックアップ: ${backupRel}` : `Applied to ${target.bd} after the user approved; validated and saved. Backup: ${backupRel}`,
		...(realMissing.length ? [missingLine(realMissing, ja)] : []),
		ja ? "Vivado から読み戻した実際の差分:" : "The difference, read back from Vivado:",
		noted(diffText(real, ja)),
		...(same ? [] : [ja ? "注意: コピーで見た差分と異なります。" : "Note: this differs from the difference seen on the copy."]),
		`${ja ? "ログ" : "Log"}: ${relDir}/apply.log`,
	].join("\n") });
}

/** SE4: the list tool. Its checks and wording are in bd_edit.ts; everything after the Tcl is bd_apply's. */
export const bdEdit: ToolSpec = {
	name: "bd_edit",
	summary: "Change a Vivado block design with a short list (add, set, connect, disconnect): the app writes the Tcl, runs it on a disposable copy, the user sees the list and the difference and is always asked, then it is applied to the project with a backup.",
	args: [
		{ name: "project", type: "string", required: false, help: "the .xpr path when the folder has several Vivado projects" },
		{ name: "design", type: "string", required: false, help: "the .bd path when the project has several block designs" },
	],
	body: { help: "One change per line: `add <IP name> <new block>` (an IP name such as axis_register_slice, or its full VLNV), `set <block> <setting> <value>` (a CONFIG setting, with or without CONFIG.; a * in the setting such as IN*_WIDTH sets each numbered one the block has, so set the count first), `connect <pin> <pin, wire or group path> [more...]` (a wire name stands for its one source; a * path such as mon/SLOT_*_AXIS pairs with the next paths in natural order), `disconnect <pin>`. Also `add module <Verilog module> <new block>` (a module from the open folder), `port in|out <name> [width]` (a new outside pin) and `address auto` (addresses for segments that have none). Write pins as block/pin and outside pins as /name. Lines starting with # are comments. Each list is the whole change and starts from the saved design: a list that failed kept nothing, so send it again whole." },
	async run(args, ctx): Promise<ToolOutput> {
		const ja = ctx.ja === true;
		const list = String(args.content ?? "").trim();
		const parsed = parseEditList(list, ja);
		if (!parsed.ok) return { ok: false, text: parsed.text, bdTrial: bdTrialFailed("bd_edit: list", parsed.text.split("\n").slice(1).join("\n") || parsed.text) };
		return applyBlockDesignChange(args, ctx, {
			tool: "bd_edit", tcl: editTcl(parsed.lines), list,
			prepare: async (target, isJa) => {
				const xprAbs = path.join(path.resolve(ctx.workspace), target.xpr);
				const facts = parsed.lines.some((l) => l.kind === "module") ? await collectProjectFacts(ctx.workspace, { xpr: target.xpr }).catch(() => undefined) : undefined;
				const projectFiles = (facts?.filesets ?? []).flatMap((f) => f.files.map((x) => path.resolve(path.dirname(xprAbs), x.path)));
				const modules = await resolveModules(parsed.lines, ctx.workspace, projectFiles, isJa);
				if (!modules.ok) return { ok: false, kind: "bd_edit: module", text: modules.text };
				return { ok: true, tcl: editTcl(modules.lines), notes: editNotes(modules.lines, modules.added, isJa), oneShot: modules.added.length > 0 };
			},
			listFailure: (trial, isJa) => editFailure(trial, isJa),
			openHint: (hints, isJa) => openPinsHint(hints, isJa),
		});
	},
};

export const bdApply: ToolSpec = {
	name: "bd_apply",
	summary: "Change a Vivado block design with Tcl: it runs on a disposable copy first, the user sees the Tcl and the difference and is always asked, then it is applied to the project with a backup.",
	args: [
		{ name: "project", type: "string", required: false, help: "the .xpr path when the folder has several Vivado projects" },
		{ name: "design", type: "string", required: false, help: "the .bd path when the project has several block designs" },
	],
	body: { help: "Tcl with only create_bd_cell, set_property, connect_bd_net, connect_bd_intf_net, get_bd_*, delete_bd_objs and plain control flow (set, if, foreach, …). bd_apply opens, validates and saves the design itself. Add an IP block with `create_bd_cell -type ip -vlnv <vendor:library:name:version> <name>` (ip_search gives the VLNV). For a debug core (ILA), load the block-design-address-map skill first." },
	async run(args, ctx): Promise<ToolOutput> {
		const ja = ctx.ja === true;
		const tcl = String(args.content ?? "").trim();
		const failed = (kind: string, text: string): ToolOutput => ({ ok: false, text, bdTrial: bdTrialFailed(kind, text) });
		if (!tcl) return failed("no Tcl", ja ? "変更する Tcl を本文 (--- の後) に書いてください。" : "Write the Tcl for the change in the body, after ---.");
		const refused = refusedBdCommands(tcl);
		if (refused.length) return failed("refused command", ja
			? `bd_apply では使えないコマンドがあります: ${refused.join(", ")}。使えるのは create_bd_cell, set_property, connect_bd_net, connect_bd_intf_net, get_bd_*, delete_bd_objs と通常の制御構文だけです。何も実行していません。`
			: `bd_apply refuses ${refused.join(", ")}. Only create_bd_cell, set_property, connect_bd_net, connect_bd_intf_net, get_bd_*, delete_bd_objs and plain control flow are allowed. Nothing was run.`);
		return applyBlockDesignChange(args, ctx, { tool: "bd_apply", tcl });
	},
};

