import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ToolContext } from "../types.ts";
import { compileFiles, observeCompile } from "./compile.ts";
import { blank } from "./hdl_check.ts";
import { looksLikeTestbench } from "./edit_policy.ts";
import { resolveInWorkspace } from "./paths.ts";

const EDIT_TOOLS = new Set(["write_file", "replace_lines", "edit_text", "tb_skeleton", "tb_checks", "regmap_generate"]);
const SKIP_DIRS = new Set([".build", ".git", ".agentbench", "node_modules", "runs", "build", "out", "dist"]);
const MAX_FILES = 200;
/** The Factory's sealed known-bad copies of the editable files: a control for the acceptance check, never a design source. */
export const SEALED_ORIGINAL_DIR = "checks/original";

export async function collectHdlFiles(workspace: string, keep: (rel: string) => boolean): Promise<string[]> {
	const files: string[] = [];
	async function walk(dir: string, relDir: string): Promise<void> {
		if (files.length >= MAX_FILES) return;
		let entries;
		try {
			entries = await readdir(dir, { withFileTypes: true });
		} catch {
			return;
		}
		entries.sort((a, b) => a.name.localeCompare(b.name));
		for (const entry of entries) {
			if (files.length >= MAX_FILES) break;
			if (entry.isDirectory()) {
				const childRel = relDir ? `${relDir}/${entry.name}` : entry.name;
				if (SKIP_DIRS.has(entry.name) || entry.name.startsWith(".") || childRel === SEALED_ORIGINAL_DIR) continue;
				await walk(path.join(dir, entry.name), childRel);
			} else if (entry.isFile() && /\.(?:v|sv)$/i.test(entry.name)) {
				const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
				if (keep(rel)) files.push(rel);
			}
		}
	}
	await walk(workspace, "");
	return files;
}

const collectDesignFiles = (workspace: string) => collectHdlFiles(workspace, (rel) => !looksLikeTestbench(rel));

/** passed and failed are checks; incomplete, unavailable and skipped say why no pass was possible. */
export type EditCompileStatus = "passed" | "failed" | "incomplete" | "unavailable" | "skipped";

export interface EditCompileResult {
	ok: boolean;
	status: EditCompileStatus;
	text: string;
	compiledFiles: string[];
}

type EditContext = ToolContext & { smallFileLines?: number; protect?: string[]; factoryOutputs?: string[] };

const skipped = (reason: string): EditCompileResult => ({ ok: false, status: "skipped", text: `Compile skipped: ${reason}`, compiledFiles: [] });

const DEFINITION = /\b(module|macromodule|interface|program|primitive|package)\s+(?:automatic\s+|static\s+)?([A-Za-z_][\w$]*)/g;
const escape = (name: string) => name.replace(/\$/g, "\\$");
const MAX_PROBES = 8;
const MAX_DEPENDENTS = 4;
const MODEL_DIR = ".build/models";

interface Definitions {
	/** Defining file for each module-like name, and the blanked source of every file read. */
	owner: Map<string, string>;
	/** Every file that defines each name (IL3a lists them all when there are several). */
	all: Map<string, string[]>;
	packages: Set<string>;
	text: Map<string, string>;
}

async function readDefinitions(workspace: string, files: string[]): Promise<Definitions> {
	const found: Definitions = { owner: new Map(), all: new Map(), packages: new Set(), text: new Map() };
	for (const rel of files) {
		let source: string;
		try { source = blank(await readFile(path.join(workspace, rel), "utf8")); } catch { continue; }
		found.text.set(rel, source);
		for (const m of source.matchAll(DEFINITION)) {
			if (!found.owner.has(m[2]!)) found.owner.set(m[2]!, rel);
			const owners = found.all.get(m[2]!) ?? [];
			if (!owners.includes(rel)) found.all.set(m[2]!, [...owners, rel]);
			if (m[1] === "package") found.packages.add(m[2]!);
		}
	}
	return found;
}

/** Actionable lines compileFiles attached to a successful compile (driver conflicts, out-of-range selects, lint, interface). The warning count is noise. */
export function passHints(text: string, max = 3): string[] {
	const hints: string[] = [];
	for (const line of text.split("\n").slice(1)) {
		const trimmed = line.trim();
		if (/^Hint:/.test(trimmed) && !hints.includes(trimmed)) hints.push(trimmed);
	}
	return hints.slice(0, max);
}

const LIFETIME = /^(.+?):(\d+):\s*(warning: Static variable initialization requires explicit lifetime\b.*)$/;
const lifetimeSeen = new WeakMap<object, Set<string>>();

/**
 * Icarus's static-lifetime warning for the edited file, kept on a passing compile: an initializer on a
 * declaration inside a procedural block runs once, not on every pass. Verbatim and located, at most `max`
 * per result. Identical evidence (file, line and that line's text) is not repeated within one task.
 */
export function lifetimeWarnings(lines: readonly string[], rel: string, workspace: string, source: string, seen: Set<string>, max = 2): string[] {
	const out: string[] = [];
	const text = source.split(/\r?\n/);
	for (const line of lines) {
		const m = LIFETIME.exec(line.trim());
		if (!m) continue;
		const file = (path.isAbsolute(m[1]!) ? path.relative(workspace, m[1]!) : m[1]!).replace(/\\/g, "/");
		if (file !== rel) continue;
		const key = `${rel}:${m[2]}:${(text[Number(m[2]) - 1] ?? "").trim()}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(`${rel}:${m[2]}: ${m[3]}`);
		if (out.length >= max) break;
	}
	return out;
}

/** Modules and packages a source file instantiates or imports, restricted to names defined in the project. */
function usedNames(source: string, known: Definitions, self: string): string[] {
	const used: string[] = [];
	for (const name of known.owner.keys()) {
		if (known.owner.get(name) === self) continue;
		const id = escape(name);
		const pattern = known.packages.has(name)
			? new RegExp(`(?<![\\w$])${id}\\s*::`)
			: new RegExp(`(?<!\\b(?:module|macromodule|interface|program|primitive|package)\\s+)(?<![\\w$.])${id}\\s*(?:#\\s*\\(|[A-Za-z_][\\w$]*\\s*[\\(\\[])`);
		if (pattern.test(source)) used.push(name);
	}
	return used;
}

/** The files a source needs: itself and what it instantiates, transitively. Packages come first. */
function closure(seeds: string[], known: Definitions): string[] {
	const files = new Set<string>(seeds);
	const queue = [...seeds];
	while (queue.length > 0) {
		const rel = queue.shift()!;
		for (const name of usedNames(known.text.get(rel) ?? "", known, rel)) {
			const owner = known.owner.get(name)!;
			if (!files.has(owner)) { files.add(owner); queue.push(owner); }
		}
	}
	const all = [...files];
	const isPackage = (rel: string) => [...known.owner].some(([name, file]) => file === rel && known.packages.has(name));
	return [...all.filter(isPackage), ...all.filter((rel) => !isPackage(rel))];
}

const CHECKED_NOISE = /Unknown module type|error\(s\) during elaboration|These modules were missing|referenced \d+ times?|^\*+$|Cannot find file containing module|Looked in:|Exiting due to|Module <[\w$]+> not found/i;

/** Module names the compiler could not find, with the file that used each. */
export function unresolvedModules(lines: string[]): Map<string, string | undefined> {
	const found = new Map<string, string | undefined>();
	let listed = false;
	for (const line of lines) {
		const unknown = /^(?:(.+?):\d+:\s*)?(?:error:\s*)?Unknown module type:\s*([\w$]+)/i.exec(line);
		const verilator = /Cannot find file containing module:\s*'?([\w$]+)'?/i.exec(line);
		const other = /Module <([\w$]+)> not found/i.exec(line);
		const name = unknown?.[2] ?? verilator?.[1] ?? other?.[1];
		if (name && !found.has(name)) found.set(name, unknown?.[1]?.replace(/\\/g, "/"));
		if (/These modules were missing/i.test(line)) listed = true;
		else if (listed) {
			const entry = /^\s*([\w$]+) referenced \d+ times?/i.exec(line);
			if (entry && !found.has(entry[1]!)) found.set(entry[1]!, undefined);
		}
	}
	return found;
}

/** Error lines that are about something other than a module that could not be found. */
export const otherErrors = (lines: string[]) => lines.filter((line) => /\berror\b/i.test(line) && !/\bwarning\b/i.test(line) && !CHECKED_NOISE.test(line));

/** Writes just one module of a given model file, so the model's testbench is not elaborated with the design. */
async function extractModel(workspace: string, from: string, name: string): Promise<string | undefined> {
	try {
		const raw = (await readFile(path.join(workspace, from), "utf8")).replace(/\r\n?/g, "\n");
		const flat = blank(raw);
		const start = new RegExp(String.raw`\b(?:module|macromodule)\s+(?:automatic\s+|static\s+)?${escape(name)}(?![\w$])`).exec(flat);
		const end = start ? /\bendmodule\b/.exec(flat.slice(start.index)) : undefined;
		if (!start || !end) return undefined;
		const directives = raw.split("\n").filter((line) => /^\s*`(?:timescale|default_nettype)\b/.test(line));
		const body = raw.slice(start.index, start.index + end.index + end[0].length);
		const rel = `${MODEL_DIR}/${name}.sv`;
		await mkdir(path.join(workspace, MODEL_DIR), { recursive: true });
		await writeFile(path.join(workspace, rel), [...directives, body, ""].join("\n"));
		return rel;
	} catch { return undefined; }
}

/** A file the step cannot edit: the project's own given file, so a model in it is a public simulation model. */
function isGiven(rel: string, ctx: EditContext): boolean {
	const fold = (value: string) => process.platform === "win32" ? value.toLowerCase() : value;
	const target = fold(rel);
	if (ctx.factoryOutputs) return !ctx.factoryOutputs.some((name) => fold(name.replace(/\\/g, "/")) === target);
	return (ctx.protect ?? []).some((entry) => {
		const given = resolveInWorkspace(ctx.workspace, entry);
		if (!given.ok) return false;
		const name = fold(given.rel);
		return target === name || target.startsWith(`${name.replace(/\/+$/, "")}/`);
	});
}

/**
 * Runs the project compile after saving a Verilog/SystemVerilog/header file.
 * The edited file is compiled with the project files it instantiates. A module those do not define is looked up in the
 * project's public simulation models: HDL files this step cannot edit. If a module is still missing the result is
 * incomplete, never a pass, and it names the module and the files that were elaborated.
 */
export async function compileAfterEdit(
	toolName: string,
	args: Record<string, unknown>,
	isError: boolean,
	ctx: EditContext,
): Promise<EditCompileResult | undefined> {
	if (isError || !EDIT_TOOLS.has(toolName)) return undefined;
	const rawPath = String(args.path ?? args.out ?? "").trim();
	if (!rawPath) return undefined;
	const resolved = resolveInWorkspace(ctx.workspace, rawPath);
	if (!resolved.ok || !/\.(?:v|sv|vh|svh)$/i.test(resolved.rel)) return undefined;

	if (!ctx.commands?.compile?.length) return skipped("no compile command is configured.");

	const designs = await collectDesignFiles(ctx.workspace);
	if (designs.length === 0) return skipped(`${resolved.rel} is a testbench, or there is no design file to compile yet.`);

	const everything = await collectHdlFiles(ctx.workspace, () => true);
	const known = await readDefinitions(ctx.workspace, designs);
	const editedDesign = /\.(?:v|sv)$/i.test(resolved.rel) && !looksLikeTestbench(resolved.rel);
	const seeds = editedDesign ? [resolved.rel] : designs;
	if (editedDesign) await Promise.all([resolved.rel].filter((rel) => !known.text.has(rel)).map(async (rel) => {
		const own = await readDefinitions(ctx.workspace, [rel]);
		for (const [name, file] of own.owner) known.owner.set(name, file);
		for (const [name, files] of own.all) known.all.set(name, files);
		for (const name of own.packages) known.packages.add(name);
		for (const [file, text] of own.text) known.text.set(file, text);
	}));
	// Public simulation models: files the step may not edit, outside the design source set.
	const modelFiles = everything.filter((rel) => !designs.includes(rel) && isGiven(rel, ctx));
	const models = await readDefinitions(ctx.workspace, modelFiles);

	/** Elaborates the files a seed set needs, adding public simulation models for modules no design file defines. */
	async function elaborate(seedFiles: string[]) {
		let design = closure(seedFiles, known);
		const used: string[] = [];
		const supplied = new Map<string, string>();
		let outcome: Awaited<ReturnType<typeof compileFiles>> | undefined;
		for (let probe = 0; probe < MAX_PROBES; probe++) {
			outcome = await compileFiles([...design, ...used], ctx, false, false);
			if (outcome.unavailable || outcome.ok || !outcome.errorLines) break;
			const unresolved = unresolvedModules(outcome.errorLines);
			if (unresolved.size === 0 || otherErrors(outcome.errorLines).length > 0) break;
			let progress = false;
			for (const name of unresolved.keys()) {
				const inDesign = known.owner.get(name);
				const inModels = models.owner.get(name);
				if (inDesign && !design.includes(inDesign)) { design = closure([...design, inDesign], known); progress = true; }
				else if (!inDesign && inModels && !supplied.has(name)) {
					const extracted = await extractModel(ctx.workspace, inModels, name);
					if (extracted) { used.push(extracted); supplied.set(name, inModels); progress = true; }
				}
			}
			if (!progress) break;
		}
		return { design, used, supplied, outcome: outcome! };
	}
	const { design, used, supplied, outcome } = await elaborate(seeds);
	if (outcome.unavailable) return { ok: false, status: "unavailable", text: `Compile: UNAVAILABLE - ${outcome.text} The edit was saved but not checked.`, compiledFiles: [] };
	const scope = design.join(", ");
	const modelNote = supplied.size ? ` with public simulation model ${[...supplied].map(([name, file]) => `${name} from ${file}`).join(", ")}` : "";
	const unresolved = outcome.errorLines ? unresolvedModules(outcome.errorLines) : new Map<string, string | undefined>();
	if (outcome.ok) {
		// The edit compiles alone. The files that instantiate what it defines must still elaborate with it, public models included.
		const defined = new Set([...known.owner].filter(([, file]) => file === resolved.rel).map(([name]) => name));
		const dependents = editedDesign ? designs.filter((file) => file !== resolved.rel && known.text.has(file)
			&& usedNames(known.text.get(file)!, known, file).some((name) => defined.has(name))).slice(0, MAX_DEPENDENTS) : [];
		const notes: string[] = [];
		for (const file of dependents) {
			const dep = await elaborate([file]);
			if (dep.outcome.unavailable) break;
			const via = usedNames(known.text.get(file)!, known, file).filter((name) => defined.has(name)).join(", ");
			const depModels = dep.supplied.size ? ` with public simulation model ${[...dep.supplied].map(([name, from]) => `${name} from ${from}`).join(", ")}` : "";
			if (dep.outcome.ok) { notes.push(`Dependents: ${file} elaborates with this edit${depModels}.`); continue; }
			const lost = dep.outcome.errorLines ? unresolvedModules(dep.outcome.errorLines) : new Map<string, string | undefined>();
			if (lost.size > 0 && otherErrors(dep.outcome.errorLines ?? []).length === 0) {
				notes.push(`Dependents not checked: ${file} stopped at module ${[...lost.keys()].join(", ")}, which no project file or public simulation model defines.`);
				continue;
			}
			observeCompile([...dep.design, ...dep.used], ctx, dep.outcome);
			return {
				ok: false,
				status: "failed",
				text: [
					"Compile: FAIL",
					`${resolved.rel} elaborates on its own, but ${file}, which instantiates ${via}, does not elaborate with this edit${depModels}:`,
					dep.outcome.text,
					`Keep the ports and parameters of ${via} that ${file} uses. Do not change ${file} unless it is yours to edit.`,
				].join("\n"),
				compiledFiles: [],
			};
		}
		observeCompile([...design, ...used], ctx, outcome);
		ctx.specTexts ??= new Map();
		const scope = ctx.warningScope ?? ctx.specTexts;
		let seen = lifetimeSeen.get(scope);
		if (!seen) { seen = new Set(); lifetimeSeen.set(scope, seen); }
		const lifetime = outcome.warningLines?.length ? lifetimeWarnings(outcome.warningLines, resolved.rel, ctx.workspace, known.text.get(resolved.rel) ?? "", seen) : [];
		return { ok: true, status: "passed", text: [`Compile: PASS (elaborated ${[...design].join(", ")}${modelNote})`, ...notes, ...lifetime, ...passHints(outcome.text)].join("\n"), compiledFiles: [...new Set([...design, resolved.rel])] };
	}
	if (unresolved.size > 0 && otherErrors(outcome.errorLines ?? []).length === 0) {
		const names = [...unresolved.keys()];
		const rel = (file: string) => (path.isAbsolute(file) ? path.relative(ctx.workspace, file) : file).replace(/\\/g, "/");
		const where = [...unresolved].map(([name, file]) => file ? `${name} (used in ${rel(file)})` : name).join(", ");
		return {
			ok: false,
			status: "incomplete",
			text: [
				`Compile: INCOMPLETE - not a pass, nothing was certified. Elaboration of ${scope}${modelNote} stopped: module ${where} is not defined in the project sources or in a public simulation model (a project file you cannot edit).`,
				`Syntax only: no syntax errors were reported for these files; this does not check ${names.join(", ")}.`,
				`If ${names.length > 1 ? "they are vendor primitives" : "it is a vendor primitive"}, keep the instance and let the project's simulation model supply it. If it is your own module, define it or fix the name.`,
			].join("\n"),
			compiledFiles: [],
		};
	}
	observeCompile([...design, ...used], ctx, outcome);
	const extra = unresolved.size > 0 ? `\nAlso unresolved, not yet checked: module ${[...unresolved.keys()].join(", ")}.` : "";
	return { ok: false, status: "failed", text: `Compile: FAIL\n${outcome.text}${extra}`, compiledFiles: [] };
}

export interface MissingFiles {
	/** Project files to add, in the order found. */
	add: string[];
	/** Modules several project files define, with those files; none of them is chosen. */
	ambiguous: Map<string, string[]>;
	/** Modules no project HDL file defines. */
	nowhere: string[];
}

/**
 * IL3a: the project files that define the modules a compile could not find, and what those files need in turn, as long
 * as they are not among the files given. Undefined when the compile reported no missing module.
 */
export async function missingModuleFiles(lines: string[], given: string[], workspace: string): Promise<MissingFiles | undefined> {
	const missing = [...unresolvedModules(lines).keys()];
	if (missing.length === 0) return undefined;
	const files = await collectHdlFiles(workspace, () => true);
	const known = await readDefinitions(workspace, [...new Set([...given, ...files])]);
	const have = new Set(given);
	const result: MissingFiles = { add: [], ambiguous: new Map(), nowhere: [] };
	const seen = new Set<string>();
	const queue = [...missing];
	while (queue.length > 0) {
		const name = queue.shift()!;
		if (seen.has(name)) continue;
		seen.add(name);
		const owners = known.all.get(name) ?? [];
		if (owners.some((rel) => have.has(rel))) continue;
		if (owners.length === 0) { result.nowhere.push(name); continue; }
		if (owners.length > 1) { result.ambiguous.set(name, [...owners].sort()); continue; }
		const rel = owners[0]!;
		have.add(rel);
		result.add.push(rel);
		queue.push(...usedNames(known.text.get(rel) ?? "", known, rel));
	}
	result.add.sort();
	return result;
}

/** The IL3a message: one line to add every file, and any module that cannot be settled by adding a file. */
export function missingFilesText(found: MissingFiles, onlyMissing: boolean, ja = false): string {
	const parts: string[] = [];
	if (found.add.length) parts.push(ja
		? `${onlyMissing ? "設計の誤りではありません: 使われているモジュールが、渡されていないファイルにあります。" : ""}次のファイルを追加してください: ${found.add.join(", ")}。${onlyMissing ? "そのうえで再実行してください。このために設計を編集しないでください。" : ""}`
		: `${onlyMissing ? "Not a design error: modules used here are defined in files that were not given. " : ""}Add these files: ${found.add.join(", ")}.${onlyMissing ? " Then rerun; do not edit the design for this." : ""}`);
	for (const [name, owners] of found.ambiguous) parts.push(ja
		? `${name} は複数のファイルで定義されています (${owners.join(", ")}): この設計が使うものを追加してください。`
		: `${name} is defined in more than one file (${owners.join(", ")}): add the one this design uses.`);
	for (const name of found.nowhere) parts.push(ja
		? `${name} はプロジェクトのどの HDL ファイルにも定義されていません。ベンダー IP かもしれず、その場合はシミュレーションモデルが必要です。`
		: `${name} is not defined in any HDL file of the project; it may be vendor IP, which needs its simulation model.`);
	return parts.join("\n");
}
