// run_shell: runs one shell command in the project folder (cmd.exe on Windows, sh elsewhere).
// When "Ask me before edits" is on, the session asks the user before every call (see src/session.ts).
import type { ToolSpec } from "../types.ts";
import { runShellCommand } from "./exec.ts";
import { digestXilinxLog, scriptCrash, scriptCrashLead } from "./xilinx_digest.ts";

const MAX_LINES = 80;
/** Vivado project/XML/JSON lines can be thousands of characters, so lines alone do not bound the context cost. */
const MAX_CHARS = 8000;
const DEFAULT_SECONDS = 120;

/** The full shell text a run_shell call will run: the command line, then any multi-line body. */
export function shellCommandText(args: Record<string, unknown>): string {
	return [args.command, args.content].map((part) => String(part ?? "").trim()).filter(Boolean).join("\n");
}

export const runShell: ToolSpec = {
	name: "run_shell",
	summary: "Run a shell command in the project folder and see its output.",
	args: [
		{ name: "command", type: "string", required: false, help: "the command line to run (or put a multi-line script after ---)" },
		{ name: "seconds", type: "number", required: false, help: `time limit, default ${DEFAULT_SECONDS}` },
	],
	body: { help: "optional multi-line script; runs after the command line, or alone when there is none" },
	async run(args, ctx) {
		// Models often send a multi-line script as the body; join it to the command line (heredocs keep working).
		const command = shellCommandText(args);
		if (!command) return { ok: false, text: "Give a command to run." };
		const seconds = Number(args.seconds) > 0 ? Number(args.seconds) : DEFAULT_SECONDS;
		const result = await runShellCommand(command, { cwd: ctx.workspace, timeoutMs: seconds * 1000, signal: ctx.signal });
		const raw = [result.stdout, result.stderr].filter(Boolean).join("\n");
		const digest = await digestXilinxLog({
			command,
			output: raw,
			exitCode: result.code,
			timedOut: result.timedOut,
			timeoutSeconds: seconds,
			workspace: ctx.workspace,
			maxLines: MAX_LINES,
			enabled: (ctx as { vivadoLogDigest?: boolean }).vivadoLogDigest,
		});
		// IL1: a script that stopped on a Tcl error is a failure even when Vivado exits 0; the error goes first.
		const crash = !result.timedOut && result.code === 0 ? scriptCrash(command, raw) : undefined;
		const lead = crash ? `${scriptCrashLead(crash, Boolean(digest), ctx.ja)}\n` : "";
		if (digest) {
			return { ok: !crash && !result.timedOut && result.code === 0, text: `${lead}${digest.text}` };
		}
		const lines = raw.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
		let shown = lines.slice(-MAX_LINES).join("\n");
		const head = result.timedOut ? `Timed out after ${seconds} s.` : `Exit code: ${result.code ?? "none"}`;
		let cut = lines.length > MAX_LINES ? `\n(showing the last ${MAX_LINES} of ${lines.length} lines)` : "";
		if (shown.length > MAX_CHARS) {
			cut += `\n(showing the last ${MAX_CHARS} of ${shown.length} characters)`;
			shown = shown.slice(-MAX_CHARS);
		}
		return { ok: !crash && !result.timedOut && result.code === 0, text: `${lead}${head}${cut}\n${shown}`.trimEnd() };
	},
};
