/**
 * Shared interfaces for the engine. Every module codes against these and
 * nothing else, so modules can be built and tested on their own.
 */

import type { CsvPlotData, SimOutcome } from "./shared/api.ts";
import type { NetResult } from "./shared/net.ts";
import type { LibraryContext } from "./error-library/match.ts";

// ---------- Tools ----------

export type ArgType = "string" | "number";

/** One named argument of a tool, written by the model as a `key: value` line. */
export interface ArgSpec {
	name: string;
	type: ArgType;
	required: boolean;
	/** One short phrase shown to the model. */
	help: string;
}

export interface ToolOutput {
	buildEvidence?: import("./shared/api.ts").BuildEvidence;
	ok: boolean;
	/** Short text sent back to the model. Keep it small: it costs context. */
	text: string;
	/** Structured measurement result for N3 graphs and session events. */
	netResult?: NetResult;
	/** Structured CSV plot payload for session and workflow plot cards. */
	plotData?: CsvPlotData;
	/** Structured simulation result from run_sim; the verdict reads it before any text. */
	simOutcome?: SimOutcome;
	/**
	 * REL3-A6: a finished factory run, from its recorded state and the actual apply outcome. The chat ends its turn with
	 * this instead of a model reply, so the answer cannot claim an apply or a change the run did not make.
	 */
	factoryFinal?: FactoryFinal;
	/** REL3-A6/J3: sha256 of the whole file a successful read_file read, from the same bytes it showed. */
	revision?: { path: string; sha256: string };
}

export interface FactoryFinal {
	run: string;
	status: string;
	verified: boolean;
	applied: boolean;
	/** Apply was approved but refused, for example because the open project changed. */
	applyError?: string;
	/** The recorded result: first failure, candidate, verified changes and the apply line. Raw paths and diffs verbatim. */
	text: string;
}

export interface ExecResult {
	/** Exit code, or null when the process was killed. */
	code: number | null;
	stdout: string;
	stderr: string;
	timedOut: boolean;
	/** True when the program itself could not be found on this machine. */
	notFound: boolean;
}

/** Runs a program without a shell. Injected so tests can fake it. */
export type Exec = (
	command: string,
	args: string[],
	options: { cwd: string; timeoutMs: number; signal?: AbortSignal },
) => Promise<ExecResult>;

/**
 * Command templates, one array entry per argument.
 * `{files}` expands to one argument per file; `{out}` is the build output path.
 */
export interface CommandConfig {
	compile: string[];
	simulate: string[];
}

export interface ToolContext {
	/** Japanese edition: tool guidance written for this turn is in Japanese (code, paths and logs stay verbatim). */
	ja?: boolean;
	/** IL4: asks the user before bd_apply touches the project, whatever the approval settings; absent means it cannot ask. */
	approveBlockDesign?: (request: { bd: string; xpr: string; tcl: string; difference: string }) => Promise<boolean>;
	/** false when the request limits the work to the files it names: a search then never looks past its path (Codex CR-05). */
	widenSearch?: boolean;
	/** UI-only progress; never appended to model context or treated as engineering success. */
	onBuildProgress?: (job: import("./shared/api.ts").VivadoJobRecord) => void;
	/** A check tool reports the project-relative files it actually used, once resolved; the session records them on the step. */
	recordInputs?: (files: string[]) => void;
	/** Text of spec files read during this run, shared across tool calls. */
	specTexts?: Map<string, string>;
	/** Per accepted turn (a Work session keeps one context across turns): scopes per-task warning deduplication. */
	warningScope?: object;
	/** RV6: the user turned on the safe Tcl check, so tcl_check is offered and edit hints may name it. */
	tclCheck?: boolean;
	/** RV1b: project-relative files this session's tools wrote (created in toAgentTool, shared across calls). */
	writtenFiles?: Set<string>;
	/** Per file, what the model has seen since its first replace_lines in this run (see tools/edit_view.ts). */
	editViews?: Map<string, import("./tools/edit_view.ts").EditView>;
	onQuestion?: (question: Question, signal?: AbortSignal) => Promise<string | undefined>;
	/** Absolute path of the project folder. Tools must never touch files outside it. */
	workspace: string;
	exec: Exec;
	commands: CommandConfig;
	signal?: AbortSignal;
	/** Error library switches and state; absent means no library hints and no candidates. */
	errorLibrary?: LibraryContext;
	/** Maximum character length for .agentbench/NOTES.md. */
	notesLimit?: number;
}

export interface Question {
	question: string;
	assumption?: string;
	kind?: "question" | "cloud_preview";
	previewText?: string;
	provider?: string;
}

export interface ToolSpec {
	name: string;
	/** One line shown to the model. */
	summary: string;
	args: ArgSpec[];
	/** Present when the tool takes a raw text body. The body arrives as `args.content`. */
	body?: { help: string };
	run(args: Record<string, string | number>, ctx: ToolContext): Promise<ToolOutput>;
}

/** The part of a tool the prompt needs. */
export type ToolHelp = Pick<ToolSpec, "name" | "summary" | "args" | "body">;

// ---------- Tool-call text protocol ----------

export interface ParsedCall {
	name: string;
	/** Raw `key: value` pairs, values still text. */
	args: Record<string, string>;
	/** Raw text between `---` and `@end`, when present. */
	body?: string;
}

export type ParsedReply =
	/** No tool call: the model is finished and this is its answer. */
	| { kind: "final"; text: string }
	/** One tool call. `notes` is whatever the model wrote before it. */
	| { kind: "call"; notes: string; call: ParsedCall }
	/** The model tried to call a tool but the block could not be read. */
	| { kind: "malformed"; notes: string; problem: string };

// ---------- Loop guard ----------

export interface GuardCall {
	name: string;
	/** Typed arguments, with the body (if any) under `content`. */
	args: Record<string, string | number>;
}

export type GuardVerdict =
	| { allow: true }
	/** `stop` is true when the run should end instead of letting the model try again. */
	| { allow: false; reason: string; stop: boolean };

// ---------- Trace ----------

export interface TraceEvent {
	type: string;
	[key: string]: unknown;
}

export interface TraceWriter {
	/** Folder this run writes into. */
	readonly dir: string;
	write(event: TraceEvent): void;
	/** Writes summary.json and ends the trace. */
	close(summary: Record<string, unknown>): void;
	/** Refreshes a session summary while keeping its trace open. */
	updateSummary?(summary: Record<string, unknown>): void;
}
