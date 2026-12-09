/**
 * One error-library entry is one plain JSON file in library/errors/.
 * Status rules: only `confirmed` entries are ever shown as hints; `candidate` entries wait for a
 * fresh passing run; `rejected` entries stay on disk so nobody retries them.
 */
export type EntryStatus = "candidate" | "confirmed" | "rejected";
export type CheckKind = "compile" | "sim" | "command" | "symptom";
export type SourceKind = "builtin" | "manual" | "run" | "cloud" | "user";

export interface EntryPattern {
	/** Regular expression (source text) tested against each message line of the failing check. */
	text?: string;
	/** Flags for `text` and `line`; default "i". */
	flags?: string;
	/** Id of a structured symptom (for example "stuck-at-max") sent by a CSV or wave tool. */
	symptom?: string;
	/** Built-in rules only: regular expression tested against the source line the message points at, with `lineFlags` (default: `flags`). */
	line?: string;
	lineFlags?: string;
	/** Built-in rules only: extra conditions on the source around that line. */
	context?: ("testbench" | "in-body" | "in-always")[];
	/** Built-in rules only: named detector in code that looks at several simulation lines together. */
	detector?: "late-output" | "x-value" | "saturation" | "timing";
	/** Built-in rules only: the message alone decides (no source line needed). */
	messageOnly?: boolean;
	/** Built-in rules only: also applies to any message line, not just the ones shown with source. */
	diagnostic?: boolean;
}

export interface EntrySource {
	kind: SourceKind;
	/** URL, document id, file path or non-sensitive run reference. */
	ref: string;
	section?: string;
	/** Run id that produced a candidate or confirmed it. */
	run?: string;
}

export interface LibraryEntry {
	id: string;
	title: string;
	/** Which check reports it. "any" matches every kind. */
	check: CheckKind | "any";
	/** Tool the message comes from: icarus, verilator, xilinx, vitis-hls, rfdc, pyrpl, dsp, or "any". */
	tool: string;
	/** Language or domain: Verilog/SystemVerilog, Vivado, Vitis, RFDC/RFSoC, PyRPL/DSP. */
	language: string;
	pattern: EntryPattern;
	cause: string;
	fix: string;
	/** Shorter text shown as the hint; defaults to the fix. */
	hint?: string;
	source: EntrySource;
	status: EntryStatus;
	/** YYYY-MM-DD */
	date: string;
	/** Run id of the fresh run that confirmed it, and when. */
	confirmedBy?: string;
	confirmedDate?: string;
	/** Built-in entries are the old in-code compile and simulation hints. They always apply, in their original wording. */
	builtin?: boolean;
	/** Built-in entries are tried in this order. */
	order?: number;
}

/** What a failing check, or a CSV/wave symptom, tells the library. */
export interface Observation {
	check: CheckKind;
	tool?: string;
	language?: string;
	/** Message lines of the failing check. */
	text?: string[];
	/** Structured symptom ids, for example "stuck-at-max". */
	symptoms?: string[];
}
