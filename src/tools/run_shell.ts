// run_shell: runs one shell command in the project folder (cmd.exe on Windows, sh elsewhere).
// When "Ask me before edits" is on, the session asks the user before every call (see src/session.ts).
import type { ToolSpec } from "../types.ts";
import { runShellCommand } from "./exec.ts";
import { digestXilinxLog } from "./xilinx_digest.ts";

const MAX_LINES = 80;
const DEFAULT_SECONDS = 120;

export const runShell: ToolSpec = {
	name: "run_shell",
	summary: "Run a shell command in the project folder and see its output.",
	args: [
		{ name: "command", type: "string", required: true, help: "the command line to run" },
		{ name: "seconds", type: "number", required: false, help: `time limit, default ${DEFAULT_SECONDS}` },
	],
	async run(args, ctx) {
		const command = String(args.command ?? "").trim();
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
		if (digest) {
			return { ok: !result.timedOut && result.code === 0, text: digest.text };
		}
		const lines = raw.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
		const shown = lines.slice(-MAX_LINES);
		const head = result.timedOut ? `Timed out after ${seconds} s.` : `Exit code: ${result.code ?? "none"}`;
		const cut = lines.length > MAX_LINES ? `\n(showing the last ${MAX_LINES} of ${lines.length} lines)` : "";
		return { ok: !result.timedOut && result.code === 0, text: `${head}${cut}\n${shown.join("\n")}`.trimEnd() };
	},
};
