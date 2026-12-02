import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

const SKIP_DIRS = new Set([".git", ".build", ".xil", "node_modules", "runs", "dist", "dist-desktop"]);
const KEYWORDS = new Set([
	"always", "always_comb", "always_ff", "always_latch", "and", "assign", "begin", "case", "casex", "casez", "default", "else", "end", "endcase", "endfunction", "endmodule", "endtask", "for", "function", "generate", "if", "input", "integer", "localparam", "logic", "module", "negedge", "or", "output", "parameter", "posedge", "reg", "repeat", "signed", "task", "unsigned", "wire",
]);

export interface RtlDriver {
	signal: string;
	file: string;
	line: number;
	module?: string;
	kind: "continuous" | "blocking" | "nonblocking";
	statement: string;
	references: string[];
	/** This is a deliberately light parser; complex statements may need manual inspection. */
	partial: boolean;
}

export interface DriverTrace {
	signal: string;
	depth: number;
	drivers: RtlDriver[];
	warnings: string[];
}

function stripCommentsKeepingLines(source: string): string {
	return source
		.replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, " "))
		.replace(/\/\/[^\n]*/g, "");
}

function baseSignal(text: string): string | undefined {
	if (/[{}]/.test(text)) return undefined;
	const cleaned = text.trim();
	const match = /(?:^|\.)\s*([A-Za-z_]\w*)\s*(?:\[[^\]]+\])?\s*$/.exec(cleaned);
	return match?.[1];
}

function references(rhs: string, lhs: string): string[] {
	const found = new Set<string>();
	for (const match of rhs.matchAll(/\b[A-Za-z_]\w*\b/g)) {
		const name = match[0];
		if (name === lhs || KEYWORDS.has(name.toLowerCase()) || name.startsWith("$")) continue;
		// Ignore the base marker in literals such as 8'hff.
		if (/^[bdho]$/i.test(name) && /'\s*$/i.test(rhs.slice(Math.max(0, match.index! - 2), match.index))) continue;
		found.add(name);
	}
	return [...found];
}

function lineAt(source: string, index: number): number {
	let line = 1;
	for (let i = 0; i < index; i++) if (source.charCodeAt(i) === 10) line++;
	return line;
}

function moduleAt(source: string, index: number): string | undefined {
	const prefix = source.slice(0, index);
	let current: string | undefined;
	for (const match of prefix.matchAll(/\b(module\s+([A-Za-z_]\w*)|endmodule)\b/g)) current = match[1]!.startsWith("module") ? match[2] : undefined;
	return current;
}

export function parseRtlDrivers(sourceText: string, file: string): RtlDriver[] {
	const source = stripCommentsKeepingLines(sourceText);
	const drivers: RtlDriver[] = [];
	const occupied: Array<[number, number]> = [];

	for (const match of source.matchAll(/\bassign\s+([\s\S]*?)\s*=\s*([\s\S]*?);/g)) {
		const signal = baseSignal(match[1]!);
		if (!signal || match.index === undefined) continue;
		occupied.push([match.index, match.index + match[0].length]);
		drivers.push({
			signal,
			file,
			line: lineAt(source, match.index),
			module: moduleAt(source, match.index),
			kind: "continuous",
			statement: match[0].replace(/\s+/g, " ").trim(),
			references: references(match[2]!, signal),
			partial: /[{}]|\bfunction\b|\?/.test(match[2]!),
		});
	}

	// Procedural assignments are intentionally conservative. Declarations, parameters,
	// loop initializers and continuous assignments are excluded; unsupported constructs
	// remain visible through the partial-parser warning returned by traceRtlDrivers.
	for (const match of source.matchAll(/\b([A-Za-z_]\w*(?:\s*\[[^\]\n]+\])?)\s*(<=|=(?!=))\s*([^;]+);/g)) {
		if (match.index === undefined || occupied.some(([from, to]) => match.index! >= from && match.index! < to)) continue;
		const prefix = source.slice(Math.max(0, match.index - 80), match.index);
		if (/\b(?:input|output|inout|wire|reg|logic|parameter|localparam|integer|genvar|for)\b[^;\n]*$/i.test(prefix)) continue;
		const signal = baseSignal(match[1]!);
		if (!signal) continue;
		const statementIndex = match.index;
		drivers.push({
			signal,
			file,
			line: lineAt(source, statementIndex),
			module: moduleAt(source, statementIndex),
			kind: match[2] === "<=" ? "nonblocking" : "blocking",
			statement: `${match[1]!.trim()} ${match[2]} ${match[3]!.replace(/\s+/g, " ").trim()};`,
			references: references(match[3]!, signal),
			partial: /[{}]|\bfunction\b|\?/.test(match[3]!),
		});
	}
	return drivers;
}

async function rtlFiles(root: string): Promise<string[]> {
	const found: string[] = [];
	async function visit(folder: string): Promise<void> {
		if (found.length >= 400) return;
		for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
			const lower = entry.name.toLowerCase();
			if (entry.isSymbolicLink()) continue;
			const abs = path.join(folder, entry.name);
			if (entry.isDirectory()) {
				if (!SKIP_DIRS.has(lower) && !lower.endsWith(".runs") && !lower.endsWith(".cache") && !lower.endsWith(".sim")) await visit(abs);
			} else if (/\.(?:v|sv|vh|svh)$/i.test(entry.name)) {
				found.push(abs);
			}
		}
	}
	await visit(root);
	return found;
}

export async function traceRtlDrivers(workspace: string, query: string, depth = 2): Promise<DriverTrace> {
	const boundedDepth = Math.max(0, Math.min(5, Math.trunc(depth)));
	const signal = query.trim().split(".").filter(Boolean).at(-1) ?? "";
	if (!/^[A-Za-z_]\w*$/.test(signal)) return { signal, depth: boundedDepth, drivers: [], warnings: [`Invalid signal name: ${query || "(empty)"}.`] };
	const files = await rtlFiles(workspace);
	const all: RtlDriver[] = [];
	let mentioned = false;
	let bytes = 0;
	for (const abs of files) {
		const source = await readFile(abs, "utf8").catch(() => "");
		bytes += source.length;
		if (bytes > 8_000_000) break;
		if (new RegExp(`\\b${signal}\\b`).test(stripCommentsKeepingLines(source))) mentioned = true;
		all.push(...parseRtlDrivers(source, path.relative(workspace, abs).split(path.sep).join("/")));
	}
	const bySignal = new Map<string, RtlDriver[]>();
	for (const driver of all) bySignal.set(driver.signal, [...(bySignal.get(driver.signal) ?? []), driver]);
	const selected: RtlDriver[] = [];
	const warnings: string[] = ["Best-effort RTL parse: generate constructs, macros, function side effects and complex lvalues may be unresolved."];
	const visiting = new Set<string>();
	const seenRecords = new Set<string>();
	function walk(name: string, level: number): void {
		if (level > boundedDepth || selected.length >= 60) return;
		if (visiting.has(name)) {
			warnings.push(`Dependency cycle detected at ${name}.`);
			return;
		}
		visiting.add(name);
		const records = bySignal.get(name) ?? [];
		if (records.length > 1) warnings.push(`${name} has ${records.length} recognized drivers.`);
		for (const record of records) {
			const key = `${record.file}:${record.line}:${record.statement}`;
			if (!seenRecords.has(key)) {
				seenRecords.add(key);
				selected.push(record);
			}
			if (level < boundedDepth) for (const ref of record.references) if (bySignal.has(ref)) walk(ref, level + 1);
		}
		visiting.delete(name);
	}
	walk(signal, 0);
	if (selected.length === 0) warnings.push(mentioned ? `${signal} is present, but no supported assignment was recognized; inspect its declaration, instance connections or generated logic manually.` : `Unknown signal ${signal} in the scanned project RTL.`);
	if (files.length >= 400) warnings.push("Only the first 400 RTL files were scanned.");
	if (bytes > 8_000_000) warnings.push("The scan stopped after 8 MB of RTL source.");
	return { signal, depth: boundedDepth, drivers: selected, warnings: [...new Set(warnings)] };
}

export function formatDriverTrace(trace: DriverTrace): string {
	const lines = [`Driver trace for ${trace.signal || "(invalid)"}, depth ${trace.depth}`];
	for (const driver of trace.drivers) {
		const scope = driver.module ? ` (${driver.module})` : "";
		lines.push(`${driver.file}:${driver.line}${scope} [${driver.kind}${driver.partial ? ", partial" : ""}] ${driver.statement}`);
		if (driver.references.length) lines.push(`  references: ${driver.references.join(", ")}`);
	}
	for (const warning of trace.warnings) lines.push(`Warning: ${warning}`);
	return lines.join("\n");
}
