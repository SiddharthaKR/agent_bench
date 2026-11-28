export interface Problem {
	file: string;
	line: number;
	column?: number;
	severity: "error" | "warning";
	message: string;
	source: string;
}

/** Parses compiler, linter, and simulator output into clickable problem rows. */
export function parseProblems(text: string, source: string): Problem[] {
	const problems: Problem[] = [];
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim();
		if (!line) continue;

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
