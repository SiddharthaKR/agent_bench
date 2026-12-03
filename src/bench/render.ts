/** Turns session events into short terminal lines for `bench`. Pure: no I/O. */
import type { DiffLine, SessionEvent } from "../shared/api.ts";

export interface Style {
	bold(text: string): string;
	dim(text: string): string;
	red(text: string): string;
	green(text: string): string;
}

/** ANSI styling only on a real terminal; plain text when output is redirected. */
export function makeStyle(tty: boolean): Style {
	const wrap = (open: number, close: number) => (text: string) => tty ? `\u001b[${open}m${text}\u001b[${close}m` : text;
	return { bold: wrap(1, 22), dim: wrap(2, 22), red: wrap(31, 39), green: wrap(32, 39) };
}

export function formatMs(ms: number | undefined): string {
	if (ms === undefined) return "";
	return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
}

export interface HeaderInfo {
	agent: string;
	server: string;
	model: string;
	folder: string;
	mode: "act" | "plan";
	askFirst: boolean;
	/** Harness switches by name; only the true ones are shown. */
	switches: Record<string, boolean | undefined>;
	via: "app" | "standalone";
}

const SWITCH_LABELS: Record<string, string> = {
	loadNotes: "notes",
	ipPins: "IP pins",
	compileAfterEdit: "compile after edit",
	vivadoLogDigest: "Vivado digest",
	askRemote: "ask before remote",
	speculativeDecoding: "speculative decoding",
	branch: "own branch",
};

export function headerLines(info: HeaderInfo, style: Style): string[] {
	const on = Object.entries(SWITCH_LABELS).filter(([key]) => info.switches[key]).map(([, label]) => label);
	if (info.askFirst) on.unshift("ask before edits");
	return [
		`${style.bold("Agent Bench")} ${style.dim("(" + info.via + ")")}  agent ${info.agent}  server ${info.server}  model ${info.model}`,
		`  folder ${info.folder}`,
		`  ${info.mode === "plan" ? "plan mode (no edits)" : "act mode"}  |  Harness: ${on.length ? on.join(", ") : "none"}`,
	];
}

/** Keep a tool result to one line plus a count: a problem line first, else the first line. */
export function digest(text: string, max = 110): string {
	const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
	if (lines.length === 0) return "";
	const key = lines.find((line) => /\b(error|failed|fail|critical|warning)\b/i.test(line)) ?? lines[0]!;
	const short = key.length > max ? key.slice(0, max - 1) + "…" : key;
	return lines.length > 1 ? `${short} (+${lines.length - 1} lines)` : short;
}

export interface RenderState {
	/** Texts this terminal just sent, so their echo from the session is not printed twice. */
	sent: string[];
}

const MARKS: Record<string, string> = { ok: "+", error: "x", rejected: "-", blocked: "!" };

/** Lines for one event. A step prints once, when it ends. */
export function renderEvent(event: SessionEvent, state: RenderState, style: Style): string[] {
	if (event.type === "user") {
		const at = state.sent.indexOf(event.text);
		if (at >= 0) { state.sent.splice(at, 1); return []; }
		return ["", style.bold("> " + event.text)];
	}
	if (event.type === "agent") return ["", ...event.text.trim().split("\n")];
	if (event.type === "note") return [event.tone === "bad" ? style.red("! " + event.text) : style.dim("- " + event.text)];
	if (event.type === "step") {
		const mark = MARKS[event.status];
		if (!mark) return [];
		const target = event.target ? ` ${event.target}` : "";
		const time = event.ms === undefined ? "" : `  ${style.dim(formatMs(event.ms))}`;
		const head = `  ${mark} ${event.tool}${target}${time}`;
		const detail = event.status === "error" || event.status === "blocked" || /compile|lint|sim|synth/i.test(event.tool) ? digest(event.result) : "";
		return [event.status === "error" ? style.red(head) : head, ...(detail ? [style.dim("      " + detail)] : [])];
	}
	if (event.type === "proposal" && event.state === "pending") return ["", proposalPrompt(event)];
	if (event.type === "question" && event.pending) return ["", `? ${event.question}${event.assumption ? style.dim(` (assumed: ${event.assumption})`) : ""}`];
	return [];
}

export function proposalPrompt(event: { path: string; isNew: boolean; kind?: "edit" | "command"; label?: string; command?: string }): string {
	// A command (shell, host, another agent) is not a file edit: name what will run.
	if (event.kind === "command") return `${event.label ?? "Run command"}: ${event.command ?? event.path}   [y]es / [n]o / [d]iff`;
	return `Edit ${event.isNew ? "new file " : ""}${event.path}   [y]es / [n]o / [d]iff`;
}

/** Changed lines only, with numbers; long diffs are cut. */
export function diffLines(diff: DiffLine[], style: Style, max = 60): string[] {
	const changed = diff.filter((line) => line.kind !== "same");
	const lines = changed.slice(0, max).map((line) => line.kind === "add" ? style.green(`+ ${line.line}: ${line.text}`) : style.red(`- ${line.line}: ${line.text}`));
	if (changed.length > max) lines.push(style.dim(`  … ${changed.length - max} more changed lines`));
	return lines.length ? lines : [style.dim("  (no changes)")];
}
