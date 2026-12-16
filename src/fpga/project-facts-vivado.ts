/**
 * REL2-X optional Vivado stage. Generates a read-only Tcl into a scratch directory and runs it in batch
 * mode only when Vivado exists. The Tcl never saves, writes, exports, upgrades or edits anything; a test
 * enforces that. Vivado's own log and journal are redirected into the scratch directory.
 */
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { findVivado } from "./vivado-loop.ts";
import type { ProjectFacts, VivadoFacts } from "./project-facts.ts";

const fwd = (p: string): string => p.replace(/\\/g, "/");

export function generateInspectTcl(xprPath: string): string {
	return [
		"# Agent Bench read-only project inspection. No save, write, export or edit commands.",
		`open_project -read_only {${fwd(xprPath)}}`,
		'puts "AB_PART [get_property PART [current_project]]"',
		'puts "AB_TOP [get_property TOP [current_fileset]]"',
		"foreach fs [get_filesets] {",
		"  if {[get_property FILESET_TYPE $fs] in {DesignSrcs SimulationSrcs}} {",
		"    foreach f [get_files -compile_order sources -used_in [expr {[get_property FILESET_TYPE $fs] eq \"DesignSrcs\" ? \"synthesis\" : \"simulation\"}] -of_objects $fs] {",
		'      puts "AB_ORDER $fs $f"',
		"    }",
		"  }",
		"}",
		"report_compile_order -fileset [current_fileset]",
		"foreach ip [get_ips] {",
		'  puts "AB_IP $ip upgrade=[get_property UPGRADE_VERSIONS $ip]"',
		"}",
		"foreach f [get_files] {",
		'  puts "AB_FILE $f"',
		"}",
		"close_project",
		'puts "AB_DONE"',
		"",
	].join("\n");
}

export function parseInspectOutput(text: string): VivadoFacts {
	// Warnings (including critical warnings) are diagnostics, not Tcl failures.
	const fatal = /^\s*ERROR:.*$/m.exec(text)?.[0].trim();
	if (fatal) return { ran: false, error: fatal };
	const done = /^AB_DONE\s*$/m.test(text);
	if (!done) {
		const err = /^(?:ERROR|CRITICAL WARNING):.*$/m.exec(text)?.[0];
		return { ran: false, error: err ?? "Vivado produced no inspection output" };
	}
	const compileOrder: string[] = [];
	const ipStatus: Record<string, string> = {};
	const files: string[] = [];
	for (const line of text.split(/\r?\n/)) {
		const order = /^AB_ORDER (\S+) (.+?)\s*$/.exec(line);
		if (order) { compileOrder.push(`${order[1]}:${order[2]}`); continue; }
		const ip = /^AB_IP (\S+)(?: locked=\S*)? upgrade=(.*?)\s*$/.exec(line);
		if (ip) {
			// A read-only open reports every IP as locked, so lock state is not evidence; only upgrades are.
			const upgrade = ip[2]!.trim();
			ipStatus[ip[1]!] = upgrade ? `upgrade to ${upgrade} available` : "up to date";
			continue;
		}
		const file = /^AB_FILE (.+?)\s*$/.exec(line);
		if (file) files.push(file[1]!);
	}
	return { ran: true, compileOrder, ipStatus, files };
}

export interface ExecResult { code: number | null; output: string; timedOut: boolean }
export type ExecFn = (bin: string, args: string[], cwd: string, timeoutMs: number) => Promise<ExecResult>;

const defaultExec: ExecFn = (bin, args, cwd, timeoutMs) => new Promise((resolve) => {
	const quote = (s: string): string => (/\s/.test(s) ? `"${s}"` : s);
	const child = process.platform === "win32"
		? spawn(quote(bin), args.map(quote), { cwd, shell: true, windowsHide: true })
		: spawn(bin, args, { cwd });
	let output = "";
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		if (process.platform === "win32" && child.pid) spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { windowsHide: true });
		else child.kill("SIGKILL");
	}, timeoutMs);
	child.stdout?.on("data", (d) => { output += d; });
	child.stderr?.on("data", (d) => { output += d; });
	child.on("error", (e) => { clearTimeout(timer); resolve({ code: null, output: `${output}\nERROR: ${e.message}`, timedOut }); });
	child.on("close", (code) => { clearTimeout(timer); resolve({ code, output, timedOut }); });
});

export interface StageOptions {
	vivado?: string;
	scratchDir: string;
	timeoutMs?: number;
	exec?: ExecFn;
	env?: NodeJS.ProcessEnv;
	/** false: do not look for an installed Vivado when `vivado` is undefined. */
	search?: boolean;
}

export async function runVivadoStage(xprPath: string, options: StageOptions): Promise<VivadoFacts> {
	const bin = "vivado" in options ? options.vivado : options.search === false ? undefined : findVivado(options.env);
	const resolved = bin ?? (options.search === false ? undefined : findVivado(options.env));
	if (!resolved) return { ran: false, error: "vivado stage unavailable: Vivado was not found" };
	const timeoutMs = options.timeoutMs ?? 120_000;
	const dir = path.join(options.scratchDir, "project-inspect");
	await mkdir(dir, { recursive: true });
	const tclFile = path.join(dir, "inspect.tcl");
	await writeFile(tclFile, generateInspectTcl(xprPath));
	const args = ["-mode", "batch", "-source", fwd(tclFile), "-log", fwd(path.join(dir, "vivado.log")), "-journal", fwd(path.join(dir, "vivado.jou")), "-notrace"];
	let result: ExecResult;
	try {
		result = await (options.exec ?? defaultExec)(resolved, args, options.scratchDir, timeoutMs);
	} catch (error) {
		return { ran: false, error: `vivado stage launch failed: ${String(error)}` };
	}
	const diagnostic = /^\s*ERROR:.*$/m.exec(result.output)?.[0].trim();
	if (result.timedOut || result.code !== 0) {
		const reason = result.timedOut ? `vivado stage timed out after ${timeoutMs} ms` : `Vivado exited ${result.code ?? "without an exit code"}`;
		return { ran: false, error: `${reason}${diagnostic ? `: ${diagnostic}` : ""}` };
	}
	const parsed = parseInspectOutput(result.output);
	return parsed;
}

/** Fold the Vivado stage into offline facts. A stage that did not run adds an unknown and changes nothing else. */
export function mergeVivadoFacts(facts: ProjectFacts, v: VivadoFacts): ProjectFacts {
	if (!v.ran) {
		const msg = v.error?.startsWith("vivado stage") ? v.error : `vivado stage failed: ${v.error ?? "unknown error"}`;
		return { ...facts, vivado: v, unknowns: [...facts.unknowns, msg] };
	}
	const ips = facts.ips.map((ip) => ({ ...ip, status: v.ipStatus?.[ip.name] ?? ip.status }));
	const unknowns = facts.unknowns.filter((u) => {
		if (/^IP status/.test(u)) return facts.ips.some(ip => v.ipStatus?.[ip.name] === undefined);
		if (/^compile order/.test(u)) return !v.compileOrder?.length;
		return true;
	});
	return { ...facts, ips, vivado: v, unknowns };
}
