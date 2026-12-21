import { readFile, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../config.ts";
import type { QualityCommands } from "../shared/api.ts";
import type { CommandConfig, Exec } from "../types.ts";
import { realExec } from "./exec.ts";
import { qualityLint, type LintFinding } from "./lint.ts";
import { checkInterface } from "./interface.ts";

export interface QualityFinding extends LintFinding {
	file: string;
}

export interface QualityReport {
	pass: boolean;
	findings: QualityFinding[];
	ran: string[];
	/** Selected checks that could not run (not configured or not installed). Only with an explicit selection. */
	unavailable: string[];
	text: string;
}

export type QualityCheck = "verilator" | "synth" | "iverilog";

const FAIL_CODES = new Set(["LATCH", "MULTIDRIVEN", "BLKSEQ", "COMBDLY", "WIDTH", "UNDRIVEN", "CASEINCOMPLETE"]);

function toolFailureFinding(defaultFile: string, rule: string, output: string, timedOut: boolean, label: string): QualityFinding {
	const lines = output.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
	const errorLine = lines.find(line => /error/i.test(line)) ?? lines.find(line => !/warning:/i.test(line)) ?? lines[0];
	const message = errorLine || (timedOut ? `${label} timed out.` : `${label} failed.`);
	const loc = /^(?:%Error:\s*)?(.*?):(\d+):(?:\d+:)?\s*(.*)/.exec(message);
	if (loc) return { file: loc[1]!, line: Number(loc[2]), rule, severity: "error", message: loc[3]!.trim() || message };
	return { file: defaultFile, line: 1, rule, severity: "error", message };
}

export async function qualityReport(files: string[], options: { spec?: string; commands?: QualityCommands & Partial<CommandConfig>; configRoot?: string; exec?: Exec; cwd?: string; print?: (text: string) => void; checks?: readonly QualityCheck[] } = {}): Promise<QualityReport> {
	if (!files.length) throw new Error("Give at least one RTL file.");
	const cwd = options.cwd ?? process.cwd();
	const findings: QualityFinding[] = [];
	const spec = options.spec === undefined ? undefined : await readFile(path.resolve(cwd, options.spec), "utf8");
	for (const file of files) {
		const source = await readFile(path.resolve(cwd, file), "utf8");
		if (spec !== undefined) findings.push(...checkInterface(spec, source).map(message => ({ file, line: 1, rule: "interface", severity: "error" as const, message })));
		findings.push(...qualityLint(source).map(f => ({ file, ...f })));
	}
	const ran: string[] = [];
	const unavailable: string[] = [];
	// REL3-H lint: without a selection every configured tool runs as before; with one, only the selected tools launch.
	const selected = options.checks;
	const exec = options.exec ?? realExec;
	const commands = options.commands ?? (await loadConfig(options.configRoot ?? fileURLToPath(new URL("../../", import.meta.url)))).commands;
	const temporary = await mkdtemp(path.join(os.tmpdir(), "rtl-quality-"));
	try {
		const icarus = commands.compile?.length ? [...commands.compile] : ["iverilog", "-g2012", "-o", "{out}", "{files}"];
		if (!icarus.includes("-Wall")) icarus.splice(1, 0, "-Wall");
		for (const [name, template] of [["verilator", commands.lint], ["synth", commands.synth], ["iverilog", icarus]] as const) {
			if (selected && !selected.includes(name)) continue;
			if (!template?.length) { if (selected) unavailable.push(name); continue; }
			const expanded = template.flatMap(part => part === "{files}" ? files : [part.replaceAll("{files}", files.map(file => `"${file.replaceAll("\\", "/").replaceAll('"', '\\"')}"`).join(" ")).replaceAll("{out}", path.join(temporary, "lint.out"))]);
			const result = await exec(expanded[0]!, expanded.slice(1), { cwd, timeoutMs: 10000 });
			if (result.notFound) { if (selected) unavailable.push(name); continue; }
			ran.push(name);
			const output = `${result.stdout}\n${result.stderr}`;
			if (name === "synth") {
				if (result.code !== 0 || result.timedOut) findings.push(toolFailureFinding(files[0]!, "synth", output, result.timedOut, "Synthesis"));
			} else if (name === "verilator") {
				let hasVerilatorError = false;
				for (const m of output.matchAll(/%Warning-([\w]+):[^\S\r\n]*([^\r\n]*)/g)) {
					const location = /^(.*?):(\d+):(?:\d+:)?\s*(.*)/.exec(m[2]!);
					const severity = FAIL_CODES.has(m[1]!) ? "error" : "note";
					if (severity === "error") hasVerilatorError = true;
					findings.push({ file: location?.[1] ?? files[0]!, line: Number(location?.[2] ?? 1), rule: `verilator:${m[1]}`, severity, message: (location?.[3] ?? m[2]!).trim() });
				}
				if ((result.code !== 0 || result.timedOut) && !hasVerilatorError) {
					findings.push(toolFailureFinding(files[0]!, "verilator", output, result.timedOut, "Verilator"));
				}
			} else {
				for (const line of output.split(/\r?\n/)) {
					const m = /^(.*?):(\d+):\s*warning:\s*(.*)/i.exec(line);
					if (m) findings.push({ file: m[1]!, line: Number(m[2]), rule: "iverilog", severity: "note", message: m[3]!.trim() });
					else if (/^\s*warning:/i.test(line)) findings.push({ file: files[0]!, line: 1, rule: "iverilog", severity: "note", message: line.replace(/^\s*warning:\s*/i, "").trim() });
				}
				if (result.code !== 0 || result.timedOut) {
					findings.push(toolFailureFinding(files[0]!, "iverilog", output, result.timedOut, "Icarus Verilog"));
				}
			}
		}
	} finally {
		await rm(temporary, { recursive: true, force: true });
	}
	// A requested check that did not run cannot be passed by the checks that did.
	const pass = !findings.some(f => f.severity === "error") && !unavailable.length;
	const summary = `${pass ? "QUALITY PASS" : findings.length ? `QUALITY FAIL (${findings.length} findings)` : "QUALITY INCOMPLETE"}`;
	const tools = ran.join(", ") || (selected ? "built-in text checks only" : "none");
	const text = [...findings.map(f => `${f.file}:${f.line}: ${f.rule}: ${f.message}`), `Tools: ${tools}`, ...(unavailable.length ? [`Unavailable: ${unavailable.join(", ")} (requested, could not run)`] : []), summary].join("\n");
	(options.print ?? console.log)(text);
	return { pass, findings, ran, unavailable, text };
}
