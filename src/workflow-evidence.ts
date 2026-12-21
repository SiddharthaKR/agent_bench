import { readFile, stat } from "node:fs/promises";
import { isAbsolute, relative } from "node:path";
import { lineDiff } from "./diff.ts";
import type { WorkflowFailureEvidence, WorkflowRepairEdit } from "./shared/api.ts";
import { FAILURE_KIND_LABEL, isJsError, isJsSourceEcho, type CommandFailureKind } from "./command-failure.ts";
import { parseMismatches } from "./error-library/timing.ts";
import { resolveInWorkspace } from "./tools/paths.ts";
import { compileRuleHint } from "./error-library/index.ts";
import { isTestbench } from "./tools/interface.ts";

const MAX_FILE_BYTES = 512 * 1024;
const HDL_FILE = String.raw`[^\[\]<>|"'\r\n]+?\.(?:sv|svh|v|vh|vhd|vhdl|xdc|sdc|tcl)`;
const prefix = new RegExp(String.raw`^(?:(?:%\w+(?:-[\w-]+)?|fatal|error):\s*)?["']?(${HDL_FILE})["']?:(\d+)(?::\d+)?:\s*(.*)$`, "i");
const bracket = new RegExp(String.raw`\[["']?(${HDL_FILE})["']?:(\d+)(?::\d+)?\]`, "i");
const continuation = new RegExp(String.raw`^(?:Time:\s+.*?\s+)?File:\s*["']?(${HDL_FILE})["']?\s+Line:\s*(\d+)\b`, "i");
const diagnosticSeverity = /^(?:error|fatal|failure|assertion(?: failed)?)\s*:/i;

/** Ignore command echoes and aggregate failure counts when choosing a repair location. */
export function firstCommandDiagnostic(lines: string[]): string | undefined {
	const nonError = /^(?:%?(?:warning|note|info|remark|hint)\b|[#>])/i;
	// A JavaScript runtime's `Error:` line and the statement it echoes come after any simulator diagnostic.
	const diagnostic = (line: string): boolean => {
		if (diagnosticSeverity.test(line) || /^%(?:error|fatal)(?:-[\w-]+)?(?:\s|:)/i.test(line)) return true;
		if (nonError.test(line)) return false;
		const location = prefix.exec(line);
		return !!location?.[3] && !nonError.test(location[3]);
	};
	const candidates = lines.filter(line => !isJsSourceEcho(line));
	// Vivado ends with a summary that only says an earlier error stopped it; the earlier error is the cause.
	const summary = /\[Common 17-39\]|failed due to earlier errors/i;
	return candidates.find(line => !isJsError(line) && !summary.test(line) && diagnostic(line)) ?? candidates.find(line => !isJsError(line) && diagnostic(line)) ?? candidates.find(diagnostic);
}

/**
 * The rows a check printed for each wrong value (expected and got, or the reverse). They say what the design
 * did; the aggregate line that follows only counts them. Order is kept and the count is bounded.
 */
export function mismatchRows(lines: string[], limit = 10): string[] {
	return lines.filter((line) => !isJsSourceEcho(line) && parseMismatches([line]).length > 0).slice(0, limit);
}

/** A line that only counts earlier failures, such as `FATAL: tb.sv:42: 3 mismatches` or `stopping after 8 mismatches`. */
const AGGREGATE_FAILURE = /\b\d+\s+(?:mismatch(?:es)?|errors?|failures?)\b|\bstopping after\b/i;

export async function commandFailureEvidence(workspace: string, lines: string[], firstFailure?: string, options: { omitAggregateSource?: boolean } = {}): Promise<WorkflowFailureEvidence | undefined> {
	if (!firstFailure) return undefined;
	const diagnostic = prefix.exec(firstFailure);
	const following = /^\s*(?:failure|fatal|error|assertion)\b/i.test(firstFailure)
		? lines.slice(lines.indexOf(firstFailure) + 1, lines.indexOf(firstFailure) + 3).find((line) => continuation.test(line))
		: undefined;
	const reported = diagnostic ?? bracket.exec(firstFailure) ?? (following && continuation.exec(following));
	const message = firstFailure.slice(0, 600);
	if (!reported) return { message };
	const rawPath = reported[1]!.trim().replaceAll("\\", "/");
	const localPath = isAbsolute(rawPath) ? relative(workspace, rawPath) : rawPath;
	const file = resolveInWorkspace(workspace, localPath);
	if (!file.ok) return { message };
	const snapshot = await readSnapshot(file.abs);
	const contents = snapshot?.split(/\r?\n/) ?? [];
	if (contents.at(-1) === "") contents.pop();
	const line = Number(reported[2]);
	if (line < 1 || line > contents.length) return { message };
	// A testbench line that only calls $fatal on an error count says nothing about the design; the printed rows do.
	if (options.omitAggregateSource && /\$(?:fatal|error)\b/.test(contents[line - 1] ?? "") && AGGREGATE_FAILURE.test(firstFailure)) return { message };
	const startLine = Math.max(1, line - 3);
	// REL3-A6 s2-1: the built-in rule for the reported compiler message and source line, as the compile tool gives it.
	const hint = diagnostic?.[3] ? compileRuleHint(diagnostic[3], contents[line - 1]!, contents.slice(0, line - 1).join("\n"), isTestbench(contents.join("\n"))) : undefined;
	return { message, source: { path: file.rel, line, startLine, lines: contents.slice(startLine - 1, line + 3).map((text) => text.slice(0, 240)) }, ...(hint ? { hint } : {}) };
}

export function failureContext(evidence: WorkflowFailureEvidence): string {
	// Behavior is the usual case and needs no label; the others change what a repair should look at.
	const { message, source } = evidence;
	const type = evidence.kind && evidence.kind !== "unknown" && evidence.kind !== "behavior" ? `Failure type: ${FAILURE_KIND_LABEL[evidence.kind as CommandFailureKind] ?? evidence.kind}.\n` : "";
	if (!source) return type + message;
	const excerpt = source.lines.map((text, index) => `${source.startLine + index}: ${text}`).join("\n");
	return `${type}${message}\nReported source: ${source.path}:${source.line}\nNearby code at the time of failure:\n${excerpt}${evidence.hint ? `\nHint: ${evidence.hint}` : ""}`;
}

async function readSnapshot(file: string): Promise<string | undefined> {
	try {
		const metadata = await stat(file);
		if (metadata.isFile() && metadata.size <= MAX_FILE_BYTES) return await readFile(file, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
	}
	return undefined;
}

export function trackRepairEdits(workspace: string) {
	const originals = new Map<string, Promise<string | undefined>>();
	return {
		async beforeWrite(rawPath: unknown) {
			if (typeof rawPath !== "string") return;
			const file = resolveInWorkspace(workspace, rawPath);
			if (!file.ok) return;
			if (originals.has(file.rel)) { await originals.get(file.rel); return; }
			const before = readSnapshot(file.abs);
			originals.set(file.rel, before);
			await before;
		},
		async result(): Promise<WorkflowRepairEdit[]> {
			const edits: WorkflowRepairEdit[] = [];
			for (const [path, snapshot] of originals) {
				const file = resolveInWorkspace(workspace, path);
				const before = await snapshot;
				const after = file.ok ? await readSnapshot(file.abs) : undefined;
				if (before === undefined || after === undefined || before === after) continue;
				// Bound the cost of computing a preview for broad rewrites.
				if ((before.match(/\n/g)?.length ?? 0) + (after.match(/\n/g)?.length ?? 0) > 4000) {
					edits.push({ path, lines: [], previewLimited: true });
					continue;
				}
				const diff = lineDiff(before, after, 2);
				edits.push({ path, lines: diff.slice(0, 40).map((entry) => ({ ...entry, text: entry.text.slice(0, 240) })), previewLimited: diff.length > 40 || diff.some((entry) => entry.text.length > 240) });
			}
			return edits;
		},
	};
}

const assertionLike = /assert|mismatch|expected/i;
const declaration = (name: string) => new RegExp(String.raw`\b(?:module\s+${name}\b|(?:input|output|inout|reg|wire|logic)\b[^;=]*\b${name}\b)`);

/**
 * Which owner drives the signal a failing assertion names? A testbench or wrapper can report the assertion
 * while the signal is declared in another file. Lexical only: identifiers in the message that exactly one
 * candidate file declares (as a module, port or signal) point to that file. Names declared by several files
 * (clock, reset) say nothing. Returns the candidate's key, or undefined when unclear.
 */
export function signalOwner<T>(message: string, candidates: { key: T; text: string }[]): T | undefined {
	if (!assertionLike.test(message)) return undefined;
	const body = message.split(/\r?\n/)[0]!.replace(prefix, "$3");
	const names = [...new Set(body.match(/[A-Za-z_]\w*/g) ?? [])];
	const hits = new Map<T, number>();
	for (const name of names) {
		const owners = candidates.filter(candidate => declaration(name).test(candidate.text));
		if (owners.length === 1) hits.set(owners[0]!.key, (hits.get(owners[0]!.key) ?? 0) + 1);
	}
	return hits.size === 1 ? [...hits.keys()][0] : undefined;
}

/** A diagnosis without the line and column numbers, which move when an edit shifts the code. */
export function withoutLineNumbers(text: string): string {
	return text.replace(/(\.\w+):\d+(?::\d+)?/g, "$1").replace(/\b(Line|line):?\s*\d+/g, "$1");
}
