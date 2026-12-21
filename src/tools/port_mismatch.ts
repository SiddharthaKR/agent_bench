import { designHeaders } from "./interface.ts";
import { resolveInWorkspace } from "./paths.ts";

/**
 * A compile error that names a port the instantiated module does not declare. Where the compiler
 * reports it (the instance) is not necessarily where the cause is: an edit to the module's header
 * produces the same message in an unchanged, possibly protected, testbench.
 */
export interface PortMismatch { file: string; line: number; port: string; instance?: string; message: string }

const ICARUS = /^(.+?):(\d+):\s*error:\s*port\s+(?:``|`|')?([A-Za-z_][\w$]*)(?:''|'|`)?\s+is not a port of\s+([A-Za-z_][\w$.]*?)\.?\s*$/i;
const VERILATOR = /^%Error(?:-PINNOTFOUND)?:\s*(.+?):(\d+):(?:\d+:)?\s*Pin not found:\s*'([A-Za-z_][\w$]*)'/i;

/** Only located messages count: without a file and line the cause cannot be weighed. */
export function portMismatches(lines: string[]): PortMismatch[] {
	const found: PortMismatch[] = [];
	for (const raw of lines) {
		const message = raw.trim();
		const icarus = ICARUS.exec(message);
		const verilator = icarus ? undefined : VERILATOR.exec(message);
		const match = icarus ?? verilator;
		if (!match) continue;
		found.push({ file: match[1]!.trim().replace(/\\/g, "/"), line: Number(match[2]), port: match[3]!, ...(icarus ? { instance: icarus[4]! } : {}), message });
	}
	return found;
}

const fold = (value: string) => process.platform === "win32" ? value.toLowerCase() : value;

/** Same matching as the edit guard: an entry names a file, or a folder when it ends in a slash. */
export function isProtectedPath(workspace: string, rel: string, protect: string[] = []): boolean {
	const target = resolveInWorkspace(workspace, rel);
	if (!target.ok) return false;
	return protect.some((entry) => {
		const given = resolveInWorkspace(workspace, entry);
		if (!given.ok) return false;
		const name = fold(given.rel);
		return fold(target.rel) === name || (/[\\/]\s*$/.test(entry) && (name === "." || fold(target.rel).startsWith(`${name}/`)));
	});
}

const strip = (text: string) => text.replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, " ");
const escape = (text: string) => text.replace(/[$.*+?^()[\]{}|\\]/g, "\\$&");

/**
 * Location and likely cause of the first mismatch, kept apart. Names the module's actual ports when its
 * header is among the compiled sources, and never blames one file outright: the worker checks first.
 */
export function interfaceMismatchText(mismatches: PortMismatch[], sources: { rel: string; text: string; testbench: boolean; protected: boolean }[]): string | undefined {
	const first = mismatches[0];
	if (!first) return undefined;
	const at = sources.find((source) => fold(source.rel) === fold(first.file));
	if (!at) return undefined;
	const ports = [...new Set(mismatches.filter((m) => fold(m.file) === fold(first.file) && m.instance === first.instance).map((m) => m.port))];
	const type = first.instance
		? new RegExp(`\\b([A-Za-z_][\\w$]*)\\s*(?:#\\s*\\((?:[^()]|\\([^()]*\\))*\\)\\s*)?\\b${escape(first.instance)}\\s*\\(`).exec(strip(at.text))?.[1]
		: undefined;
	let header: { rel: string; ports: string[] } | undefined;
	for (const source of type ? sources : []) {
		const module = designHeaders(source.text)?.find((h) => h.name === type);
		if (module) { header = { rel: source.rel, ports: module.ports.map((p) => p.name) }; break; }
	}
	const named = ports.length > 1 ? `ports ${ports.join(", ")}` : `port ${ports[0]}`;
	const module = type ? `module ${type}${header ? ` (${header.rel})` : ""}` : "the instantiated module";
	const lines = [
		`Location: ${first.file}:${first.line} (${at.testbench ? "testbench" : "design"}). Likely cause: interface mismatch: ${first.instance ? `instance ${first.instance}` : "an instance"} connects ${named}, which ${module} does not declare${header ? `; its ports are ${header.ports.join(", ")}` : ""}.`,
		`Before editing, check whether a recent edit renamed or removed ${ports.length > 1 ? "these ports" : "this port"} in ${type ? `module ${type}` : "the module"}, and compare its ports with the existing interface (the instance and the specification).`,
		at.protected
			? `${first.file} is protected: do not edit it. If the module's ports changed, restore the existing names there; otherwise report the conflict.`
			: `Change ${first.file} only if the existing interface itself is wrong.`,
	];
	return lines.join(" ");
}
