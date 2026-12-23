// IL4: bd_info and bd_apply, the block design commands of the presets, offered to the FPGA agent when the open folder has
// a Vivado project with a block design. bd_info reads the design (project opened read-only). bd_apply runs Tcl on a
// disposable copy first, shows the user the Tcl and the real difference, always asks, then applies the same Tcl to the
// project with a backup, and restores it on any error.
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BD_INFO_TCL } from "../command-presets.ts";
import { checkBlockDesignTcl, diffBlockDesigns, formatBlockDesignDiff, type BdDesignDiff } from "../fpga/bd-connectivity.ts";
import { collectProjectFacts } from "../fpga/project-facts.ts";
import type { ToolContext, ToolOutput, ToolSpec } from "../types.ts";
import { findVivado, runVivado, VIVADO_NOT_FOUND } from "./vivado_build.ts";

const SECONDS = 600;
const REPORT_DIR = ".agentbench/bd";
const BACKUP_DIR = ".agentbench/bd_backups";
const MAX_REPORT_CHARS = 12_000;

export interface BdProject { xpr: string; designs: { name: string; rel: string }[] }
interface Target { xpr: string; bd: string; name: string }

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

/** The FPGA agent's tools with bd_info and bd_apply added when the folder has a Vivado project with a block design. */
export async function withBlockDesignTools(specs: ToolSpec[], workspace: string): Promise<ToolSpec[]> {
	if (specs.some((spec) => spec.name === bdInfo.name)) return specs;
	const projects = await blockDesignProjects(workspace);
	return projects.some((p) => p.designs.length > 0) ? [...specs, bdInfo, bdApply] : specs;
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
const errorLines = (output: string) => output.split(/\r?\n/).filter((l) => /^(?:ERROR|CRITICAL WARNING):/.test(l)).map((l) => l.slice(0, 300)).slice(0, 6);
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
		// Vivado may rewrite generated files even when a project is opened read-only, so bd_info reads a disposable copy.
		let copy: Awaited<ReturnType<typeof projectCopy>>;
		try { copy = await projectCopy(ctx.workspace, target); } catch (error) { return { ok: false, text: `${ja ? "プロジェクトのコピーを作れませんでした" : "Could not copy the project"}: ${(error as Error).message}` }; }
		let run: Awaited<ReturnType<typeof runVivado>>;
		try {
			const script = [`open_project -read_only ${tclPath(copy.xpr)}`, `open_bd_design ${tclPath(copy.bd)}`, BD_INFO_TCL, "close_project", "exit", ""].join("\n");
			await writeFile(path.join(dir, "bd_info.tcl"), script);
			await rm(path.join(dir, "reports", "bd_info.txt"), { force: true });
			run = await runVivado(vivado, ["-mode", "batch", "-nojournal", "-log", path.join(dir, "bd_info.log"), "-source", path.join(dir, "bd_info.tcl")], dir, SECONDS * 1000, ctx.signal);
		} catch (error) { return { ok: false, text: String((error as Error).message) }; }
		finally { await copy.dispose().catch(() => undefined); }
		const report = await readFile(path.join(dir, "reports", "bd_info.txt"), "utf8").catch(() => "");
		if (run.spawnError || run.timedOut || run.code !== 0 || !report.trim()) {
			const why = run.spawnError ?? (run.timedOut ? `timed out after ${SECONDS} s` : `exit code ${run.code}`);
			return { ok: false, text: [ja ? `bd_info は ${target.bd} を読めませんでした (${why})。` : `bd_info could not read ${target.bd} (${why}).`, ...errorLines(run.output), `${ja ? "ログ" : "Log"}: ${relDir}/bd_info.log`].join("\n") };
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
proc _ab_get {getter args} { return [_ab_record $getter [$getter {*}[_ab_convert $args]]] }
proc _ab_create_bd_cell {args} { return [_ab_record get_bd_cells [create_bd_cell {*}[_ab_convert $args]]] }
proc _ab_connect {cmd args} { return [$cmd {*}[_ab_convert $args]] }
proc _ab_set_property {args} {
  set argv [_ab_convert $args]
  lassign [_ab_objects [lindex $args end]] isobj objs
  if {!$isobj} { error "set_property takes block design objects from get_bd_* or create_bd_cell as its last argument" }
  _ab_bd_only set_property $objs
  return [set_property {*}$argv]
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

/** The Vivado script for one application of the change: copy (save, close, reopen to read back) or project (save). */
function applyScript(o: { xpr: string; bd: string; change: string; before: string; after: string; reopen: boolean }): string {
	return [
		"puts AB_STEP_open",
		`open_project ${tclPath(o.xpr)}`,
		`open_bd_design ${tclPath(o.bd)}`,
		`write_bd_tcl -force ${tclPath(o.before)}`,
		SAFE_BD_TCL,
		`set _ab_f [open ${tclPath(o.change)} r]; set _ab_text [read $_ab_f]; close $_ab_f`,
		"set _ab_s [_ab_safe_interp]",
		"puts AB_STEP_change",
		"if {[$_ab_s eval [list catch $_ab_text _ab_e _ab_o]]} {",
		"  puts \"AB_ERROR change line [$_ab_s eval {dict get $_ab_o -errorline}]: [string map {\\n { }} [$_ab_s eval {set _ab_e}]]\"",
		"  close_project; exit 2",
		"}",
		"puts AB_STEP_validate",
		"if {[catch {validate_bd_design} _ab_v]} { puts \"AB_ERROR validate: [string map {\\n { }} $_ab_v]\"; close_project; exit 3 }",
		"save_bd_design",
		...(o.reopen ? ["close_project", "puts AB_STEP_reopen", `open_project -read_only ${tclPath(o.xpr)}`, `open_bd_design ${tclPath(o.bd)}`] : []),
		`write_bd_tcl -force ${tclPath(o.after)}`,
		"close_project",
		"puts AB_DONE",
		"exit 0",
		"",
	].join("\n");
}

interface Applied { ok: true; diff: BdDesignDiff; blocks: [number, number] }
/** The commands the safe interpreter offers besides plain control flow (kept in step with SAFE_BD_TCL's aliases). */
const BD_COMMANDS = "create_bd_cell, set_property, connect_bd_net, connect_bd_intf_net, delete_bd_objs, get_bd_cells, get_bd_pins, get_bd_intf_pins, get_bd_nets, get_bd_intf_nets, get_bd_ports, get_bd_intf_ports, get_bd_addr_segs, get_bd_addr_spaces, puts";

interface NotApplied { ok: false; stage: "change" | "validate" | "run"; text: string }

async function applyOnce(vivado: string, dir: string, o: { xpr: string; bd: string; tcl: string; reopen: boolean }, signal?: AbortSignal): Promise<Applied | NotApplied> {
	await mkdir(dir, { recursive: true });
	const files = { change: path.join(dir, "change.tcl"), before: path.join(dir, "before.tcl"), after: path.join(dir, "after.tcl"), script: path.join(dir, "apply.tcl") };
	await writeFile(files.change, o.tcl);
	await Promise.all([files.before, files.after].map((f) => rm(f, { force: true })));
	await writeFile(files.script, applyScript({ xpr: o.xpr, bd: o.bd, change: files.change, before: files.before, after: files.after, reopen: o.reopen }));
	const run = await runVivado(vivado, ["-mode", "batch", "-nojournal", "-log", path.join(dir, "apply.log"), "-source", files.script], dir, SECONDS * 1000, signal);
	const change = /^AB_ERROR change (line \d+: .*)$/m.exec(run.output)?.[1];
	if (change) return { ok: false, stage: "change", text: [change, ...errorLines(run.output).filter((l) => !change.includes(l.trim()))].join("\n") };
	const validate = /^AB_ERROR validate: (.*)$/m.exec(run.output)?.[1];
	if (validate) return { ok: false, stage: "validate", text: [validate, ...errorLines(run.output)].join("\n") };
	const done = /^AB_DONE\s*$/m.test(run.output);
	const [before, after] = await Promise.all([readFile(files.before, "utf8").catch(() => ""), readFile(files.after, "utf8").catch(() => "")]);
	if (run.spawnError || run.timedOut || run.code !== 0 || !done || !before || !after) {
		const why = run.spawnError ?? (run.timedOut ? `timed out after ${SECONDS} s` : !done ? `stopped before the end (exit code ${run.code})` : `exit code ${run.code}`);
		return { ok: false, stage: "run", text: [why, ...errorLines(run.output)].join("\n") };
	}
	const count = (tcl: string) => Object.keys(checkBlockDesignTcl(tcl).cells).filter((c) => !c.replace(/^\//, "").includes("/")).length;
	return { ok: true, diff: diffBlockDesigns(before, after), blocks: [count(before), count(after)] };
}

const GENERATED = /\.(?:runs|cache|sim|hw|ip_user_files)$/i;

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
	const root = await mkdtemp(path.join(os.tmpdir(), "agentbench-bd-"));
	const map = (abs: string) => path.join(root, path.relative(base, abs));
	await cp(xprDir, map(xprDir), { recursive: true, filter: (src) => !(GENERATED.test(path.basename(src)) || path.basename(src) === ".Xil") });
	for (const abs of outside) { await mkdir(path.dirname(map(abs)), { recursive: true }); await cp(abs, map(abs), { recursive: true }); }
	const copyXpr = map(xprAbs);
	const xprText = await readFile(copyXpr, "utf8");
	const slash = (p: string) => p.replace(/\\/g, "/");
	await writeFile(copyXpr, xprText.split(slash(xprDir)).join(slash(map(xprDir))).split(xprDir).join(map(xprDir)));
	return { root, xpr: copyXpr, bd: map(path.join(ws, target.bd)), dispose: () => rm(root, { recursive: true, force: true }) };
}

function diffText(applied: Applied, ja: boolean): string {
	const [b, a] = applied.blocks;
	return `${ja ? "ブロック数" : "Blocks"}: ${b} → ${a}\n${formatBlockDesignDiff(applied.diff)}`;
}

/** The backup keeps the project file under another name, so it is not found as a second Vivado project. */
const backupXprName = (xprAbs: string) => `${path.basename(xprAbs)}.backup`;

async function restore(backup: string, bdDir: string, xprAbs: string): Promise<void> {
	await rm(bdDir, { recursive: true, force: true });
	await cp(path.join(backup, "design"), bdDir, { recursive: true });
	await cp(path.join(backup, backupXprName(xprAbs)), xprAbs);
}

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
		if (!tcl) return { ok: false, text: ja ? "変更する Tcl を本文 (--- の後) に書いてください。" : "Write the Tcl for the change in the body, after ---." };
		const refused = refusedBdCommands(tcl);
		if (refused.length) return { ok: false, text: ja
			? `bd_apply では使えないコマンドがあります: ${refused.join(", ")}。使えるのは create_bd_cell, set_property, connect_bd_net, connect_bd_intf_net, get_bd_*, delete_bd_objs と通常の制御構文だけです。何も実行していません。`
			: `bd_apply refuses ${refused.join(", ")}. Only create_bd_cell, set_property, connect_bd_net, connect_bd_intf_net, get_bd_*, delete_bd_objs and plain control flow are allowed. Nothing was run.` };
		const resolved = await resolveTarget(ctx, args, "bd_apply");
		if (!resolved.ok) return { ok: false, text: resolved.text };
		const { target } = resolved;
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
		let copy: Awaited<ReturnType<typeof projectCopy>>;
		try { copy = await projectCopy(ws, target); } catch (error) { return { ok: false, text: `${ja ? "プロジェクトのコピーを作れませんでした" : "Could not copy the project"}: ${(error as Error).message}` }; }
		let trial: Applied | NotApplied;
		try { trial = await applyOnce(vivado, path.join(runDir, "copy"), { xpr: copy.xpr, bd: copy.bd, tcl, reopen: true }, ctx.signal); }
		catch (error) { trial = { ok: false, stage: "run", text: (error as Error).message }; }
		finally { await copy.dispose().catch(() => undefined); }
		const untouched = ja ? "プロジェクトには触れていません。" : "The project was not touched.";
		if (!trial.ok) {
			const what = trial.stage === "change" ? (ja ? "コピーで Tcl が失敗しました" : "The Tcl failed on a copy") : trial.stage === "validate" ? (ja ? "コピーで validate_bd_design が失敗しました" : "validate_bd_design failed on a copy") : (ja ? "コピーでの実行が失敗しました" : "The run on a copy failed");
			const unknown = trial.stage === "change" ? /invalid command name "([^"\n]+)"/.exec(trial.text)?.[1] : undefined;
			const offered = unknown ? (ja ? `\n「${unknown}」は bd_apply では使えません。使えるもの: ${BD_COMMANDS}、通常の Tcl 制御構文。` : `\n"${unknown}" is not available in bd_apply. Available: ${BD_COMMANDS} and plain Tcl control flow.`) : "";
			return { ok: false, text: `${what}: ${trial.text}${offered}\n${untouched} ${ja ? "ログ" : "Log"}: ${relDir}/copy/apply.log` };
		}
		if (!trial.diff.hasChanges) return { ok: false, text: ja ? `Tcl はコピーで実行され検証も通りましたが、ブロックデザインは変わりませんでした。何も適用していません。` : "The Tcl ran on a copy and validated, but the block design did not change. Nothing was applied." };
		const difference = diffText(trial, ja);

		// 2. Always ask, whatever the session's approval settings.
		if (!ctx.approveBlockDesign) return { ok: false, text: `${ja ? "bd_apply にはユーザーの承認が必要ですが、この実行では確認できません。何も適用していません。" : "bd_apply needs the user's approval, which this run cannot ask for. Nothing was applied."}\n${difference}` };
		const accepted = await ctx.approveBlockDesign({ bd: target.bd, xpr: target.xpr, tcl, difference });
		if (!accepted) return { ok: false, text: ja ? `ユーザーが承認しませんでした。${target.bd} には何も適用していません。同じ変更を繰り返さず、どうしたいかユーザーに聞いてください。` : `The user declined. Nothing was applied to ${target.bd}. Do not repeat the change; ask what they want instead.` };

		// 3. The project: unchanged since the copy, backed up, then the same Tcl.
		if (await sha(bdAbs).catch(() => "") !== originalHash) return { ok: false, text: ja ? `${target.bd} はコピーを作った後に変更されたため、適用していません。もう一度 bd_apply を呼んでください。` : `${target.bd} changed after the copy was made, so nothing was applied. Call bd_apply again.` };
		const bdDir = path.dirname(bdAbs);
		const backupRel = `${BACKUP_DIR}/${folderName(target)}-${stamp}`;
		const backup = path.join(ws, backupRel);
		await mkdir(backup, { recursive: true });
		await cp(bdDir, path.join(backup, "design"), { recursive: true });
		await cp(xprAbs, path.join(backup, backupXprName(xprAbs)));
		let real: Applied | NotApplied;
		try { real = await applyOnce(vivado, runDir, { xpr: xprAbs, bd: bdAbs, tcl, reopen: false }, ctx.signal); }
		catch (error) { real = { ok: false, stage: "run", text: (error as Error).message }; }
		if (!real.ok || !real.diff.hasChanges) {
			await restore(backup, bdDir, xprAbs);
			const why = real.ok ? (ja ? "ブロックデザインが変わりませんでした" : "the block design did not change") : real.text;
			return { ok: false, text: ja ? `プロジェクトへの適用が失敗しました (${why})。バックアップ ${backupRel} から ${target.bd} を元に戻しました。` : `Applying to the project failed (${why}). ${target.bd} was restored from the backup ${backupRel}.` };
		}
		const same = formatBlockDesignDiff(real.diff) === formatBlockDesignDiff(trial.diff);
		return { ok: true, text: [
			ja ? `ユーザーの承認後、${target.bd} に適用し、検証して保存しました。バックアップ: ${backupRel}` : `Applied to ${target.bd} after the user approved; validated and saved. Backup: ${backupRel}`,
			ja ? "Vivado から読み戻した実際の差分:" : "The difference, read back from Vivado:",
			diffText(real, ja),
			...(same ? [] : [ja ? "注意: コピーで見た差分と異なります。" : "Note: this differs from the difference seen on the copy."]),
			`${ja ? "ログ" : "Log"}: ${relDir}/apply.log`,
		].join("\n") };
	},
};

