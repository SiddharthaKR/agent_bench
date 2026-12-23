import { parseProblems } from "../web/src/work/problems.ts";
import type { ProjectConfig } from "./project.ts";
import { lineHint } from "./tools/compile.ts";
import { runShellCommand } from "./tools/exec.ts";
import { simHints } from "./tools/sim_hints.ts";
import { digestXilinxLog, scriptCrash, scriptCrashLead } from "./tools/xilinx_digest.ts";
import type { ToolSpec } from "./types.ts";

const MAX_OUTPUT_LINES = 80;
const MAX_PROBLEMS = 10;

export function buildProjectCommandTools(config: ProjectConfig): ToolSpec[] {
	return config.commands
		.filter((cmd) => cmd.agentTool)
		.map((cmd): ToolSpec => ({
			name: cmd.name,
			summary: `Runs the project's ${cmd.label} command: ${cmd.run}.`,
			args: [],
			async run(args, ctx) {
				if (Object.keys(args ?? {}).length > 0) {
					return { ok: false, text: "This tool takes no arguments." };
				}
				const result = await runShellCommand(cmd.run, {
					cwd: ctx.workspace,
					timeoutMs: cmd.seconds * 1000,
					signal: ctx.signal,
				});
				const combined = [result.stdout, result.stderr].filter(Boolean).join("\n");
				const allLines = combined.replace(/\r\n/g, "\n").split("\n");
				if (allLines.length > 0 && allLines[allLines.length - 1] === "") allLines.pop();
				const tail = allLines.slice(-MAX_OUTPUT_LINES);
				const allProblems = parseProblems(combined, cmd.name);
				const hasErrorProblem = allProblems.some((p) => p.severity === "error");
				const problems = allProblems.slice(0, MAX_PROBLEMS);
				// IL1: a script that stopped on a Tcl error is a failure even when Vivado exits 0.
				const crash = !result.timedOut && result.code === 0 ? scriptCrash(cmd.run, combined) : undefined;
				const ok = !crash && !result.timedOut && !result.notFound && result.code === 0 && !hasErrorProblem;

				const digest = await digestXilinxLog({
					command: cmd.run,
					output: combined,
					exitCode: result.code,
					timedOut: result.timedOut,
					timeoutSeconds: cmd.seconds,
					workspace: ctx.workspace,
					maxLines: MAX_OUTPUT_LINES,
					enabled: (ctx as { vivadoLogDigest?: boolean }).vivadoLogDigest,
				});
				const parts: string[] = crash ? [scriptCrashLead(crash, Boolean(digest), ctx.ja)] : [];
				if (digest) {
					parts.push(digest.text);
				} else {
					if (result.timedOut) parts.push(`Timed out after ${cmd.seconds} s.`);
					else parts.push(`Exit code: ${result.code ?? "none"}`);

					if (allLines.length > MAX_OUTPUT_LINES) {
						parts.push(`(showing last ${MAX_OUTPUT_LINES} of ${allLines.length} lines)`);
					}
					if (tail.length > 0) parts.push(tail.join("\n"));
				}

				if (problems.length > 0) {
					parts.push("Problems:");
					for (const p of problems) {
						const loc = p.file ? `${p.file}:${p.line}${p.column ? `:${p.column}` : ""} ` : "";
						const hint = lineHint(p.message);
						parts.push(`- ${p.severity}: ${loc}${p.message}${hint ? ` — Hint: ${hint}` : ""}`);
					}
					for (const hint of simHints(allLines)) {
						parts.push(hint);
					}
				}
				return { ok, text: parts.join("\n") };
			},
		}));
}
