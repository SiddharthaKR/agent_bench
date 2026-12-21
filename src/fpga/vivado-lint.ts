// REL3-H lint: native Vivado RTL Linter (synth_design -lint) on a project's own design source set.
// The harness owns the Tcl: it opens the project read-only and runs only the linter. It never launches runs,
// synthesizes, simulates, implements, writes a bitstream, regenerates IP or saves the project.
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { killTree, spawnShell } from "../tools/exec.ts";
import { findVivado } from "./vivado-loop.ts";
import type { ProjectFacts } from "./project-facts.ts";

/** Arguments: <xpr> <top>. The part and fileset come from the project itself. */
export const VIVADO_LINT_TCL = [
	"# Agent Bench: native Vivado RTL lint only. Opens the project read-only and runs the linter, nothing else.",
	"set xpr [lindex $argv 0]",
	"set top [lindex $argv 1]",
	"open_project -read_only $xpr",
	"set part [get_property PART [current_project]]",
	'puts "AB_LINT fileset=[get_property NAME [current_fileset]] top=$top part=$part"',
	"synth_design -top $top -part $part -lint",
	"close_project",
	'puts "AB_DONE"',
	"",
].join("\n");

export interface VivadoLintFinding { rule: string; severity: string; message: string; rtlName?: string; hierarchy?: string; file?: string; line?: number }
export interface VivadoLintParse { finished: boolean; total?: number; findings: VivadoLintFinding[]; version?: string; fileset?: string; part?: string; errors: string[] }

/** Parses the 2025.2 batch transcript: "[Synth 37-nn] [RULE]message", then "RTL Name ..., Hierarchy ..., File ..., Line n." */
export function parseVivadoLint(text: string): VivadoLintParse {
	const lines = text.split(/\r?\n/);
	const findings: VivadoLintFinding[] = [];
	const errors: string[] = [];
	for (let i = 0; i < lines.length; i++) {
		const m = /^(WARNING|ERROR|CRITICAL WARNING|INFO): \[Synth 37-\d+\] \[([A-Za-z0-9_-]+)\]\s*(.*?)\s*$/.exec(lines[i]!);
		if (!m) {
			if (/^ERROR: /.test(lines[i]!)) errors.push(lines[i]!.trim());
			continue;
		}
		const finding: VivadoLintFinding = { rule: m[2]!, severity: m[1]!, message: m[3]! };
		const where = lines[i + 1] ?? "";
		const field = (name: string) => new RegExp(`${name} '([^']*)'`).exec(where)?.[1];
		const rtlName = field("RTL Name"), hierarchy = field("Hierarchy"), file = field("File");
		const line = /Line (\d+)/.exec(where)?.[1];
		if (rtlName !== undefined) finding.rtlName = rtlName;
		if (hierarchy !== undefined) finding.hierarchy = hierarchy;
		if (file !== undefined) finding.file = file;
		if (line !== undefined) finding.line = Number(line);
		findings.push(finding);
	}
	const total = /Total of (\d+) linter message\(s\)/.exec(text)?.[1];
	const header = /^AB_LINT fileset=(\S+) top=\S+ part=(\S+)/m.exec(text);
	return {
		finished: /\[Synth 37-45\] Linter Run Finished!/.test(text) && /^AB_DONE$/m.test(text),
		...(total !== undefined ? { total: Number(total) } : {}),
		findings, errors,
		...(/Vivado v(\d{4}\.\d+)/.exec(text) ? { version: /Vivado v(\d{4}\.\d+)/.exec(text)![1] } : {}),
		...(header ? { fileset: header[1], part: header[2] } : {}),
	};
}

export type VivadoLintStatus = "clean" | "findings" | "unavailable" | "inconclusive";

/** One verdict: only a finished run whose message count matches the parsed findings is conclusive. Exit 0 alone proves nothing. */
export function vivadoLintVerdict(code: number | null, parsed: VivadoLintParse): { status: VivadoLintStatus; reason?: string } {
	if (!parsed.finished) return { status: "inconclusive", reason: parsed.errors[0] ?? `the linter did not report that it finished (exit ${code})` };
	if (parsed.total === undefined) return { status: "inconclusive", reason: "no linter message count" };
	if (parsed.total !== parsed.findings.length) return { status: "inconclusive", reason: `Vivado counted ${parsed.total} linter messages but ${parsed.findings.length} were read` };
	if (code !== 0) return { status: "inconclusive", reason: `Vivado exited with ${code}` };
	return parsed.total ? { status: "findings" } : { status: "clean" };
}

export interface VivadoLintRun { status: VivadoLintStatus; text: string; findings: VivadoLintFinding[] }

/** Runs the linter on `root` (an isolated copy), for project `xpr` (root-relative) and design `top`. */
export async function runVivadoLint(root: string, xpr: string, top: string, options: { signal?: AbortSignal; timeoutMs?: number; vivado?: string } = {}): Promise<VivadoLintRun> {
	const scope = `${top} in ${xpr}`;
	if (!/^[A-Za-z_][\w$]*$/.test(top)) return { status: "inconclusive", text: `Vivado lint: ${top} is not a module name.`, findings: [] };
	const vivado = options.vivado ?? findVivado();
	if (!vivado) return { status: "unavailable", text: `Vivado RTL lint of ${scope}: unavailable. Vivado was not found (set VIVADO_BIN or add it to PATH). No other linter was run in its place.`, findings: [] };
	const work = await mkdtemp(path.join(tmpdir(), "vivado-lint-"));
	try {
		const script = path.join(work, "lint.tcl");
		await writeFile(script, VIVADO_LINT_TCL);
		const quote = (s: string) => process.platform === "win32" ? `"${s}"` : `'${s.replace(/'/g, "'\\''")}'`;
		const args = ["-mode", "batch", "-source", script, "-nojournal", "-log", path.join(work, "vivado.log"), "-notrace", "-tclargs", path.resolve(root, xpr), top];
		const child = spawnShell([vivado, ...args].map(quote).join(" "), work);
		let out = "";
		child.stdout.setEncoding("utf8").on("data", (d: string) => { out += d; });
		child.stderr.setEncoding("utf8").on("data", (d: string) => { out += d; });
		let stopped: "timeout" | "cancelled" | undefined;
		const stop = (why: "timeout" | "cancelled") => { stopped ??= why; void killTree(child); };
		const timer = setTimeout(() => stop("timeout"), options.timeoutMs ?? 900_000);
		const onAbort = () => stop("cancelled");
		if (options.signal?.aborted) onAbort(); else options.signal?.addEventListener("abort", onAbort, { once: true });
		const code = await new Promise<number | null>((resolve) => { child.on("error", () => resolve(null)); child.on("close", (c) => resolve(c)); });
		clearTimeout(timer);
		options.signal?.removeEventListener("abort", onAbort);
		if (stopped) return { status: "inconclusive", text: `Vivado RTL lint of ${scope}: ${stopped === "timeout" ? "timed out" : "cancelled"}. No result.`, findings: [] };
		const parsed = parseVivadoLint(out);
		const verdict = vivadoLintVerdict(code, parsed);
		const rel = (file?: string) => file ? path.relative(root, file).split(path.sep).join("/") : "?";
		const shown = parsed.findings.map((f) => `${rel(f.file)}:${f.line ?? "?"}: vivado:${f.rule} ${f.severity}: ${f.message}${f.hierarchy ? ` (hierarchy ${f.hierarchy}${f.rtlName ? `, ${f.rtlName}` : ""})` : ""}`);
		const head = `Vivado RTL lint${parsed.version ? ` (Vivado ${parsed.version})` : ""} of ${scope}${parsed.fileset ? `, source set ${parsed.fileset}` : ""}${parsed.part ? `, part ${parsed.part}` : ""}:`;
		const result = verdict.status === "clean" ? "Result: clean (0 linter messages)."
			: verdict.status === "findings" ? `Result: ${parsed.total} linter message(s).`
			: `Result: inconclusive: ${verdict.reason}. This is not a clean result.`;
		return { status: verdict.status, text: [head, ...shown, result].join("\n"), findings: parsed.findings };
	} finally {
		await rm(work, { recursive: true, force: true });
	}
}

/**
 * Copies the project file and its active design sources into a temporary folder with the same relative layout, so
 * the linter never runs on the user's own project. Refuses inputs outside the folder, IP and block designs.
 */
export async function stageLintProject(facts: ProjectFacts): Promise<{ ok: true; root: string } | { ok: false; text: string }> {
	if (!facts.xpr) return { ok: false, text: "No Vivado project (.xpr) was found, so Vivado lint has no design to read." };
	if (facts.ips.length || facts.blockDesigns.length) return { ok: false, text: `${facts.xpr} uses IP or block designs, whose output products an isolated copy does not reproduce. Vivado lint was not run.` };
	const xprDir = path.posix.dirname(facts.xpr);
	const design = facts.filesets.find((s) => s.type === "DesignSrcs" && s.name === facts.designSet) ?? facts.filesets.find((s) => s.type === "DesignSrcs");
	const files = [facts.xpr, ...(design?.files ?? []).map((f) => path.posix.normalize(path.posix.join(xprDir, f.path)))];
	const outside = files.filter((f) => f.startsWith("../") || path.posix.isAbsolute(f));
	if (outside.length) return { ok: false, text: `These project inputs are outside the open folder: ${outside.join(", ")}. Vivado lint was not run.` };
	const root = await mkdtemp(path.join(tmpdir(), "vivado-lint-project-"));
	for (const file of files) {
		await mkdir(path.join(root, path.posix.dirname(file)), { recursive: true });
		await copyFile(path.join(facts.root, file), path.join(root, file));
	}
	return { ok: true, root };
}
