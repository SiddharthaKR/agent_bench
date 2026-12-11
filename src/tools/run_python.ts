// run_python: runs one Python script from the project folder. Arguments go to the interpreter as an
// argv array, never through a shell string.
import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import type { ToolSpec } from "../types.ts";
import { resolveInWorkspace } from "./paths.ts";

const MAX_LINES = 80;
const MAX_CHARS = 200_000;
const DEFAULT_SECONDS = 120;
const MAX_SECONDS = 1800;
const NOT_FOUND = "Python not found; set AGENT_BENCH_PYTHON to the interpreter path.";

interface Interpreter { command: string; prefix: string[] }
interface Captured { code: number | null; output: string; timedOut: boolean; spawnError?: string }

function capture(command: string, argv: string[], cwd: string, timeoutMs: number, signal?: AbortSignal): Promise<Captured> {
	return new Promise((resolve) => {
		let output = "";
		let timedOut = false;
		let done = false;
		let child: ReturnType<typeof spawn>;
		const finish = (result: Captured) => {
			if (done) return;
			done = true;
			clearTimeout(timer);
			signal?.removeEventListener("abort", stop);
			resolve(result);
		};
		const stop = () => { try { child.kill(); } catch { /* already gone */ } };
		const timer = setTimeout(() => { timedOut = true; stop(); }, timeoutMs);
		try {
			child = spawn(command, argv, { cwd, shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
		} catch (err) {
			finish({ code: null, output, timedOut: false, spawnError: String(err) });
			return;
		}
		const append = (chunk: Buffer) => { output = (output + chunk.toString("utf8")).slice(-MAX_CHARS); };
		child.stdout?.on("data", append);
		child.stderr?.on("data", append);
		child.on("error", (err) => finish({ code: null, output, timedOut, spawnError: err.message }));
		child.on("close", (code) => finish({ code, output, timedOut }));
		if (signal?.aborted) stop();
		else signal?.addEventListener("abort", stop, { once: true });
	});
}

async function findPython(cwd: string, signal?: AbortSignal): Promise<Interpreter | undefined> {
	const fromEnv = process.env.AGENT_BENCH_PYTHON?.trim();
	const candidates: Interpreter[] = fromEnv
		? [{ command: fromEnv, prefix: [] }]
		: [
			{ command: "python3", prefix: [] },
			{ command: "python", prefix: [] },
			...(process.platform === "win32" ? [{ command: "py", prefix: ["-3"] }] : []),
		];
	for (const candidate of candidates) {
		// The Windows Store alias stub fails or prints nothing, so it counts as missing.
		const probe = await capture(candidate.command, [...candidate.prefix, "--version"], cwd, 10_000, signal);
		if (!probe.spawnError && probe.code === 0 && !probe.timedOut && probe.output.trim()) return candidate;
	}
	return undefined;
}

/** Splits on spaces; double quotes keep a value with spaces together. */
function splitArgs(text: string): string[] {
	const out: string[] = [];
	for (const match of text.matchAll(/"([^"]*)"|(\S+)/g)) out.push(match[1] ?? match[2]!);
	return out;
}

export const runPython: ToolSpec = {
	name: "run_python",
	summary: "Run a Python script from the project folder and see its output.",
	args: [
		{ name: "script", type: "string", required: true, help: "path to a .py file, relative to the project folder" },
		{ name: "args", type: "string", required: false, help: "arguments for the script, separated by spaces" },
		{ name: "seconds", type: "number", required: false, help: `time limit, default ${DEFAULT_SECONDS}, at most ${MAX_SECONDS}` },
	],
	async run(args, ctx) {
		const script = String(args.script ?? "").trim();
		if (!script) return { ok: false, text: "Give a .py script to run." };
		if (!script.toLowerCase().endsWith(".py")) return { ok: false, text: `${script} is not a .py file.` };
		const resolved = resolveInWorkspace(ctx.workspace, script);
		if (!resolved.ok) return { ok: false, text: resolved.text };
		let isFile = false;
		try { isFile = statSync(resolved.abs).isFile(); } catch { /* missing */ }
		if (!isFile) return { ok: false, text: `The script ${resolved.rel} does not exist.` };
		const requested = Number(args.seconds);
		const seconds = Math.min(requested > 0 ? requested : DEFAULT_SECONDS, MAX_SECONDS);
		const python = await findPython(ctx.workspace, ctx.signal);
		if (!python) return { ok: false, text: NOT_FOUND };
		const argv = [...python.prefix, resolved.abs, ...(typeof args.args === "string" ? splitArgs(args.args) : [])];
		const result = await capture(python.command, argv, ctx.workspace, seconds * 1000, ctx.signal);
		if (result.spawnError) return { ok: false, text: `Could not start Python: ${result.spawnError}` };
		const lines = result.output.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
		const shown = lines.slice(-MAX_LINES);
		const head = result.timedOut ? `Timed out after ${seconds} s.` : `Exit code: ${result.code ?? "none"}`;
		const cut = lines.length > MAX_LINES ? `\n(showing the last ${MAX_LINES} of ${lines.length} lines)` : "";
		return { ok: !result.timedOut && result.code === 0, text: `${head}${cut}\n${shown.join("\n")}`.trimEnd() };
	},
};
