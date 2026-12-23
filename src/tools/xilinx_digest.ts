import * as fs from "node:fs/promises";
import * as path from "node:path";

const XILINX_TOOL_RE = /(?:^|[\s"'\\/])(vivado|vitis_hls|vitis|v\+\+|xsim|xelab|xvlog|xvhdl|xsct|xsdb)(?:\.(?:bat|cmd|exe))?(?=$|[\s"'])/i;
const BANNER_OR_MSG_RE = /(?:\*{3,}\s*Vivado\b|^\s*#\s*Start of session at:|Copyright 1986-\d{4} Xilinx|Advanced Micro Devices, Inc\.|^(?:ERROR|CRITICAL WARNING):\s*\[)/m;

const ERROR_LINE_RE = /^(?:ERROR:|Error:\s*\$error\b)/;
const CRITICAL_LINE_RE = /^CRITICAL WARNING:/;
const WARNING_LINE_RE = /^WARNING:/;
const ASSERT_LINE_RE = /\bAssertion\b|\$error\b|\$fatal\b|\bFAIL\b/;
const TIMING_LINE_RE = /\b(?:WNS|TNS|WHS|THS)\b|Timing constraints are not met/i;
const MSG_ID_RE = /\[([A-Za-z0-9_]+-\d+)\]\s*(.*)$/;

const DIGEST_CAP = 60;
const TAIL_LINES = 10;
const BEFORE_CONTEXT = 2;
const AFTER_CONTEXT = 3;

function pad(n: number): string {
	return String(n).padStart(2, "0");
}

function timestamp(now: Date): string {
	return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

export function detectXilinxTool(command: string): string | undefined {
	const match = XILINX_TOOL_RE.exec(command);
	if (!match) return undefined;
	const raw = match[1]!.toLowerCase();
	return raw === "v++" ? "vpp" : raw;
}

export function isXilinxCommandOrOutput(command: string, output: string): boolean {
	return detectXilinxTool(command) !== undefined || BANNER_OR_MSG_RE.test(output);
}

function isMatchedLine(trimmed: string): boolean {
	return ERROR_LINE_RE.test(trimmed)
		|| CRITICAL_LINE_RE.test(trimmed)
		|| ASSERT_LINE_RE.test(trimmed)
		|| TIMING_LINE_RE.test(trimmed);
}

function dedupKey(trimmed: string): string {
	const msg = MSG_ID_RE.exec(trimmed);
	if (msg) {
		const level = CRITICAL_LINE_RE.test(trimmed) ? "CW" : ERROR_LINE_RE.test(trimmed) ? "E" : "M";
		return `${level}:${msg[1]}:${msg[2]!.replace(/\s+/g, " ").trim()}`;
	}
	return trimmed.replace(/\s+/g, " ");
}

function countSeverities(lines: readonly string[]): { errors: number; criticalWarnings: number; warnings: number } {
	let errors = 0;
	let criticalWarnings = 0;
	let warnings = 0;
	for (const line of lines) {
		const trimmed = line.trim();
		if (CRITICAL_LINE_RE.test(trimmed)) criticalWarnings++;
		else if (ERROR_LINE_RE.test(trimmed)) errors++;
		else if (WARNING_LINE_RE.test(trimmed)) warnings++;
	}
	return { errors, criticalWarnings, warnings };
}

async function writeFullLog(workspace: string, tool: string, output: string, now: Date): Promise<string> {
	const dir = path.join(workspace, ".agentbench", "logs");
	await fs.mkdir(dir, { recursive: true });
	const stem = `${tool}-${timestamp(now)}`;
	for (let n = 0; ; n++) {
		const name = n === 0 ? `${stem}.log` : `${stem}-${n + 1}.log`;
		const abs = path.join(dir, name);
		try {
			await fs.writeFile(abs, output, { encoding: "utf8", flag: "wx" });
			return `.agentbench/logs/${name}`;
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
		}
	}
}

/** The scripts a command passes with -source, as written (quotes removed). */
export function sourcedScripts(command: string): string[] {
	return [...command.matchAll(/(?:^|\s)-source\s+(?:"([^"]+)"|'([^']+)'|(\S+))/g)].map((m) => m[1] ?? m[2] ?? m[3] ?? "");
}

const samePath = (a: string, b: string) => {
	const norm = (p: string) => p.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "").toLowerCase();
	const x = norm(a), y = norm(b);
	return x === y || x.endsWith(`/${y}`) || y.endsWith(`/${x}`);
};
/** The first line of a Tcl error message (Tcl's own wording, or a Vivado ERROR line). */
const TCL_MESSAGE_START = /^(?:ERROR:\s*\[|invalid command name|can't |couldn't |wrong # args|expected |missing |unknown |no such |bad |syntax error|extra characters|unmatched |divide by zero|integer value too large|list element|unbalanced |invalid )/;
/** Lines that are not part of an error message: Vivado's echo of the script, its messages, prompt and banner. */
const NOT_MESSAGE = /^(?:#|INFO:|WARNING:|CRITICAL WARNING:|Vivado%|\s*\*{2,})/;

export interface ScriptCrash {
	/** The script as the trace names it. */
	script: string;
	/** Line of the script where the error escaped. */
	line: number;
	/** First error line (a message over several lines is joined), at most 200 characters. */
	message: string;
	/** 1-based line of the output (and of the saved log) where the message starts. */
	outputLine: number;
}

/**
 * IL1: a Tcl error that escaped a script the command ran with -source. Vivado reports it as the message, "while
 * executing", the command, and "(file \"<script>\" line N)", then keeps going (-mode tcl) and can exit 0. Only a trace
 * that ends in a script the command itself sourced counts: an error the script caught never reaches that line, and a
 * trace naming another file is one the script printed.
 */
export function scriptCrash(command: string, output: string): ScriptCrash | undefined {
	const scripts = sourcedScripts(command);
	if (!scripts.length) return undefined;
	const lines = output.replace(/\r\n?/g, "\n").split("\n");
	for (let i = 0; i < lines.length; i++) {
		const end = /^\s*\(file "(.+)" line (\d+)\)\s*$/.exec(lines[i]!);
		if (!end || !scripts.some((s) => samePath(s, end[1]!))) continue;
		let executing = -1;
		for (let k = i - 1; k >= 0; k--) if (/^\s+while executing\s*$/.test(lines[k]!)) { executing = k; break; }
		if (executing < 1) continue;
		// The message ends just before "while executing"; it may run over many lines (a command that was a whole file).
		let start = executing - 1;
		for (let k = executing - 1; k >= Math.max(0, executing - 20_000); k--) {
			const text = lines[k]!;
			if (TCL_MESSAGE_START.test(text)) { start = k; break; }
			if (NOT_MESSAGE.test(text)) { start = Math.min(k + 1, executing - 1); break; }
		}
		const message = lines.slice(start, executing).map((l) => l.trim()).filter(Boolean).join(" ").slice(0, 200);
		return { script: end[1]!, line: Number(end[2]), message, outputLine: start + 1 };
	}
	return undefined;
}

/** The line a crashed script's result starts with, in the session's language. */
export function scriptCrashLead(crash: ScriptCrash, logged: boolean, ja = false): string {
	return ja
		? `Vivado は ${crash.script} の ${crash.line} 行目で止まりました: ${crash.message}（${logged ? "ログ" : "出力"}の ${crash.outputLine} 行目）。Vivado はスクリプトのエラーの後も動き続けるため終了コードは 0 でしたが、その行より後は実行されていません。`
		: `Vivado stopped at ${crash.script} line ${crash.line}: ${crash.message} (line ${crash.outputLine} of the ${logged ? "log" : "output"}). The exit code was 0 only because Vivado keeps running after a script error; nothing after that line ran.`;
}

export interface DigestOptions {
	command: string;
	output: string;
	exitCode: number | null;
	timedOut?: boolean;
	timeoutSeconds?: number;
	workspace: string;
	maxLines?: number;
	enabled?: boolean;
	now?: Date;
}

export interface DigestResult {
	text: string;
	logRel: string;
	lines: string[];
	hasMatches: boolean;
}

export async function digestXilinxLog(options: DigestOptions): Promise<DigestResult | undefined> {
	if (options.enabled === false) return undefined;
	const maxLines = options.maxLines ?? 80;
	const normalized = options.output.replace(/\r\n/g, "\n").replace(/\n$/, "");
	const lines = normalized === "" ? [] : normalized.split("\n");
	if (lines.length <= maxLines) return undefined;
	if (!isXilinxCommandOrOutput(options.command, options.output)) return undefined;

	const tool = detectXilinxTool(options.command) ?? "vivado";
	const logRel = await writeFullLog(options.workspace, tool, options.output, options.now ?? new Date());
	const counts = countSeverities(lines);
	const status = options.timedOut
		? `Timed out after ${options.timeoutSeconds ?? 0} s.`
		: `Exit code: ${options.exitCode ?? "none"}`;
	const header = `${status} | log: ${logRel} | ${counts.errors} ERROR, ${counts.criticalWarnings} CRITICAL WARNING, ${counts.warnings} WARNING`;

	const firstIndex = new Map<string, number>();
	const dupCount = new Map<number, number>();
	const keptIndices: number[] = [];

	for (let i = 0; i < lines.length; i++) {
		const trimmed = lines[i]!.trim();
		if (!isMatchedLine(trimmed)) continue;
		const key = dedupKey(trimmed);
		const existing = firstIndex.get(key);
		if (existing !== undefined) {
			dupCount.set(existing, (dupCount.get(existing) ?? 1) + 1);
			continue;
		}
		firstIndex.set(key, i);
		dupCount.set(i, 1);
		keptIndices.push(i);
	}

	if (keptIndices.length === 0) {
		const tail = lines.slice(-maxLines);
		return {
			logRel,
			lines,
			hasMatches: false,
			text: `${header}\n(showing the last ${maxLines} of ${lines.length} lines)\n${tail.join("\n")}`,
		};
	}

	const ranges: [number, number][] = [];
	for (const idx of keptIndices) {
		const start = Math.max(0, idx - BEFORE_CONTEXT);
		const end = Math.min(lines.length - 1, idx + AFTER_CONTEXT);
		const prev = ranges[ranges.length - 1];
		if (prev && start <= prev[1] + 1) prev[1] = Math.max(prev[1], end);
		else ranges.push([start, end]);
	}

	const body: string[] = [];
	let truncated = false;
	for (let r = 0; r < ranges.length; r++) {
		const [start, end] = ranges[r]!;
		if (r > 0 && body.length < DIGEST_CAP) body.push("...");
		for (let i = start; i <= end; i++) {
			if (body.length >= DIGEST_CAP) {
				truncated = true;
				break;
			}
			const count = dupCount.get(i) ?? 1;
			body.push(count > 1 ? `${lines[i]} (x${count})` : lines[i]!);
		}
		if (truncated) break;
	}
	if (truncated) body.push(`... (more matched lines in ${logRel})`);

	const tail = lines.slice(-TAIL_LINES);
	const parts = [header, ...body, `--- last ${tail.length} lines ---`, ...tail];
	return {
		logRel,
		lines,
		hasMatches: true,
		text: parts.join("\n"),
	};
}

/** IL3b: Vivado's own message for a missing licence; the word "license" alone is not enough. */
const LICENCE_MISSING = /\[Common 17-345\] A valid license was not found/;

/** True when a failed tool result carries Vivado's missing-licence error. A run that succeeded is not stopped by it. */
export function missingLicence(text: string, failed: boolean): boolean {
	return failed && LICENCE_MISSING.test(text);
}

/** The first time in a turn: what it is and what to do. */
export function licenceNote(ja = false): string {
	return ja
		? "Vivado の有効なライセンスがこのマシンにありません ([Common 17-345])。設計ではなくマシンのライセンスの問題なので、ファイルを編集しても再実行しても解決しません。ライセンスが必要な Vivado の手順はやめて、このことをユーザーに報告してください。シミュレーションとブロックデザインの編集は引き続き使えます。"
		: "Vivado has no valid licence on this machine ([Common 17-345]). This is the machine's licence, not the design: editing files or running it again will not help. Stop the Vivado steps that need it and report it to the user; simulation and block design edits still work.";
}

/** The second time in a turn: why the tool calls stop. */
export function licenceStop(ja = false): string {
	return ja
		? "このターンで Vivado のライセンスがないというエラー ([Common 17-345]) が 2 回出ました。このマシンには有効な Vivado のライセンスが必要だと報告してください。"
		: "Vivado reported the missing licence ([Common 17-345]) twice in this turn. Report that this machine needs a valid Vivado licence.";
}
