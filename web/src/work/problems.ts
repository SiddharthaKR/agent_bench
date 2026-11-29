import { COMMAND_OUTPUT_TOOLS, type FeedItem } from "./reduce.ts";

export interface Problem {
	file: string;
	line: number;
	column?: number;
	severity: "error" | "warning";
	message: string;
	source: string;
}

export function problemsFromTools(items: readonly FeedItem[], commandTools: readonly string[] = []): Problem[] {
	const tools = new Set([...COMMAND_OUTPUT_TOOLS, ...commandTools]);
	return items.flatMap((item) => item.type === "step" && tools.has(item.tool) && item.result
		? parseProblems(item.result, item.tool)
		: []);
}

/** Parses compiler, linter, and simulator output into clickable problem rows. */
export function parseProblems(text: string, source: string): Problem[] {
	const problems: Problem[] = [];
	// Python tracebacks: remember the innermost "File ..., line N" frame and report it with the final error line.
	let pyFrame: { file: string; line: number } | undefined;
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim();
		if (!line) continue;

		let py = line.match(/^File "(.+?)", line (\d+)/);
		if (py) {
			pyFrame = { file: py[1]!, line: Number(py[2]) };
			continue;
		}
		if (pyFrame && !raw.startsWith(" ")) {
			py = line.match(/^[A-Za-z_][\w.]*(?:Error|Exception|Exit|Interrupt)(?::.*)?$/);
			const frame = pyFrame;
			pyFrame = undefined;
			if (py) {
				problems.push({ ...frame, severity: "error", message: line, source });
				continue;
			}
		}

		// Verilator: %Warning-CODE: file:line[:col]: msg or %Error[-CODE]: file:line[:col]: msg
		let m = line.match(/^%(Warning|Error)(?:-([A-Z0-9_]+))?:\s+(.+?):(\d+):(?:(\d+):)?\s*(.+)$/);
		if (m) {
			const row: Problem = {
				file: m[3]!,
				line: Number(m[4]),
				severity: m[1] === "Warning" ? "warning" : "error",
				message: m[2] ? `${m[2]}: ${m[6]!}` : m[6]!,
				source,
			};
			if (m[5]) row.column = Number(m[5]);
			problems.push(row);
			continue;
		}

		// Vivado: ERROR|CRITICAL WARNING|WARNING: msg [file:line]
		m = line.match(/^(ERROR|CRITICAL WARNING|WARNING):\s+(.+?)\s+\[(.+?):(\d+)\]$/);
		if (m) {
			problems.push({
				file: m[3]!,
				line: Number(m[4]),
				severity: m[1] === "ERROR" ? "error" : "warning",
				message: m[2]!,
				source,
			});
			continue;
		}

		// Vitis HLS: ERROR|CRITICAL WARNING|WARNING: msg (file:line[:col])
		m = line.match(/^(ERROR|CRITICAL WARNING|WARNING):\s+(.+?)\s+\((.+?):(\d+)(?::(\d+))?\)$/);
		if (m) {
			const row: Problem = {
				file: m[3]!,
				line: Number(m[4]),
				severity: m[1] === "ERROR" ? "error" : "warning",
				message: m[2]!,
				source,
			};
			if (m[5]) row.column = Number(m[5]);
			problems.push(row);
			continue;
		}

		// Vivado / Vitis without file location: ERROR|CRITICAL WARNING|WARNING: [TAG n-n] msg
		m = line.match(/^(ERROR|CRITICAL WARNING|WARNING):\s+(\[[A-Za-z0-9_-]+\s+\d+-\d+\].*)$/);
		if (m) {
			problems.push({
				file: "",
				line: 0,
				severity: m[1] === "ERROR" ? "error" : "warning",
				message: m[2]!,
				source,
			});
			continue;
		}

		// Vivado timing summary: negative WNS on a line
		m = line.match(/\bWNS(?:\(ns\))?\s*[:=]?\s*(-\d+(?:\.\d+)?)\b/i);
		if (m) {
			problems.push({
				file: "",
				line: 0,
				severity: "error",
				message: `timing: WNS ${m[1]!} ns`,
				source,
			});
			continue;
		}

		// Yosys: ERROR: Parser error in line file:line: msg
		m = line.match(/^ERROR:\s+Parser error in line\s+(.+?):(\d+):\s*(.+)$/);
		if (m) {
			problems.push({
				file: m[1]!,
				line: Number(m[2]),
				severity: "error",
				message: `Parser error: ${m[3]!}`,
				source,
			});
			continue;
		}

		// nvcc / MSVC style: file(line): error|warning: msg
		m = line.match(/^(.+?)\((\d+)\):\s+(error|warning):\s*(.+)$/i);
		if (m) {
			problems.push({
				file: m[1]!,
				line: Number(m[2]),
				severity: m[3]!.toLowerCase() === "warning" ? "warning" : "error",
				message: m[4]!,
				source,
			});
			continue;
		}

		// GCC / Clang: file:line:col: error|warning: msg
		m = line.match(/^(.+?):(\d+):(\d+):\s+(error|warning|fatal error):\s*(.+)$/i);
		if (m) {
			problems.push({
				file: m[1]!,
				line: Number(m[2]),
				column: Number(m[3]),
				severity: m[4]!.toLowerCase() === "warning" ? "warning" : "error",
				message: m[5]!,
				source,
			});
			continue;
		}

		// Icarus Verilog: file:line: [warning:] msg
		m = line.match(/^(.+?):(\d+):\s+(?:(warning):\s*)?(.+)$/i);
		if (m && !/^https?$/i.test(m[1]!)) {
			const msg = m[4]!;
			const isWarning = Boolean(m[3]);
			if (isWarning || /syntax error|error|unable|unknown|invalid/i.test(msg)) {
				problems.push({
					file: m[1]!,
					line: Number(m[2]),
					severity: isWarning ? "warning" : "error",
					message: msg,
					source,
				});
			}
		}
	}
	return problems;
}
