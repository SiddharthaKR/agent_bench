/** Why a command check failed, from what it printed. Used to name the failure and to pick the line that explains it. */
export type CommandFailureKind = "tool-protocol" | "checker" | "compiler" | "elaboration" | "behavior" | "timeout" | "infrastructure" | "unknown";

export const FAILURE_KIND_LABEL: Record<CommandFailureKind, string> = {
	"tool-protocol": "tool or command protocol error",
	checker: "check script rejected the design",
	compiler: "compile error",
	elaboration: "elaboration error",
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
	return /^(?:throw\b|\^+$|at\s|(?:file|node):\S|Node\.js v\d)/.test(line.trim());
}

/** A JavaScript runtime error line such as `Error: message` or `TypeError: message` (title case, unlike simulator `ERROR:`). */
export function isJsError(line: string): boolean {
	return /^(?:[A-Z][a-z]+)*Error:\s/.test(line.trim());
}

const INFRASTRUCTURE = /\b(?:ENOENT|EACCES|EPERM|ENOMEM|EMFILE|spawn(?:Sync)?\b[^\n]*\b(?:E[A-Z]+)|not installed|could not be started|cancelled or terminated|connection refused|ECONNRESET)\b/i;
const TIMEOUT = /\bETIMEDOUT\b|\btimed out\b/i;
const PROTOCOL = /\b(?:unknown tool|invalid arguments?|malformed (?:tool|json)|missing project\.json|staging path escapes|tool is not available|not allowed|permission denied by)\b/i;
const CHECKER = /\b(?:fixture hdl must|unsupported simulator task|must be standalone|checker rejected|check script)\b/i;
const ELABORATION = /\b(?:unknown module type|unable to bind|is not a port of|port[^\n]*not found|no such port|unresolved|not found in module|failed to elaborate|elaborat\w+ (?:error|failed)|has no port|too many (?:port|parameter)|instantiation)\b/i;
const COMPILER = /\bsyntax error\b|\bi give up\b|(?:^|\s)error:\s|^%error\b|\b(?:malformed|unexpected token|undeclared|not a valid l-value|cannot be assigned|is not declared)\b/i;
const BEHAVIOR = /\b(?:expected\b[^\n]*\b(?:got|but)|assertion|mismatch|\$error|\$fatal|stopping after|FAIL(?:ED)?\b|ERROR:\s)/i;

/** Class of the failure plus the line that decided it. `lines` are the command's output lines. */
export function classifyCommandFailure(input: { lines: string[]; timedOut?: boolean; notFound?: boolean }): { kind: CommandFailureKind; diagnostic?: string } {
	const lines = input.lines.filter((line) => !isJsSourceEcho(line));
	const pick = (pattern: RegExp) => lines.find((line) => pattern.test(line));
	if (input.timedOut) return { kind: "timeout", diagnostic: pick(TIMEOUT) };
	if (input.notFound) return { kind: "infrastructure", diagnostic: pick(INFRASTRUCTURE) };
	// A tool-protocol or checker rejection is stated outright; simulator problems come next, most specific first.
	for (const [kind, pattern] of [["tool-protocol", PROTOCOL], ["infrastructure", INFRASTRUCTURE], ["checker", CHECKER], ["elaboration", ELABORATION], ["compiler", COMPILER], ["behavior", BEHAVIOR]] as const) {
		const hit = pick(pattern);
		if (hit) return { kind: kind === "compiler" && /^ERROR:/.test(hit) ? "behavior" : kind, diagnostic: hit };
	}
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
