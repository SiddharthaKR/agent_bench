/**
 * REL2-X: offline project understanding. Reads a Vivado project (.xpr XML is the source of truth) or a
 * plain RTL folder and returns one typed ProjectFacts object. Nothing is written into the project; the
 * optional cache lives under a caller-supplied directory. Whatever cannot be known offline is listed in
 * `unknowns` instead of being guessed.
 */
import { createHash } from "node:crypto";
import { blankAttributes } from "../verilog-attributes.ts";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseXdc } from "../autonomous/impl-gates.mjs";
import { parseVerilogPorts } from "../repo-map.ts";

export interface FactFile { path: string; exists: boolean; usedIn: string[]; library?: string }
export interface FactFileSet { name: string; type: string; files: FactFile[]; top?: string }
export interface FactIp { name: string; file: string; vlnv?: string; status?: string }
export interface FactClock { name?: string; periodNs?: number; ports: string[]; file: string; line: number }
export interface FactGeneratedClock { name?: string; source?: string; divideBy?: number; multiplyBy?: number; file: string; line: number }
export interface FactPin { port: string; pin?: string; ioStandard?: string; file: string; line: number }
/** params: named parameter overrides at the instance (.NAME(value)), as written. */
export interface FactInstance { module: string; name: string; ip: boolean; params?: Record<string, string> }
export interface FactModule { name: string; file: string; ports: string[]; instances: FactInstance[] }
export interface FactReset { module: string; name: string; via: "port-name" | "driver"; activeLow: boolean; detail: string }
export interface VivadoFacts {
	ran: boolean;
	compileOrder?: string[];
	ipStatus?: Record<string, string>;
	files?: string[];
	error?: string;
}

export interface ProjectFacts {
	kind: "xpr" | "rtl-folder" | "empty";
	root: string;
	xpr?: string;
	/** Every .xpr found, workspace-relative and sorted by depth then name. More than one means `xpr` is not an authoritative choice. */
	xprCandidates: string[];
	part?: string;
	top?: { name: string; source: "xpr" | "inferred" };
	topCandidates: string[];
	filesets: FactFileSet[];
	/** The active design source set: the SrcSet of the current synthesis run, else the only or first one (REL3-G4). */
	designSet?: string;
	/** The simulation set the project records as active (ActiveSimSet), if any. */
	simSet?: string;
	ips: FactIp[];
	blockDesigns: string[];
	clocks: FactClock[];
	generatedClocks: FactGeneratedClock[];
	pins: FactPin[];
	resets: FactReset[];
	modules: FactModule[];
	unknowns: string[];
	vivado?: VivadoFacts;
	/** Hash of every project input that fed these facts. */
	hash: string;
	/** True when the facts came from the cache. */
	cached: boolean;
}

export interface CollectOptions {
	cacheDir?: string;
	/** Workspace-relative .xpr chosen by the user when several exist. It must be one of the XPRs found. */
	xpr?: string;
}

/* ------------------------------- tiny XML ------------------------------- */

interface XmlNode { tag: string; attrs: Record<string, string>; children: XmlNode[] }

function unescapeXml(s: string): string {
	return s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

export function parseXml(xml: string): XmlNode {
	const root: XmlNode = { tag: "#root", attrs: {}, children: [] };
	const stack: XmlNode[] = [root];
	const body = xml.replace(/<!--[\s\S]*?-->/g, "").replace(/<\?[\s\S]*?\?>/g, "");
	for (const m of body.matchAll(/<(\/?)([A-Za-z_][\w:.-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g)) {
		const [, closing, tag, rawAttrs, selfClose] = m;
		if (closing) {
			if (stack.length > 1) stack.pop();
			continue;
		}
		const attrs: Record<string, string> = {};
		for (const a of rawAttrs!.matchAll(/([\w:.-]+)\s*=\s*"([^"]*)"/g)) attrs[a[1]!] = unescapeXml(a[2]!);
		const node: XmlNode = { tag: tag!, attrs, children: [] };
		stack[stack.length - 1]!.children.push(node);
		if (!selfClose) stack.push(node);
	}
	return root;
}

function find(node: XmlNode, tag: string): XmlNode[] {
	const out: XmlNode[] = [];
	const walk = (n: XmlNode): void => {
		for (const c of n.children) {
			if (c.tag === tag) out.push(c);
			walk(c);
		}
	};
	walk(node);
	return out;
}

function option(node: XmlNode, name: string): string | undefined {
	return find(node, "Option").find((o) => o.attrs.Name === name)?.attrs.Val;
}

/* ------------------------------- helpers ------------------------------- */

const posix = (p: string): string => p.split(path.sep).join("/");
const HDL_EXT = /\.(v|sv|vh|svh|vhd|vhdl)$/i;
const SKIP_DIR = /^(node_modules|\.git|\.Xil|runs|build|dist|.*\.(runs|cache|gen|sim|ip_user_files|hw|srcs))$/i;

async function walk(root: string, maxDepth = 6, maxFiles = 800): Promise<string[]> {
	const out: string[] = [];
	const visit = async (dir: string, depth: number): Promise<void> => {
		let entries;
		try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
		entries.sort((a, b) => a.name.localeCompare(b.name));
		for (const e of entries) {
			if (out.length >= maxFiles) return;
			const full = path.join(dir, e.name);
			if (e.isDirectory()) { if (depth < maxDepth && !SKIP_DIR.test(e.name)) await visit(full, depth + 1); }
			else if (e.isFile()) out.push(full);
		}
	};
	await visit(root, 0);
	return out;
}

async function readText(file: string): Promise<string | undefined> {
	try { return await readFile(file, "utf8"); } catch { return undefined; }
}

function stripVerilogComments(text: string): string {
	return blankAttributes(text).replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, "");
}
function stripVhdlComments(text: string): string {
	return text.replace(/--[^\n]*/g, "");
}

const RESET_NAME = /(?:^|_)(?:a?rst|a?reset)(?:_?n|_?b)?(?:_|$)/i;
const isReset = (name: string): boolean => RESET_NAME.test(name);
const isActiveLow = (name: string): boolean => /(?:rst|reset)(?:_?n|_?b)(?:_|$)/i.test(name) || /^n_?(?:rst|reset)/i.test(name);

/** Find the index of the bracket that closes the one opened at `open`. */
function matchClose(text: string, open: number): number {
	let depth = 0;
	for (let i = open; i < text.length; i++) {
		if (text[i] === "(") depth++;
		else if (text[i] === ")" && --depth === 0) return i;
	}
	return -1;
}

/* ----------------------------- HDL parsing ----------------------------- */

interface RawModule { name: string; file: string; ports: string[]; body: string; lang: "verilog" | "vhdl" }

function parseVerilogModules(file: string, raw: string): RawModule[] {
	const text = stripVerilogComments(raw);
	const out: RawModule[] = [];
	for (const m of text.matchAll(/\bmodule\s+(?:automatic\s+|static\s+)?([A-Za-z_]\w*)/g)) {
		const start = m.index! + m[0].length;
		const end = text.indexOf("endmodule", start);
		if (end < 0) continue;
		let i = start;
		while (/\s/.test(text[i] ?? "")) i++;
		if (text[i] === "#") {
			i++;
			while (/\s/.test(text[i] ?? "")) i++;
			if (text[i] === "(") { const c = matchClose(text, i); if (c < 0) continue; i = c + 1; }
		}
		while (/\s/.test(text[i] ?? "")) i++;
		let ports: string[] = [];
		let bodyStart = text.indexOf(";", i) + 1;
		if (text[i] === "(") {
			const c = matchClose(text, i);
			if (c < 0) continue;
			ports = parseVerilogPorts(text.slice(i + 1, c));
			bodyStart = text.indexOf(";", c) + 1;
		}
		out.push({ name: m[1]!, file, ports, body: text.slice(bodyStart, end), lang: "verilog" });
	}
	return out;
}

function parseVhdlEntities(file: string, raw: string): RawModule[] {
	const text = stripVhdlComments(raw);
	const out: RawModule[] = [];
	for (const m of text.matchAll(/\bentity\s+([A-Za-z_]\w*)\s+is\b([\s\S]*?)\bend\b/gi)) {
		const portIdx = m[2]!.search(/\bport\s*\(/i);
		const ports: string[] = [];
		if (portIdx >= 0) {
			const open = m[2]!.indexOf("(", portIdx);
			const c = matchClose(m[2]!, open);
			const block = m[2]!.slice(open + 1, c < 0 ? undefined : c);
			for (const decl of block.split(";")) {
				const names = decl.split(":")[0]!.split(",").map((s) => s.trim()).filter((s) => /^[A-Za-z_]\w*$/.test(s));
				ports.push(...names);
			}
		}
		// architectures of this entity form the body
		const archRe = new RegExp(`\\barchitecture\\s+\\w+\\s+of\\s+${m[1]}\\s+is\\b([\\s\\S]*?)\\bend\\b[^;]*;`, "gi");
		let body = "";
		for (const a of text.matchAll(archRe)) body += a[1] + "\n";
		out.push({ name: m[1]!, file, ports, body, lang: "vhdl" });
	}
	return out;
}

function findInstances(mod: RawModule, known: Map<string, boolean>): FactInstance[] {
	const found: Array<FactInstance & { at: number }> = [];
	for (const [name, ip] of known) {
		if (name === mod.name) continue;
		const e = name.replace(/[$]/g, "\\$&");
		const re = mod.lang === "verilog"
			? new RegExp(`(?:^|[\\s;)])${e}\\s*(?:#\\s*\\(((?:[^()]|\\((?:[^()]|\\([^()]*\\))*\\))*)\\)\\s*)?([A-Za-z_]\\w*)\\s*\\(`, "g")
			: new RegExp(`([A-Za-z_]\\w*)\\s*:\\s*(?:entity\\s+\\w+\\.|component\\s+)?${e}\\b\\s*(?:\\(\\w+\\)\\s*)?(?:generic|port)\\s+map`, "gi");
		for (const m of mod.body.matchAll(re)) {
			if (mod.lang !== "verilog") { found.push({ module: name, name: m[1]!, ip, at: m.index! }); continue; }
			const params = Object.fromEntries([...(m[1] ?? "").matchAll(/\.\s*([A-Za-z_]\w*)\s*\(\s*([^()]*?)\s*\)/g)].map((p) => [p[1]!, p[2]!]));
			found.push({ module: name, name: m[2]!, ip, at: m.index!, ...(Object.keys(params).length ? { params } : {}) });
		}
	}
	return found.sort((a, b) => a.at - b.at).map(({ at: _at, ...instance }) => instance);
}

function findResets(mod: RawModule): FactReset[] {
	const out: FactReset[] = [];
	const seen = new Set<string>();
	const add = (name: string, via: FactReset["via"], detail: string): void => {
		if (seen.has(name)) return;
		seen.add(name);
		out.push({ module: mod.name, name, via, activeLow: isActiveLow(name), detail });
	};
	for (const port of mod.ports) if (isReset(port)) add(port, "port-name", "module port");
	const body = mod.body;
	const id = "([A-Za-z_]\\w*)";
	for (const m of body.matchAll(new RegExp(`\\bassign\\s+${id}\\s*=`, "g"))) if (isReset(m[1]!)) add(m[1]!, "driver", "continuous assign");
	for (const m of body.matchAll(new RegExp(`\\b(?:wire|logic)\\s+(?:\\[[^\\]]*\\]\\s*)?${id}\\s*=`, "g"))) if (isReset(m[1]!)) add(m[1]!, "driver", "wire initialiser");
	for (const m of body.matchAll(new RegExp(`(?:^|[;\\s])${id}\\s*<=`, "g"))) if (isReset(m[1]!) && mod.lang === "verilog") add(m[1]!, "driver", "register assigned in an always block");
	for (const m of body.matchAll(new RegExp(`\\b${id}\\s*<=`, "gi"))) if (isReset(m[1]!) && mod.lang === "vhdl") add(m[1]!, "driver", "signal assignment");
	return out;
}

/* --------------------------------- XDC --------------------------------- */

function xdcPorts(text: string): string[] {
	const out: string[] = [];
	for (const m of text.matchAll(/get_ports\s+(?:-[A-Za-z]+\s+)*(?:\{([^}]*)\}|([^\s\]]+))/g)) {
		const list = (m[1] ?? m[2] ?? "").split(/\s+/).filter(Boolean);
		out.push(...list);
	}
	return out;
}

function parseXdcFacts(file: string, text: string, facts: Pick<ProjectFacts, "clocks" | "generatedClocks" | "pins">): void {
	const pinFor = new Map<string, FactPin>(facts.pins.map((p) => [p.port, p]));
	for (const st of parseXdc(text)) {
		const t = st.text;
		const cmd = /^\S+/.exec(t)?.[0] ?? "";
		const flag = (name: string): string | undefined => new RegExp(`${name}\\s+(?:\\{([^}]*)\\}|(-?[\\w.]+))`).exec(t)?.slice(1).find(Boolean);
		if (cmd === "create_clock") {
			const period = flag("-period");
			facts.clocks.push({ name: flag("-name"), periodNs: period === undefined ? undefined : Number(period), ports: xdcPorts(t), file, line: st.line });
		} else if (cmd === "create_generated_clock") {
			const div = flag("-divide_by"), mul = flag("-multiply_by");
			const src = /-source\s+\[get_\w+\s+(?:\{([^}]*)\}|([^\s\]]+))\]/.exec(t);
			facts.generatedClocks.push({ name: flag("-name"), source: (src?.[1] ?? src?.[2]), divideBy: div ? Number(div) : undefined, multiplyBy: mul ? Number(mul) : undefined, file, line: st.line });
		} else if (cmd === "set_property") {
			const pin = /PACKAGE_PIN\s+(\S+?)(?=[\s}]|$)/.exec(t)?.[1];
			const std = /IOSTANDARD\s+(\S+?)(?=[\s}]|$)/.exec(t)?.[1];
			if (!pin && !std) continue;
			for (const port of xdcPorts(t)) {
				const entry = pinFor.get(port) ?? { port, file, line: st.line };
				if (!pinFor.has(port)) { pinFor.set(port, entry); facts.pins.push(entry); }
				if (pin) entry.pin = pin;
				if (std) entry.ioStandard = std;
			}
		}
	}
}

/* ------------------------------ collection ------------------------------ */

function resolveXprPath(raw: string, xprDir: string, stem: string): { abs?: string; unresolved?: string } {
	const dirs: Record<string, string> = {
		PPRDIR: xprDir, PSRCDIR: path.join(xprDir, `${stem}.srcs`), PRUNDIR: path.join(xprDir, `${stem}.runs`),
		PGENDIR: path.join(xprDir, `${stem}.gen`), PCACHEDIR: path.join(xprDir, `${stem}.cache`),
		PIPUSERFILESDIR: path.join(xprDir, `${stem}.ip_user_files`),
	};
	const m = /^\$\{?(P[A-Z]+)\}?(.*)$/.exec(raw);
	if (m) {
		const base = dirs[m[1]!];
		return base ? { abs: path.normalize(path.join(base, m[2]!)) } : { unresolved: raw };
	}
	return { abs: path.isAbsolute(raw) ? path.normalize(raw) : path.normalize(path.join(xprDir, raw)) };
}

async function findXpr(root: string): Promise<{ xpr?: string; extra: string[] }> {
	const found: string[] = [];
	// GUI-created projects often sit a few folders down (hw/vivado/<name>/<name>.xpr).
	for (const file of await walk(root, 4)) if (/\.xpr$/i.test(file)) found.push(file);
	found.sort((a, b) => a.split(path.sep).length - b.split(path.sep).length || a.localeCompare(b));
	return { xpr: found[0], extra: found.slice(1) };
}

function inferTop(modules: FactModule[], testbenchOnly: Set<string>): { candidates: string[]; testbenches: string[] } {
	const instantiated = new Set(modules.flatMap((m) => m.instances.map((i) => i.module)));
	const roots = modules.filter((m) => !instantiated.has(m.name)).map((m) => m.name);
	const isTb = (name: string): boolean => testbenchOnly.has(name) || /^(tb_|test_)|(_tb|_test)$|^(tb|testbench)$/i.test(name);
	const designRoots = roots.filter((n) => !isTb(n));
	return { candidates: [...new Set(designRoots)].sort(), testbenches: roots.filter(isTb).sort() };
}

async function analyze(root: string, chosen?: string): Promise<Omit<ProjectFacts, "cached">> {
	const unknowns: string[] = [];
	const found = await findXpr(root);
	let { xpr, extra } = found;
	if (chosen) {
		const all = [found.xpr, ...found.extra].filter((file): file is string => Boolean(file));
		const match = all.find((file) => posix(path.relative(root, file)) === posix(chosen));
		if (!match) throw new Error(`${chosen} is not one of the Vivado projects in this folder.`);
		xpr = match;
		extra = all.filter((file) => file !== match);
	}
	const facts: Omit<ProjectFacts, "cached" | "hash"> = {
		kind: "empty", root, xprCandidates: [], topCandidates: [], filesets: [], ips: [], blockDesigns: [], clocks: [], generatedClocks: [], pins: [], resets: [], modules: [], unknowns,
	};
	const hashInputs: Array<[string, string]> = [];
	const rel = (base: string, abs: string): string => posix(path.relative(base, abs));
	let designFiles: string[] = [];
	let simFiles: string[] = [];
	const xdcFiles: string[] = [];
	let xprTop: string | undefined;
	let baseDir = root;

	if (xpr) {
		facts.kind = "xpr";
		const xprDir = path.dirname(xpr);
		baseDir = xprDir;
		facts.xpr = rel(root, xpr);
		facts.xprCandidates = [xpr, ...extra].map((file) => rel(root, file));
		// IL4: the list of projects is part of the facts, so a project added later is not hidden by the cache.
		hashInputs.push(["(xpr candidates)", facts.xprCandidates.join("\n")]);
		const stem = path.basename(xpr).replace(/\.xpr$/i, "");
		if (extra.length && !chosen) unknowns.push(`more than one .xpr found; using ${facts.xpr} (others: ${extra.map((e) => rel(root, e)).join(", ")})`);
		const xml = await readFile(xpr, "utf8");
		hashInputs.push([facts.xpr, xml]);
		const tree = parseXml(xml);
		facts.part = option(tree, "Part") || find(tree, "Run").find((r) => r.attrs.Part)?.attrs.Part;
		if (!facts.part) unknowns.push("part not found in the project file");
		const designSets = find(tree, "FileSet").filter((f) => f.attrs.Type === "DesignSrcs");
		// Vivado records the active design set only as the SrcSet of the current synthesis run.
		const currentSynth = find(tree, "Run").find((r) => /Synth/i.test(r.attrs.Type ?? "") && r.attrs.State === "current")?.attrs.SrcSet;
		const active = designSets.find((f) => f.attrs.Name === currentSynth) ?? designSets[0];
		if (active) facts.designSet = active.attrs.Name;
		const activeSim = option(tree, "ActiveSimSet");
		if (activeSim) facts.simSet = activeSim;
		if (designSets.length > 1 && active?.attrs.Name !== currentSynth) unknowns.push(`${designSets.length} design source sets; the active one is not recorded in the .xpr (using ${designSets[0]!.attrs.Name})`);
		for (const fs of find(tree, "FileSet")) {
			const set: FactFileSet = { name: fs.attrs.Name ?? "", type: fs.attrs.Type ?? "", files: [], top: undefined };
			set.top = option(fs, "TopModule") || undefined;
			for (const f of fs.children.filter((c) => c.tag === "File")) {
				const resolved = resolveXprPath(f.attrs.Path ?? "", xprDir, stem);
				if (!resolved.abs) { unknowns.push(`unresolved path variable in ${set.name}: ${resolved.unresolved}`); continue; }
				const relPath = rel(xprDir, resolved.abs);
				const attrs = find(f, "Attr");
				const exists = existsSync(resolved.abs);
				set.files.push({ path: relPath, exists, usedIn: attrs.filter((a) => a.attrs.Name === "UsedIn").map((a) => a.attrs.Val ?? ""), library: attrs.find((a) => a.attrs.Name === "Library")?.attrs.Val });
				if (!exists) unknowns.push(`file missing on disk: ${relPath} (listed in ${set.name})`);
				else if (/\.xdc$/i.test(relPath) && set.type === "Constrs") xdcFiles.push(resolved.abs);
				else if (set.type === "DesignSrcs" && set.name === facts.designSet && HDL_EXT.test(relPath)) designFiles.push(resolved.abs);
				else if (set.type === "SimulationSrcs" && HDL_EXT.test(relPath)) simFiles.push(resolved.abs);
				if (/\.xci$/i.test(relPath) && exists) {
					const xci = await readText(resolved.abs);
					if (xci) hashInputs.push([relPath, xci]);
					const json = xci && /"component_reference"\s*:\s*"([^"]+)"/.exec(xci)?.[1];
					const v = xci && /spirit:vendor="([^"]+)"\s+spirit:library="([^"]+)"\s+spirit:name="([^"]+)"\s+spirit:version="([^"]+)"/.exec(xci);
					facts.ips.push({ name: path.basename(relPath, path.extname(relPath)), file: relPath, vlnv: json || (v ? `${v[1]}:${v[2]}:${v[3]}:${v[4]}` : undefined) });
				} else if (/\.bd$/i.test(relPath)) {
					facts.blockDesigns.push(path.basename(relPath, ".bd"));
					const bd = exists ? await readText(resolved.abs) : undefined;
					if (bd) hashInputs.push([relPath, bd]);
				}
			}
			facts.filesets.push(set);
		}
		xprTop = facts.filesets.find((f) => f.type === "DesignSrcs" && f.name === facts.designSet)?.top;
		if (facts.ips.length) unknowns.push(`IP status (up to date or locked) not known offline for ${facts.ips.length} IP; needs the Vivado stage`);
		if (facts.blockDesigns.length) unknowns.push(`block design contents not parsed offline for: ${facts.blockDesigns.join(", ")}; run bd_info to read its blocks, streams, clocks, resets and debug cores`);
		unknowns.push("compile order is the listing order in the .xpr; Vivado's computed order needs the Vivado stage");
		if (!xdcFiles.length) unknowns.push("no constraint files in the project");
	} else {
		const files = await walk(root);
		designFiles = files.filter((f) => HDL_EXT.test(f));
		xdcFiles.push(...files.filter((f) => /\.xdc$/i.test(f)));
		if (designFiles.length) {
			facts.kind = "rtl-folder";
			const tbRe = /(^|[\\/])(tb|sim|testbench|bench)[\\/]/i;
			simFiles = designFiles.filter((f) => tbRe.test(rel(root, f)));
			designFiles = designFiles.filter((f) => !simFiles.includes(f));
			if (!xdcFiles.length) unknowns.push("no constraints found; clocks, pins and I/O standards are unknown");
			unknowns.push("part not known: there is no project file");
		} else {
			unknowns.push("no Vivado project and no HDL sources found in this folder");
		}
	}

	// Constraints
	for (const abs of xdcFiles) {
		const text = await readText(abs);
		if (text === undefined) continue;
		hashInputs.push([rel(baseDir, abs), text]);
		parseXdcFacts(rel(baseDir, abs), text, facts);
	}

	// HDL hierarchy
	const ipNames = new Map<string, boolean>(facts.ips.map((i) => [i.name, true]));
	const raw: RawModule[] = [];
	for (const abs of [...designFiles, ...simFiles]) {
		const text = await readText(abs);
		if (text === undefined) continue;
		const file = rel(baseDir, abs);
		hashInputs.push([file, text]);
		raw.push(...(/\.(vhd|vhdl)$/i.test(abs) ? parseVhdlEntities(file, text) : parseVerilogModules(file, text)));
	}
	const known = new Map<string, boolean>(ipNames);
	for (const m of raw) known.set(m.name, false);
	for (const name of ipNames.keys()) if (raw.some((m) => m.name === name)) known.set(name, false);
	const simModules = new Set(raw.filter((m) => simFiles.some((s) => rel(baseDir, s) === m.file)).map((m) => m.name));
	for (const m of raw) {
		facts.modules.push({ name: m.name, file: m.file, ports: m.ports, instances: findInstances(m, known) });
		facts.resets.push(...findResets(m));
	}

	// Top
	const { candidates, testbenches } = inferTop(facts.modules, simModules);
	facts.topCandidates = candidates;
	if (xprTop) {
		facts.top = { name: xprTop, source: "xpr" };
		if (facts.modules.length && !facts.modules.some((m) => m.name === xprTop)) unknowns.push(`top ${xprTop} named by the project was not found in the parsed sources`);
	} else if (candidates.length === 1) {
		facts.top = { name: candidates[0]!, source: "inferred" };
	} else if (candidates.length > 1) {
		unknowns.push(`ambiguous top: ${candidates.join(", ")} are all uninstantiated; choose one`);
	} else if (facts.modules.length) {
		unknowns.push(`top not found: every module is instantiated${testbenches.length ? ` (testbenches: ${testbenches.join(", ")})` : ""}`);
	}
	if (facts.kind === "xpr" && !xprTop && candidates.length === 1) facts.top = { name: candidates[0]!, source: "inferred" };

	const h = createHash("sha256");
	for (const [name, content] of hashInputs.sort((a, b) => a[0].localeCompare(b[0]))) h.update(`${name}\0${content.replace(/\r\n/g, "\n")}\0`);
	return { ...facts, hash: h.digest("hex") };
}

const memory = new Map<string, Omit<ProjectFacts, "cached">>();

export async function collectProjectFacts(root: string, options: CollectOptions = {}): Promise<ProjectFacts> {
	const abs = path.resolve(root);
	const fresh = await analyze(abs, options.xpr);
	const key = `${createHash("sha256").update(abs + "\0" + (fresh.xpr ?? "")).digest("hex").slice(0, 16)}-${fresh.hash.slice(0, 32)}`;
	const hit = options.cacheDir
		? await readText(path.join(options.cacheDir, `project-facts-${key}.json`)).then((t) => (t ? JSON.parse(t) as Omit<ProjectFacts, "cached"> : memory.get(key)))
		: memory.get(key);
	if (hit && hit.hash === fresh.hash) return { ...hit, cached: true };
	memory.set(key, fresh);
	if (options.cacheDir) {
		await mkdir(options.cacheDir, { recursive: true });
		await writeFile(path.join(options.cacheDir, `project-facts-${key}.json`), JSON.stringify(fresh));
	}
	return { ...fresh, cached: false };
}

/* ------------------------------- summary ------------------------------- */

export function summarizeProjectFacts(f: ProjectFacts, maxUnknowns = 5): string {
	if (f.kind === "empty") return `## Project facts\nNo project or HDL found.\nUnknown: ${f.unknowns.join("; ")}`;
	const lines = ["## Project facts (detected offline, not approved)"];
	const src = f.xpr ? `Vivado project ${f.xpr}` : "RTL folder (no .xpr)";
	lines.push(`${src}${f.part ? `; part ${f.part}` : "; part unknown"}`);
	if (f.top) lines.push(`top: ${f.top.name} (${f.top.source === "xpr" ? `from ${f.xpr}` : "inferred: the only uninstantiated module"})`);
	else if (f.topCandidates.length > 1) lines.push(`top: ambiguous (${f.topCandidates.join(", ")})`);
	else lines.push("top: unknown");
	for (const fs of f.filesets) lines.push(`${fs.name} (${fs.type}): ${fs.files.length} files${fs.top ? `, top ${fs.top}` : ""}`);
	if (!f.filesets.length) lines.push(`${f.modules.length} modules in ${new Set(f.modules.map((m) => m.file)).size} files`);
	if (f.ips.length) lines.push(`IP: ${f.ips.map((i) => i.name).join(", ")}`);
	if (f.blockDesigns.length) lines.push(`Block designs: ${f.blockDesigns.join(", ")}`);
	const clocks = f.clocks.map((c) => `${c.name ?? "(unnamed)"} ${c.periodNs ?? "?"} ns on ${c.ports.join("/") || "?"} (${c.file}:${c.line})`);
	if (clocks.length) lines.push(`Clocks: ${clocks.join("; ")}`);
	if (f.generatedClocks.length) lines.push(`Generated clocks: ${f.generatedClocks.map((c) => `${c.name ?? "(unnamed)"}${c.divideBy ? ` /${c.divideBy}` : ""}${c.source ? ` from ${c.source}` : ""}`).join("; ")}`);
	if (f.pins.length) lines.push(`Pins: ${f.pins.length} constrained ports (${[...new Set(f.pins.map((p) => p.ioStandard).filter(Boolean))].join(", ") || "no I/O standard"})`);
	const hier = f.modules.filter((m) => m.instances.length).slice(0, 6).map((m) => `${m.name} -> ${m.instances.map((i) => i.name + (i.ip ? "(IP)" : "")).join(", ")}`);
	if (hier.length) lines.push(`Hierarchy: ${hier.join("; ")}`);
	if (f.resets.length) lines.push(`Resets: ${f.resets.slice(0, 8).map((r) => `${r.module}.${r.name} (${r.via}, active ${r.activeLow ? "low" : "high"})`).join("; ")}`);
	if (f.vivado) lines.push(f.vivado.ran ? `Vivado stage: ran (${f.vivado.compileOrder?.length ?? 0} files in compile order)` : `Vivado stage: ${f.vivado.error ?? "not run"}`);
	if (f.unknowns.length) lines.push(`Unknown: ${f.unknowns.slice(0, maxUnknowns).join("; ")}${f.unknowns.length > maxUnknowns ? `; +${f.unknowns.length - maxUnknowns} more` : ""}`);
	return lines.join("\n");
}
