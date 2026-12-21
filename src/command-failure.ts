/** Why a command check failed, from what it printed. Used to name the failure and to pick the line that explains it. */
export type CommandFailureKind = "tool-protocol" | "checker" | "compiler" | "elaboration" | "implementation" | "behavior" | "timeout" | "infrastructure" | "unknown";

export const FAILURE_KIND_LABEL: Record<CommandFailureKind, string> = {
	"tool-protocol": "tool or command protocol error",
	checker: "check script rejected the design",
	compiler: "compile error",
	elaboration: "elaboration error",
	implementation: "implementation error (synthesis, placement, routing, timing or design rules)",
	behavior: "behavior mismatch",
	timeout: "timeout",
	infrastructure: "infrastructure problem, not a design fault",
	unknown: "unclassified failure",
};

/**
 * A line a JavaScript runtime prints to show where it threw: the source statement, its caret, a stack frame or
 * location, or the version footer. None of them say what went wrong; the `Error: ...` line does.
 */
export function isJsSourceEcho(line: string): boolean {
	return /\bthrow\s+new\s+\w*Error\b|^(?:throw\b|\^+$|at\s|(?:file|node):\S|Node\.js v\d)/.test(line.trim());
}

/** A JavaScript runtime error line such as `Error: message` or `TypeError: message` (title case, unlike simulator `ERROR:`). */
export function isJsError(line: string): boolean {
	return /^(?:[A-Z][a-z]+)*Error:\s/.test(line.trim());
}

/** A run killed for taking too long, or a bench that never reached $finish: a timeout, not a missing tool. */
const HANG = /\bETIMEDOUT\b|\bdid not reach \$finish\b/;
const INFRASTRUCTURE = /\b(?:ENOENT|EACCES|EPERM|ENOMEM|EMFILE|spawn(?:Sync)?\b[^\n]*\b(?!ETIMEDOUT)(?:E[A-Z]+)|not installed|could not be started|cancelled or terminated|connection refused|ECONNRESET)\b/i;
const TIMEOUT = /\bETIMEDOUT\b|\btimed out\b/i;
const PROTOCOL = /\b(?:unknown tool|invalid arguments?|malformed (?:tool|json)|missing project\.json|staging path escapes|tool is not available|not allowed|permission denied by)\b/i;
const CHECKER = /\b(?:fixture hdl must|unsupported simulator (?:task|construct)|must be standalone|checker rejected|check script)\b/i;
const ELABORATION = /\b(?:unknown module type|unable to bind|is not a port of|port[^\n]*not found|no such port|unresolved|not found in module|failed to elaborate|elaborat\w+ (?:error|failed)|has no port|too many (?:port|parameter)|instantiation)\b/i;
const COMPILER = /\bsyntax error\b|\bi give up\b|(?:^|\s)error:\s|^%error\b|\b(?:malformed|unexpected token|undeclared|not a valid l-value|cannot be assigned|is not declared)\b/i;
const IMPLEMENTATION = /\b(?:ERROR|CRITICAL WARNING):\s*\[(?:DRC|Common|Place|Route|Synth|Opt|Vivado|Constraints|Netlist|Timing|Power|Project|Device|Pwropt|Physopt)\b|\b(?:setup|hold)\s+timing\s+failed\b|\btiming\s+failed\s*\(|\bwrite_bitstream\b[^\n]*\bfail/i;
/** A JavaScript wrapper reporting that the compiler front end, not the simulation run, exited non-zero. */
const COMPILE_EXIT = /\b(?:iverilog|verilator|xvlog|xvhdl|xelab|ghdl|yosys)\b[^\n]*\bexited\b/i;
const BEHAVIOR = /\bFATAL:\s|\bvvp exited\b|\b(?:expected\b[^\n]*\b(?:got|but)|assertion|mismatch|\$error|\$fatal|stopping after|FAIL(?:ED)?\b|ERROR:\s)/i;

/** Class of the failure plus the line that decided it. `lines` are the command's output lines. */
export function classifyCommandFailure(input: { lines: string[]; timedOut?: boolean; notFound?: boolean }): { kind: CommandFailureKind; diagnostic?: string } {
	const lines = input.lines.filter((line) => !isJsSourceEcho(line));
	const pick = (pattern: RegExp) => lines.find((line) => pattern.test(line));
	if (input.timedOut) return { kind: "timeout", diagnostic: pick(TIMEOUT) };
	if (input.notFound) return { kind: "infrastructure", diagnostic: pick(INFRASTRUCTURE) };
	// A tool-protocol or checker rejection is stated outright; simulator problems come next, most specific first.
	for (const [kind, pattern] of [["tool-protocol", PROTOCOL], ["timeout", HANG], ["infrastructure", INFRASTRUCTURE], ["checker", CHECKER], ["implementation", IMPLEMENTATION]] as const) {
		const hit = pick(pattern);
		if (hit) return { kind, diagnostic: hit };
	}
	// A syntax error is followed by messages that mention instantiation; the earliest line names the cause.
	const elaboration = lines.findIndex((line) => ELABORATION.test(line));
	// A JavaScript `Error:` line only wraps the tool's exit status (`vvp exited with 1`); it is not a compiler message.
	const compiler = lines.findIndex((line) => !isJsError(line) && COMPILER.test(line));
	if (elaboration >= 0 && (compiler < 0 || elaboration <= compiler)) return { kind: "elaboration", diagnostic: lines[elaboration] };
	if (compiler >= 0) return { kind: /^ERROR:/.test(lines[compiler]!) ? "behavior" : "compiler", diagnostic: lines[compiler] };
	const compileExit = pick(COMPILE_EXIT);
	if (compileExit && !pick(/\bFATAL:\s|\bexpected\b[^\n]*\bgot\b/i)) return { kind: "compiler", diagnostic: compileExit };
	const behavior = pick(BEHAVIOR);
	if (behavior) return { kind: "behavior", diagnostic: behavior };
	if (pick(TIMEOUT)) return { kind: "timeout", diagnostic: pick(TIMEOUT) };
	const js = lines.find(isJsError);
	return js ? { kind: "checker", diagnostic: js } : { kind: "unknown" };
}

/**
 * The line that best explains a failed command: a simulator diagnostic (compiler, elaboration, assertion or
 * mismatch) first, any other failure line next, and a JavaScript `Error:` line last. The source statement a
 * runtime echoes is never chosen, because it only repeats the message inside `throw new Error(...)`.
 */
export function primaryDiagnostic(lines: string[], isFailureLine: (line: string) => boolean): string | undefined {
	const candidates = lines.filter((line) => !isJsSourceEcho(line));
	const simulator = candidates.find((line) => !isJsError(line) && (/^(?:%?fatal|assertion)\b/i.test(line) || isFailureLine(line)));
	return simulator ?? candidates.find((line) => isJsError(line) && isFailureLine(line));
}
