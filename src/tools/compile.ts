import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { ToolContext, ToolOutput, ToolSpec } from "../types.ts";
import { resolveInWorkspace, notFoundText } from "./paths.ts";
import { splitLines, trimLine } from "./util.ts";
import { lintVerilog, qualityLint } from "./lint.ts";
import { checkInterface, isTestbench } from "./interface.ts";
import { checkRegisters } from "./register_check.ts";
import { missingFilesText, missingModuleFiles, otherErrors } from "./edit_compile.ts";
import { interfaceMismatchText, isProtectedPath, portMismatches } from "./port_mismatch.ts";
import { compileRuleHint, libraryHints, lineRuleHint, observeCheck, diagnosticRuleHint } from "../error-library/index.ts";

export const OUT_PATH = ".build/sim.out";
const TIMEOUT_MS = 60_000;
const SHOWN = 5;
const driverHints = new WeakMap<Map<string, string>, Set<string>>();

/** `{files}` entries expand to one argument per file; `{out}` is replaced inside any entry. */
export function expandCommand(
	template: string[],
	files: string[],
	out: string,
): { program: string; args: string[] } {
	const [program = "", ...rest] = template;
	const args: string[] = [];
	for (const entry of rest) {
		if (entry === "{files}") args.push(...files);
		else args.push(entry.split("{out}").join(out));
	}
	return { program: program.split("{out}").join(out), args };
}

export function outputLines(...parts: string[]): string[] {
	return parts
		.join("\n")
		.split(/\r?\n/)
		// "I give up." is Icarus Verilog's sign-off, not a message the model can act on.
		.filter((l) => l.trim() !== "" && l.trim() !== "I give up.")
		.map((l) => trimLine(l));
}

/** `errorLines` holds the compiler message lines when the compile itself failed. */
/** `warningLines`: every compiler output line of a successful compile, before the one-line summary truncates them. */
export type CompileOutcome = ToolOutput & { files: string[]; errorLines?: string[]; warningLines?: string[]; unavailable?: boolean };

function parseFileArgs(filesArg: unknown): string[] {
	if (Array.isArray(filesArg)) {
		return filesArg.map((s) => String(s ?? "").trim()).filter(Boolean);
	}
	const raw = String(filesArg ?? "");
	const names: string[] = [];
	for (const m of raw.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) {
		const token = (m[1] ?? m[2] ?? m[3] ?? "").trim();
		if (token) names.push(token);
	}
	return names;
}

/** Shared by compile and run_sim. Also tells the error library whether the check failed or passed. */
export async function compileFiles(filesArg: unknown, ctx: ToolContext & { smallFileLines?: number }, diagnosticsOnly = false, observe = true): Promise<CompileOutcome> {
	const outcome = await compileCore(filesArg, ctx, diagnosticsOnly);
	if (!diagnosticsOnly && observe) observeCompile(filesArg, ctx, outcome);
	return outcome;
}

/** Tells the error library about a decisive compile result. Probes that only look for dependencies are not reported. */
export function observeCompile(filesArg: unknown, ctx: ToolContext, outcome: CompileOutcome): void {
	observeCheck(ctx.errorLibrary, { check: "compile", key: `compile ${parseFileArgs(filesArg).join(" ")}`, ok: outcome.ok, lines: outcome.errorLines ?? [], tool: compilerTool(ctx.commands.compile[0]) });
}

/** Names the tool behind a compile command, for matching library entries. */
function compilerTool(program?: string): string | undefined {
	const name = path.basename(program ?? "").toLowerCase().replace(/\.exe$/, "");
	if (name === "iverilog") return "icarus";
	if (name === "verilator") return "verilator";
	return /^(?:xvlog|xelab|xsim|vivado)$/.test(name) ? "xilinx" : undefined;
}

async function compileCore(filesArg: unknown, ctx: ToolContext & { smallFileLines?: number }, diagnosticsOnly: boolean): Promise<CompileOutcome> {
	ctx.specTexts ??= new Map();
	let hintedFiles = driverHints.get(ctx.specTexts);
	if (!hintedFiles) { hintedFiles = new Set(); driverHints.set(ctx.specTexts, hintedFiles); }
	const fail = (text: string): CompileOutcome => ({ ok: false, text, files: [] });
	const names = parseFileArgs(filesArg);
	if (names.length === 0) return fail("Give at least one file to compile.");

	const rels: string[] = [];
	for (const name of names) {
		const p = resolveInWorkspace(ctx.workspace, name);
		if (!p.ok) return fail(p.text);
		try {
			if (!(await fs.stat(p.abs)).isFile()) return fail(`${p.rel} is not a file.`);
		} catch {
			return fail(await notFoundText(ctx.workspace, p.rel));
		}
		rels.push(p.rel);
	}
	if (ctx.commands.compile.length === 0) return fail("No compile command is configured.");

	try {
		await fs.mkdir(path.join(ctx.workspace, ".build"), { recursive: true });
	} catch (err) {
		return fail(`Could not create the .build folder: ${(err as Error).message}`);
	}

	const { program, args } = expandCommand(ctx.commands.compile, rels, OUT_PATH);
	if (/(?:^|[\\/])iverilog(?:\.exe)?$/i.test(program) && !args.includes("-Wall")) args.unshift("-Wall");
	const r = await ctx.exec(program, args, { cwd: ctx.workspace, timeoutMs: TIMEOUT_MS, signal: ctx.signal });
	const interfaces = await interfaceHints(rels, ctx);
	const failed = (text: string) => fail([text, ...interfaces].join("\n"));
	if (r.notFound) return { ...failed(`The compiler "${program}" is not installed on this machine.`), unavailable: true };
	if (r.timedOut) return failed("Compile timed out after 60 s.");

	const lines = outputLines(r.stderr, r.stdout);
	const registers = await checkRegisters(rels, ctx);
	const registerText = registers ? `\n${registers.text}` : "";
	if (r.code === 0) {
		const conflicts = new Map<string, string>();
		for (const file of rels) {
			if (hintedFiles.has(file)) continue;
			try {
				const source = await fs.readFile(path.join(ctx.workspace, file), "utf8");
				const conflict = qualityLint(source).find(f => f.rule === "multi-driver");
				if (conflict) conflicts.set(file, `Hint: ${file}:${conflict.line}: ${conflict.message}`);
			} catch { /* A compiled input can disappear before lint. */ }
		}
		const bounds = lines.filter(line => /(?:select|index).*out of bound|out of bound.*(?:select|index)|Constant (?:bit|part) select .* (?:after|before|outside) vector/i.test(line));
		if (registers && !registers.ok) return fail(`Compiled, 0 errors.${registerText}`);
		let text = "Compiled, 0 errors.";
		if (lines.length > 0) text += ` ${lines.length} warning lines; first: ${lines[0]}`;
		// Driver conflicts and out-of-range selects are reported, not enforced: making them fatal cost
		// four dev problems in round 1 (a guarded select that is correct still draws the warning).
		const findings = [
			...[...conflicts.values()].slice(0, 2),
			...(bounds.length ? [`Hint: ${bounds[0]} A select outside the declared range reads x; check the range unless a condition guards it.`] : []),
		];
		const hints = [...interfaces, ...findings, ...await lintFiles(rels, ctx.workspace)].slice(0, 3);
		for (const [file, hint] of conflicts) if (hints.includes(hint)) hintedFiles.add(file);
		if (hints.length > 0) text += `\n${hints.join("\n")}`;
		return { ok: true, text: text + registerText, files: rels, ...(lines.length ? { warningLines: lines } : {}) };
	}
	if (lines.length === 0) return failed("Compile failed with no messages.");
	if (diagnosticsOnly) {
		for (const message of `${r.stderr}\n${r.stdout}`.split(/\r?\n/)) {
			if (/\bwarning\b/i.test(message)) continue;
			const found = location(message, ctx.workspace);
			if (!found || !rels.includes(found.rel)) continue;
			try {
				const source = (await fs.readFile(path.join(ctx.workspace, found.rel), "utf8")).split(/\r?\n/)[found.line - 1];
				if (source !== undefined) return fail(`${message}\n    ${found.line}| ${source}`);
			} catch { /* Keep the normal diagnostic if the source disappeared. */ }
		}
	}
	const protect = (ctx as ToolContext & { protect?: string[] }).protect ?? [];
	const shown = await withSource(lines.slice(0, SHOWN), rels, ctx.workspace, ctx.smallFileLines ?? 150, lines, 2 - interfaces.length, protect);
	let text = `Compile failed, ${lines.length} message lines.\n${shown.join("\n")}`;
	// IL3a: modules left out of the file list are named with the files that define them; a compile whose only errors are
	// those is not a design error. Other errors keep their own attribution.
	const missing = await missingModuleFiles(lines, rels, ctx.workspace).catch(() => undefined);
	const others = missing ? otherErrors(lines) : lines;
	const attribution = others.length ? await failureLocation(others, rels, ctx.workspace, protect) : undefined;
	if (attribution) text = `${attribution}\n${text}`;
	if (missing) text = `${missingFilesText(missing, others.length === 0, ctx.ja)}\n${text}`;
	if (lines.length > SHOWN) text += `\n(${lines.length - SHOWN} more lines not shown)`;
	const remaining = 2 - interfaces.length - shown.filter(line => line.startsWith("Hint: ")).length;
	text += [...interfaces, ...(await lintFiles(rels, ctx.workspace)).slice(0, remaining)].map(hint => `\n${hint}`).join("");
	text += libraryHints({ check: "compile", tool: compilerTool(program), text: lines }, ctx.errorLibrary).map(hint => `\n${hint}`).join("");
	return { ...fail(text + registerText), errorLines: lines };
}

const SOURCE_ECHOES = 3;

function location(message: string, workspace: string): { rel: string; line: number } | undefined {
	const match = /^(.+?):(\d+):/.exec(message);
	if (!match) return undefined;
	const name = match[1]!.replace(/\\/g, "/");
	const resolved = resolveInWorkspace(workspace, path.isAbsolute(name) ? path.relative(workspace, name) : name);
	return resolved.ok ? { rel: resolved.rel, line: Number(match[2]) } : undefined;
}

async function failureLocation(messages: string[], rels: string[], workspace: string, protect: string[]): Promise<string | undefined> {
	const files = new Set<string>();
	for (const message of messages) {
		if (/\bwarning\b/i.test(message)) continue;
		const found = location(message, workspace);
		if (found) {
			if (!rels.includes(found.rel)) return undefined;
			files.add(found.rel);
		}
	}
	// Where a missing-port error is reported is not where its cause must be: say both, and blame neither file.
	const mismatches = portMismatches(messages).map(m => ({ ...m, file: location(`${m.file}:${m.line}:`, workspace)?.rel ?? m.file }));
	if (mismatches.some(m => !rels.includes(m.file))) return undefined;
	if (!files.size && !mismatches.length) return undefined;
	try {
		const kinds = await Promise.all(rels.map(async rel => {
			const text = await fs.readFile(path.join(workspace, rel), "utf8");
			return { rel, text, testbench: isTestbench(text), protected: isProtectedPath(workspace, rel, protect) };
		}));
		if (mismatches.length) return interfaceMismatchText(mismatches, kinds);
		if (!kinds.some(file => file.testbench) || !kinds.some(file => !file.testbench)) return undefined;
		const failing = kinds.filter(file => files.has(file.rel));
		// A protected file stays unedited even when the error is genuinely its own.
		const locked = failing.filter(file => file.protected).map(file => file.rel);
		const fix = (what: string) => locked.length ? `${locked.join(", ")} ${locked.length > 1 ? "are" : "is"} protected: do not edit it; report the conflict.` : `Fix only the ${what}.`;
		if (failing.every(file => file.testbench)) return `The design compiled; the errors are in the testbench ${failing.map(file => file.rel).join(", ")}. ${fix("testbench")}`;
		if (failing.every(file => !file.testbench)) return `The testbench compiled; the errors are in the design ${failing.map(file => file.rel).join(", ")}. ${fix("design")}`;
	} catch { /* Advice must not change the compile result. */ }
	return undefined;
}

export async function interfaceHints(files: string[], ctx: ToolContext): Promise<string[]> {
	if (!ctx.specTexts?.size) return [];
	const hints = new Set<string>();
	for (const file of files) {
		if (!/\.(v|sv)$/i.test(file)) continue;
		const resolved = resolveInWorkspace(ctx.workspace, file);
		if (!resolved.ok) continue;
		try {
			const source = await fs.readFile(resolved.abs, "utf8");
			for (const spec of ctx.specTexts.values()) {
				for (const hint of checkInterface(spec, source)) hints.add(hint);
			}
		} catch { /* Advice must not change the tool outcome if a file disappears. */ }
	}
	return [...hints].slice(0, 2);
}

export async function lintFiles(files: string[], workspace: string): Promise<string[]> {
	const hints: string[] = [];
	for (const file of files) {
		const resolved = resolveInWorkspace(workspace, file);
		if (!resolved.ok) continue;
		try {
			hints.push(...lintVerilog(await fs.readFile(resolved.abs, "utf8")));
		} catch {
			// Lint advice must not change the tool outcome when a file disappears.
		}
	}
	return hints;
}

/**
 * Puts the offending source line under a message like `rtl/gain.v:45: syntax error`,
 * so the model can fix the right line without reading the file again.
 */
async function withSource(messages: string[], rels: string[], workspace: string, limit: number, allMessages: string[], maxHints: number, protect: string[] = []): Promise<string[]> {
	const out: string[] = [];
	const seen = new Set<string>();
	const cache = new Map<string, string[]>();
	let hints = 0;
	for (const message of messages) {
		out.push(message);
		const found = location(message, workspace);
		if (!found || seen.size >= SOURCE_ECHOES) continue;
		const { rel, line: lineNo } = found;
		const key = `${rel}:${lineNo}`;
		if (!rels.includes(rel) || seen.has(key)) continue;
		let source = cache.get(rel);
		if (!source) {
			try {
				source = (await fs.readFile(path.join(workspace, rel), "utf8")).split(/\r?\n/);
			} catch {
				continue;
			}
			cache.set(rel, source);
		}
		const line = source[lineNo - 1];
		if (line === undefined || line.trim() === "") continue;
		seen.add(key);
		out.push(`    ${lineNo}| ${trimLine(line)}`);
		// A hint to change the instance in a protected file would be unauthorized advice.
		const locked = portMismatches([message]).length > 0 && isProtectedPath(workspace, rel, protect);
		const hint = locked ? undefined : compileHint(message, line, source.slice(0, lineNo - 1).join("\n"), isTestbench(source.join("\n")));
		if (hint && hints < maxHints) {
			out.push(`Hint: ${hint}`);
			hints++;
		}
	}
	for (const message of allMessages) {
		const hint = diagnosticRuleHint(message);
		if (hint && hints < maxHints && !out.includes(`Hint: ${hint}`)) {
			out.push(`Hint: ${hint}`);
			hints++;
		}
	}
	if (hints < maxHints && limit > 0) {
		for (const message of allMessages) {
			const match = /^(.+?):\d+:/.exec(message);
			if (!match) continue;
			const name = match[1]!.replace(/\\/g, "/");
			const resolved = resolveInWorkspace(workspace, path.isAbsolute(name) ? path.relative(workspace, name) : name);
			if (!resolved.ok) continue;
			try {
				const count = splitLines(await fs.readFile(resolved.abs, "utf8")).length;
				if (count <= limit) continue;
				out.push(`Hint: ${resolved.rel} has ${count} lines. Fix only the reported lines with replace_lines; do not rewrite the file.`);
				break;
			} catch { /* The compiler may name a file that is no longer available. */ }
		}
	}
	return out;
}

/** The hint rules live in library/errors/ (built-in entries); these wrappers keep the old call sites. */
function compileHint(message: string, line: string, prefix: string, testbench: boolean): string | undefined {
	return compileRuleHint(message, line, prefix, testbench);
}

export function lineHint(message: string): string | undefined {
	return lineRuleHint(message);
}

export const compile: ToolSpec = {
	name: "compile",
	summary: "Compile Verilog files and report errors.",
	args: [{ name: "files", type: "string", required: true, help: "files to compile, separated by spaces" }],
	async run(args, ctx) {
		const { ok, text, files } = await compileFiles(args.files, ctx);
		if (files.length) ctx.recordInputs?.(files);
		return { ok, text };
	},
};
