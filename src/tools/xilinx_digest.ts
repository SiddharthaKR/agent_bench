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
