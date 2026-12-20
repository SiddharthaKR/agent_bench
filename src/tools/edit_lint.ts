import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Exec } from "../types.ts";
import { qualityLint } from "./lint.ts";

export type LintEngine = "verilator" | "verilator-wsl" | "builtin" | "unavailable";
export interface EditLintInput {
	workspace: string;
	rel: string;
	/** The file before the edit; undefined for a new file. */
	before: string | undefined;
	after: string;
	exec: Exec;
	/** The trusted configured lint command, e.g. ["verilator","--lint-only","-Wall","{files}"]. */
	lintCommand?: string[];
	signal?: AbortSignal;
}
export interface EditLintResult { engine: LintEngine; findings: string[]; text: string }

const WSL_DISTRO = "Ubuntu-22.04";
const TIMEOUT_MS = 20_000;
const MAX_FINDINGS = 3;
/** Verilator 4.x reports width problems as WIDTH; 5.x splits them into WIDTHEXPAND and WIDTHTRUNC. One family. */
const family = (code: string) => (/^WIDTH(?:EXPAND|TRUNC)?$/.test(code) ? "WIDTH" : /^UNUSED(?:SIGNAL|PARAM)?$/.test(code) ? "UNUSED" : code);
const WANTED = new Set(["UNDRIVEN", "WIDTH", "LATCH", "MULTIDRIVEN", "UNUSED"]);
/** Errors that come from judging one file alone, not from the edit. */
const ISOLATION_ERROR = /Cannot find file|not found|Can't resolve module|Unsupported|Syntax error|syntax error|Parsing failed|Exiting due to|Cannot open|include/i;

export interface Diagnostic { kind: "Warning" | "Error"; code: string; file: string; line: number; message: string; signal: string }

/** Reads Verilator `%Warning-CODE: file:line:col: message` lines. */
export function parseVerilator(output: string): Diagnostic[] {
	const found: Diagnostic[] = [];
	for (const line of output.split(/\r?\n/)) {
		const m = /^%(Warning|Error)(?:-([A-Z0-9_]+))?:\s*(.+?):(\d+):(?:\d+:)?\s*(.*)$/.exec(line);
		if (!m) continue;
		const message = m[5]!;
		found.push({ kind: m[1] as "Warning" | "Error", code: m[2] ?? "", file: m[3]!, line: Number(m[4]), message, signal: /'([^']+)'/.exec(message)?.[1] ?? message.replace(/\d+/g, "#") });
	}
	return found;
}

const key = (d: Diagnostic) => `${d.kind}:${family(d.code)}:${d.signal}`;

/** The command-line flags a configured lint command contributes, without the program and the file placeholder. */
function flagsOf(lintCommand: string[] | undefined): string[] {
	const configured = (lintCommand ?? []).slice(1).filter((arg) => !arg.includes("{files}") && !/^-[IDy]/.test(arg));
	const base = configured.length ? configured : ["--lint-only", "-Wall"];
	return [...(base.includes("--lint-only") ? [] : ["--lint-only"]), ...base, "-Wno-fatal", "-Wno-DECLFILENAME", "-Wno-MULTITOP"];
}

const detected = new WeakMap<Exec, Promise<{ engine: "verilator" | "verilator-wsl" | "builtin"; version?: string }>>();

/** Native verilator first, then on Windows the WSL distribution. */
export function detectEngine(exec: Exec, cwd: string): Promise<{ engine: "verilator" | "verilator-wsl" | "builtin"; version?: string }> {
	let pending = detected.get(exec);
	if (!pending) {
		pending = (async () => {
			const native = await exec("verilator", ["--version"], { cwd, timeoutMs: 10_000 }).catch(() => undefined);
			if (native && !native.notFound && native.code === 0) return { engine: "verilator" as const, version: native.stdout.trim() };
			if (process.platform === "win32") {
				const wsl = await exec("wsl.exe", wslArgs(["--version"]), { cwd, timeoutMs: 30_000 }).catch(() => undefined);
				const out = wsl?.stdout.replace(/\0/g, "").trim() ?? "";
				if (wsl && !wsl.notFound && wsl.code === 0 && /^Verilator/.test(out)) return { engine: "verilator-wsl" as const, version: out };
			}
			return { engine: "builtin" as const };
		})();
		detected.set(exec, pending);
	}
	return pending;
}

/** Prefers a Verilator 5 installed under ~/opt/oss-cad-suite or ~/.local, then the distribution's own. */
function wslArgs(args: string[]): string[] {
	const script = 'for V in "$HOME/opt/oss-cad-suite/bin/verilator" "$HOME/.local/bin/verilator" verilator; do if command -v "$V" >/dev/null 2>&1; then exec "$V" "$@"; fi; done; exit 127';
	return ["-d", WSL_DISTRO, "-e", "bash", "-lc", script, "_", ...args];
}

async function lintOne(engine: "verilator" | "verilator-wsl", exec: Exec, dir: string, name: string, flags: string[], signal?: AbortSignal): Promise<Diagnostic[] | undefined> {
	const args = [...flags, name];
	const r = engine === "verilator"
		? await exec("verilator", args, { cwd: dir, timeoutMs: TIMEOUT_MS, signal })
		: await exec("wsl.exe", wslArgs(args), { cwd: dir, timeoutMs: TIMEOUT_MS, signal });
	if (r.notFound || r.timedOut) return undefined;
	return parseVerilator(`${r.stderr}\n${r.stdout}`.replace(/\0/g, ""));
}

const sourceLine = (text: string, line: number) => (text.replace(/\r\n?/g, "\n").split("\n")[line - 1] ?? "").trimEnd();
const identifiers = (text: string, name: string) => new RegExp(`(?<![\\w$])${name.replace(/\$/g, "\\$")}(?![\\w$])`, "g");

function format(d: Diagnostic, rel: string, after: string): string {
	const tag = d.kind === "Warning" ? `%Warning-${d.code}` : "%Error";
	return `Lint: ${rel}:${d.line}: ${tag}: ${d.message}\n    ${d.line}| ${sourceLine(after, d.line)}`;
}

const LIMITED = "Lint: limited coverage - Verilator is not available here, so only built-in checks ran; this is not a clean lint.";

export async function editLintFindings(input: EditLintInput): Promise<EditLintResult> {
	const { rel, before, after, exec, workspace } = input;
	const engine = await detectEngine(exec, workspace);
	if (engine.engine === "builtin") {
		const old = new Set(before === undefined ? [] : qualityLint(before).map((f) => `${f.rule}:${f.message}`));
		const fresh = qualityLint(after).filter((f) => (f.rule === "latch" || f.rule === "multi-driver") && !old.has(`${f.rule}:${f.message}`)).slice(0, MAX_FINDINGS);
		const findings = fresh.map((f) => `Lint: ${rel}:${f.line}: ${f.message}\n    ${f.line}| ${sourceLine(after, f.line)}`);
		return { engine: "builtin", findings, text: [...findings, LIMITED].join("\n") };
	}
	const name = path.basename(rel);
	const temp = await mkdtemp(path.join(os.tmpdir(), "edit-lint-"));
	try {
		const flags = flagsOf(input.lintCommand);
		const run = async (sub: string, text: string) => {
			const dir = path.join(temp, sub);
			await mkdir(dir, { recursive: true });
			await writeFile(path.join(dir, name), text);
			return lintOne(engine.engine as "verilator" | "verilator-wsl", exec, dir, name, flags, input.signal);
		};
		const [now, was] = await Promise.all([run("after", after), before === undefined ? Promise.resolve([] as Diagnostic[]) : run("before", before)]);
		if (!now || !was) return { engine: "unavailable", findings: [], text: LIMITED };
		const known = new Set(was.map(key));
		const priorUnused = new Set(was.filter((d) => family(d.code) === "UNUSED").map((d) => d.signal));
		const newFile = before === undefined;
		const fresh: Diagnostic[] = [];
		const seen = new Set<string>();
		for (const d of now) {
			const k = key(d);
			if (known.has(k) || seen.has(k)) continue;
			if (d.kind === "Error") { if (ISOLATION_ERROR.test(d.message)) continue; }
			else {
				const fam = family(d.code);
				if (!WANTED.has(fam)) continue;
				// A 1-bit flag widened inside arithmetic (cnt + inc) is the usual, correct idiom.
				if (fam === "WIDTH" && /generates 1 bits\b/.test(d.message)) continue;
				if (newFile && fam !== "UNDRIVEN" && fam !== "MULTIDRIVEN" && fam !== "LATCH") continue;
				// An unused signal matters only if the edit stopped using something that was used before.
				if (fam === "UNUSED" && (priorUnused.has(d.signal) || (before !== undefined && (before.match(identifiers(before, d.signal))?.length ?? 0) < 2))) continue;
			}
			seen.add(k);
			fresh.push(d);
		}
		// Real design problems first: undriven and multi-driven outputs before width and unused noise.
		const rank = (d: Diagnostic) => ({ UNDRIVEN: 0, MULTIDRIVEN: 1, LATCH: 2, WIDTH: 3, UNUSED: 4 } as Record<string, number>)[family(d.code)] ?? 5;
		const findings = fresh.sort((a, b) => rank(a) - rank(b) || a.line - b.line).slice(0, MAX_FINDINGS).map((d) => format(d, rel, after));
		return { engine: engine.engine, findings, text: findings.join("\n") };
	} catch {
		return { engine: "unavailable", findings: [], text: LIMITED };
	} finally {
		await rm(temp, { recursive: true, force: true }).catch(() => undefined);
	}
}
