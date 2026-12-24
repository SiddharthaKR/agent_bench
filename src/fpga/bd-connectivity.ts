import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

export type BdFindingKind = "address" | "clock" | "reset" | "interface";
export type BdFindingSeverity = "error" | "warning";

export interface BdFinding {
	kind: BdFindingKind;
	severity: BdFindingSeverity;
	cell: string;
	pin?: string;
	message: string;
}

export interface BdCell {
	name: string;
	type: string;
	vlnv?: string;
	ipName?: string;
	config: Record<string, string>;
	pins: Record<string, Record<string, string>>;
	intfPins: Record<string, Record<string, string>>;
}

export interface BdPort {
	name: string;
	dir?: string;
	type?: string;
	config: Record<string, string>;
}

export interface BdIntfPort {
	name: string;
	mode?: string;
	vlnv?: string;
	config: Record<string, string>;
}

export interface BdEndpoint {
	kind: "pin" | "port" | "intf_pin" | "intf_port";
	cell?: string;
	pin: string;
	raw: string;
}

export interface BdNet {
	name: string;
	endpoints: BdEndpoint[];
}

export interface BdIntfNet {
	name: string;
	endpoints: BdEndpoint[];
}

export interface BdAddressAssignment {
	space: string;
	segment: string;
	cell: string;
	intf: string;
	offset: bigint;
	range: bigint;
	offsetHex: string;
	rangeHex: string;
}

export interface BdConnectivityReport {
	findings: BdFinding[];
	cells: Record<string, BdCell>;
	nets: Record<string, BdNet>;
	intfNets: Record<string, BdIntfNet>;
	ports: Record<string, BdPort>;
	intfPorts: Record<string, BdIntfPort>;
	addresses: BdAddressAssignment[];
}

interface TclWord {
	raw: string;
	kind: "bare" | "brace" | "double" | "bracket";
}

const MAX_INPUT_CHARS = 2_000_000;
const MAX_COMMANDS = 50_000;
const MAX_DEPTH = 16;

function normalizePath(raw: string): string {
	return raw.trim().replace(/^\/+/, "");
}

function formatHexBigInt(value: bigint): string {
	return `0x${value.toString(16)}`;
}

/** Parse Vivado hex, decimal, or K/M/G-suffixed integer literals into BigInt. */
function parseAddressValue(raw: string): bigint | null {
	const cleaned = raw.trim().replace(/_/g, "");
	if (!cleaned) return null;
	if (/^0x[0-9a-f]+$/i.test(cleaned)) {
		return BigInt(cleaned);
	}
	const sizeMatch = /^(\d+)\s*([kmg])b?$/i.exec(cleaned);
	if (sizeMatch) {
		const num = BigInt(sizeMatch[1]!);
		const unit = sizeMatch[2]!.toLowerCase();
		const scale = unit === "k" ? 1024n : unit === "m" ? 1024n * 1024n : 1024n * 1024n * 1024n;
		return num * scale;
	}
	if (/^\d+$/.test(cleaned)) {
		return BigInt(cleaned);
	}
	return null;
}

function isHorizontalSpace(ch: string): boolean {
	return ch === " " || ch === "\t";
}

/** Split Tcl source into command word arrays while honoring braces, quotes, brackets, comments, and line continuations. */
function splitTclCommands(source: string): TclWord[][] {
	const text = source.slice(0, MAX_INPUT_CHARS).replace(/\r\n?/g, "\n");
	const len = text.length;
	const commands: TclWord[][] = [];
	let i = 0;

	const skipLineContinuation = (): boolean => {
		if (text[i] === "\\" && text[i + 1] === "\n") {
			i += 2;
			while (i < len && isHorizontalSpace(text[i]!)) i++;
			return true;
		}
		return false;
	};

	while (i < len && commands.length < MAX_COMMANDS) {
		// Skip leading whitespace, empty lines, semicolons, and line continuations
		while (i < len) {
			const ch = text[i]!;
			if (ch === " " || ch === "\t" || ch === "\n" || ch === ";") {
				i++;
				continue;
			}
			if (skipLineContinuation()) continue;
			break;
		}
		if (i >= len) break;

		// Skip comment line starting with '#' at command start (respecting '\' continuation)
		if (text[i] === "#") {
			while (i < len) {
				if (text[i] === "\\" && text[i + 1] === "\n") {
					i += 2;
					continue;
				}
				if (text[i] === "\n") {
					i++;
					break;
				}
				i++;
			}
			continue;
		}

		const words: TclWord[] = [];
		while (i < len) {
			while (i < len) {
				const ch = text[i]!;
				if (isHorizontalSpace(ch)) {
					i++;
					continue;
				}
				if (skipLineContinuation()) continue;
				break;
			}
			if (i >= len) break;
			const ch = text[i]!;
			if (ch === "\n" || ch === ";") {
				i++;
				break;
			}

			if (ch === "{") {
				i++;
				let depth = 1;
				let out = "";
				while (i < len && depth > 0) {
					const c = text[i]!;
					if (c === "\\" && text[i + 1] === "\n") {
						i += 2;
						while (i < len && isHorizontalSpace(text[i]!)) i++;
						out += " ";
						continue;
					}
					if (c === "\\" && i + 1 < len) {
						out += c + text[i + 1]!;
						i += 2;
						continue;
					}
					if (c === "{") {
						depth++;
						out += c;
						i++;
						continue;
					}
					if (c === "}") {
						depth--;
						if (depth > 0) out += c;
						i++;
						continue;
					}
					out += c;
					i++;
				}
				words.push({ raw: out, kind: "brace" });
			} else if (ch === "\"") {
				i++;
				let out = "";
				let bracketDepth = 0;
				while (i < len) {
					const c = text[i]!;
					if (c === "\\" && text[i + 1] === "\n") {
						i += 2;
						while (i < len && isHorizontalSpace(text[i]!)) i++;
						out += " ";
						continue;
					}
					if (c === "\\" && i + 1 < len) {
						out += text[i + 1]!;
						i += 2;
						continue;
					}
					if (c === "[") {
						bracketDepth++;
						out += c;
						i++;
						continue;
					}
					if (c === "]" && bracketDepth > 0) {
						bracketDepth--;
						out += c;
						i++;
						continue;
					}
					if (c === "\"" && bracketDepth === 0) {
						i++;
						break;
					}
					out += c;
					i++;
				}
				words.push({ raw: out, kind: "double" });
			} else if (ch === "[") {
				const start = i;
				const inner = readBracketExpr(text, i);
				i = inner.nextIndex;
				// If the word continues immediately without whitespace/separator, treat as bare word
				const next = text[i];
				if (i < len && next !== undefined && !isHorizontalSpace(next) && next !== "\n" && next !== ";") {
					let out = text.slice(start, i);
					out += readBareSuffix(text, i, (nextIdx) => {
						i = nextIdx;
					});
					words.push({ raw: out, kind: "bare" });
				} else {
					words.push({ raw: inner.content, kind: "bracket" });
				}
			} else {
				let out = "";
				while (i < len) {
					const c = text[i]!;
					if (isHorizontalSpace(c) || c === "\n" || c === ";") break;
					if (c === "\\" && text[i + 1] === "\n") break;
					if (c === "\\" && i + 1 < len) {
						out += text[i + 1]!;
						i += 2;
						continue;
					}
					if (c === "[") {
						const br = readBracketExpr(text, i);
						out += text.slice(i, br.nextIndex);
						i = br.nextIndex;
						continue;
					}
					out += c;
					i++;
				}
				words.push({ raw: out, kind: "bare" });
			}
		}

		if (words.length > 0) commands.push(words);
	}

	return commands;
}

function readBareSuffix(text: string, start: number, setIdx: (idx: number) => void): string {
	let i = start;
	let out = "";
	while (i < text.length) {
		const c = text[i]!;
		if (isHorizontalSpace(c) || c === "\n" || c === ";") break;
		if (c === "\\" && text[i + 1] === "\n") break;
		if (c === "\\" && i + 1 < text.length) {
			out += text[i + 1]!;
			i += 2;
			continue;
		}
		if (c === "[") {
			const br = readBracketExpr(text, i);
			out += text.slice(i, br.nextIndex);
			i = br.nextIndex;
			continue;
		}
		out += c;
		i++;
	}
	setIdx(i);
	return out;
}

function readBracketExpr(text: string, start: number): { content: string; nextIndex: number } {
	let i = start + 1;
	let depth = 1;
	let braceDepth = 0;
	let inDouble = false;
	let out = "";

	while (i < text.length && depth > 0) {
		const c = text[i]!;
		if (c === "\\" && text[i + 1] === "\n") {
			i += 2;
			while (i < text.length && isHorizontalSpace(text[i]!)) i++;
			out += " ";
			continue;
		}
		if (c === "\\" && i + 1 < text.length) {
			out += c + text[i + 1]!;
			i += 2;
			continue;
		}
		if (!inDouble) {
			if (c === "{") {
				braceDepth++;
			} else if (c === "}" && braceDepth > 0) {
				braceDepth--;
			} else if (braceDepth === 0) {
				if (c === "\"") {
					inDouble = true;
				} else if (c === "[") {
					depth++;
				} else if (c === "]") {
					depth--;
					if (depth === 0) {
						i++;
						break;
					}
				}
			}
		} else if (c === "\"") {
			inDouble = false;
		}
		out += c;
		i++;
	}

	return { content: out, nextIndex: i };
}

function splitTclListWords(raw: string): TclWord[] {
	const cmds = splitTclCommands(raw.replace(/\n/g, " "));
	return cmds.flat();
}

interface TargetRef {
	kind: "cell" | "pin" | "intf_pin" | "port" | "intf_port";
	cell?: string;
	name: string;
}

interface TclProc {
	params: Array<{ name: string; defaultVal?: string }>;
	body: string;
}

interface LocalFrame {
	vars: Map<string, string>;
	linkedGlobals: Set<string>;
}

interface ParserState {
	cells: Record<string, BdCell>;
	ports: Record<string, BdPort>;
	intfPorts: Record<string, BdIntfPort>;
	nets: Record<string, BdNet>;
	intfNets: Record<string, BdIntfNet>;
	addresses: BdAddressAssignment[];
	globalVars: Map<string, string>;
	localFrames: LocalFrame[];
	procs: Map<string, TclProc>;
	currentInstance: string;
	calledRootDesign: boolean;
	hasBareAssignAddress: boolean;
	pinToNet: Map<string, string>;
	intfToNet: Map<string, string>;
	autoNetCounter: number;
	autoIntfNetCounter: number;
}

function extractIpName(vlnv: string | undefined): string | undefined {
	if (!vlnv) return undefined;
	const parts = vlnv.split(":");
	return parts.length >= 3 ? parts[2] : undefined;
}

function ensureCell(state: ParserState, rawName: string): BdCell {
	const name = normalizePath(rawName);
	let cell = state.cells[name];
	if (!cell) {
		cell = {
			name,
			type: "ip",
			config: {},
			pins: {},
			intfPins: {},
		};
		state.cells[name] = cell;
	}
	return cell;
}

function ensurePin(cell: BdCell, pinName: string): Record<string, string> {
	let props = cell.pins[pinName];
	if (!props) {
		props = {};
		cell.pins[pinName] = props;
	}
	return props;
}

function ensureIntfPin(cell: BdCell, intfName: string): Record<string, string> {
	let props = cell.intfPins[intfName];
	if (!props) {
		props = {};
		cell.intfPins[intfName] = props;
	}
	return props;
}

function splitCellAndPin(path: string): { cell: string; pin: string } | null {
	const clean = normalizePath(path);
	const slash = clean.lastIndexOf("/");
	if (slash <= 0 || slash >= clean.length - 1) return null;
	return {
		cell: clean.slice(0, slash),
		pin: clean.slice(slash + 1),
	};
}

function getVar(state: ParserState, name: string): string | undefined {
	const top = state.localFrames[state.localFrames.length - 1];
	if (top && !top.linkedGlobals.has(name) && top.vars.has(name)) {
		return top.vars.get(name);
	}
	return state.globalVars.get(name);
}

function setVar(state: ParserState, name: string, value: string): void {
	const top = state.localFrames[state.localFrames.length - 1];
	if (top && !top.linkedGlobals.has(name)) {
		top.vars.set(name, value);
		return;
	}
	state.globalVars.set(name, value);
}

function resolvePathInInstance(currentInstance: string, rawPath: string): string {
	const trimmed = rawPath.trim();
	if (!trimmed || trimmed === "/") return "";
	if (trimmed === ".") return currentInstance;
	if (trimmed.startsWith("/")) return normalizePath(trimmed);
	const norm = normalizePath(trimmed);
	if (!norm) return currentInstance;
	return currentInstance ? `${currentInstance}/${norm}` : norm;
}

function substituteVar(state: ParserState, word: TclWord): string {
	if (word.kind === "brace") return word.raw;
	const trimmed = word.raw.trim();
	const simpleVar = /^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/.exec(trimmed);
	if (simpleVar) {
		return getVar(state, simpleVar[1]!) ?? trimmed;
	}
	return word.raw.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (full, b, bare) => {
		const key = (b ?? bare) as string;
		return getVar(state, key) ?? full;
	});
}

function resolveWordValue(state: ParserState, word: TclWord, depth: number): string {
	if (word.kind === "brace") return word.raw;
	if (word.kind === "bracket") {
		const inner = splitTclCommands(word.raw);
		let resolved = "";
		for (const innerCmd of inner) {
			resolved = evaluateCommand(state, innerCmd, depth + 1);
		}
		return resolved;
	}
	let text = word.raw;
	if (text.includes("[")) {
		let out = "";
		let i = 0;
		while (i < text.length) {
			if (text[i] === "[") {
				const br = readBracketExpr(text, i);
				const inner = splitTclCommands(br.content);
				let resolved = "";
				for (const innerCmd of inner) {
					resolved = evaluateCommand(state, innerCmd, depth + 1);
				}
				out += resolved;
				i = br.nextIndex;
			} else {
				out += text[i]!;
				i++;
			}
		}
		text = out;
	}
	return substituteVar(state, { raw: text, kind: word.kind });
}

function resolveGetPaths(state: ParserState, args: TclWord[], preserveLeadingSlash = false): string[] {
	const out: string[] = [];
	const clean = (s: string): string => (preserveLeadingSlash ? s.trim() : normalizePath(s));
	for (let i = 0; i < args.length; i++) {
		const w = args[i]!;
		const val = substituteVar(state, w).trim();
		if (!val) continue;
		if (val === "-of" || val === "-of_objects" || val === "-filter" || val === "-regexp" || val === "-quiet") {
			if (val === "-of" || val === "-of_objects" || val === "-filter") i++;
			continue;
		}
		if (w.kind === "brace" || /\s/.test(val)) {
			for (const part of splitTclListWords(val)) {
				const p = clean(substituteVar(state, part));
				if (p) out.push(p);
			}
		} else {
			const p = clean(val);
			if (p) out.push(p);
		}
	}
	return out;
}

function resolveTargetRefs(state: ParserState, word: TclWord, expectedCellOrPort = false): TargetRef[] {
	if (word.kind === "bracket") {
		const innerCmds = splitTclCommands(word.raw);
		const cmd = innerCmds[0];
		if (!cmd || cmd.length === 0) return [];
		const fn = cmd[0]!.raw;
		const rest = cmd.slice(1);
		if (fn === "get_bd_cells") {
			return resolveGetPaths(state, rest, true).map((raw) => ({
				kind: "cell",
				name: raw === "/" ? "" : resolvePathInInstance(state.currentInstance, raw),
			}));
		}
		if (fn === "get_bd_pins") {
			const refs: TargetRef[] = [];
			for (const raw of resolveGetPaths(state, rest, true)) {
				const full = resolvePathInInstance(state.currentInstance, raw);
				const sp = splitCellAndPin(full);
				if (sp) refs.push({ kind: "pin", cell: sp.cell, name: sp.pin });
			}
			return refs;
		}
		if (fn === "get_bd_intf_pins") {
			const refs: TargetRef[] = [];
			for (const raw of resolveGetPaths(state, rest, true)) {
				const full = resolvePathInInstance(state.currentInstance, raw);
				const sp = splitCellAndPin(full);
				if (sp) refs.push({ kind: "intf_pin", cell: sp.cell, name: sp.pin });
			}
			return refs;
		}
		if (fn === "get_bd_ports") {
			return resolveGetPaths(state, rest).map((name) => ({ kind: "port", name }));
		}
		if (fn === "get_bd_intf_ports") {
			return resolveGetPaths(state, rest).map((name) => ({ kind: "intf_port", name }));
		}
		return [];
	}

	const val = substituteVar(state, word).trim();
	if (!val) return [];
	if (val.startsWith("[") && val.endsWith("]")) {
		return resolveTargetRefs(state, { raw: val.slice(1, -1), kind: "bracket" }, expectedCellOrPort);
	}
	if (val === "/") return [{ kind: "cell", name: "" }];
	const norm = resolvePathInInstance(state.currentInstance, val);
	if (state.cells[norm]) return [{ kind: "cell", name: norm }];
	const bareNorm = normalizePath(val);
	if (state.ports[bareNorm]) return [{ kind: "port", name: bareNorm }];
	if (state.intfPorts[bareNorm]) return [{ kind: "intf_port", name: bareNorm }];
	const sp = splitCellAndPin(norm);
	if (sp && state.cells[sp.cell]) {
		if (state.cells[sp.cell]!.pins[sp.pin]) return [{ kind: "pin", cell: sp.cell, name: sp.pin }];
		if (state.cells[sp.cell]!.intfPins[sp.pin]) return [{ kind: "intf_pin", cell: sp.cell, name: sp.pin }];
	}
	if (expectedCellOrPort) return [{ kind: "cell", name: norm }];
	if (sp) return [{ kind: "pin", cell: sp.cell, name: sp.pin }];
	return [];
}

function resolveEndpoints(state: ParserState, word: TclWord): BdEndpoint[] {
	const refs = resolveTargetRefs(state, word);
	const endpoints: BdEndpoint[] = [];
	for (const ref of refs) {
		if (ref.kind === "pin" && ref.cell) {
			const cell = ensureCell(state, ref.cell);
			ensurePin(cell, ref.name);
			endpoints.push({ kind: "pin", cell: cell.name, pin: ref.name, raw: `${cell.name}/${ref.name}` });
		} else if (ref.kind === "intf_pin" && ref.cell) {
			const cell = ensureCell(state, ref.cell);
			ensureIntfPin(cell, ref.name);
			endpoints.push({ kind: "intf_pin", cell: cell.name, pin: ref.name, raw: `${cell.name}/${ref.name}` });
		} else if (ref.kind === "port") {
			if (!state.ports[ref.name]) {
				state.ports[ref.name] = { name: ref.name, config: {} };
			}
			endpoints.push({ kind: "port", pin: ref.name, raw: ref.name });
		} else if (ref.kind === "intf_port") {
			if (!state.intfPorts[ref.name]) {
				state.intfPorts[ref.name] = { name: ref.name, config: {} };
			}
			endpoints.push({ kind: "intf_port", pin: ref.name, raw: ref.name });
		}
	}
	return endpoints;
}

function endpointKey(ep: BdEndpoint): string {
	return `${ep.kind}:${ep.cell ?? ""}/${ep.pin}`;
}

function mergeIntoNet(
	nets: Record<string, { name: string; endpoints: BdEndpoint[] }>,
	epToNet: Map<string, string>,
	explicitName: string | undefined,
	endpoints: BdEndpoint[],
	makeAutoName: () => string,
): void {
	if (endpoints.length === 0) return;

	const existingNames = new Set<string>();
	if (explicitName) existingNames.add(explicitName);
	for (const ep of endpoints) {
		const existing = epToNet.get(endpointKey(ep));
		if (existing) existingNames.add(existing);
	}

	let targetName = explicitName;
	if (!targetName) {
		for (const name of existingNames) {
			targetName = name;
			break;
		}
	}
	if (!targetName) targetName = makeAutoName();

	let targetNet = nets[targetName];
	if (!targetNet) {
		targetNet = { name: targetName, endpoints: [] };
		nets[targetName] = targetNet;
	}

	const seenKeys = new Set(targetNet.endpoints.map(endpointKey));
	for (const oldName of existingNames) {
		if (oldName === targetName) continue;
		const oldNet = nets[oldName];
		if (oldNet) {
			for (const ep of oldNet.endpoints) {
				const k = endpointKey(ep);
				if (!seenKeys.has(k)) {
					targetNet.endpoints.push(ep);
					seenKeys.add(k);
				}
				epToNet.set(k, targetName);
			}
			delete nets[oldName];
		}
	}

	for (const ep of endpoints) {
		const k = endpointKey(ep);
		if (!seenKeys.has(k)) {
			targetNet.endpoints.push(ep);
			seenKeys.add(k);
		}
		epToNet.set(k, targetName);
	}
}

function parseDictPairs(state: ParserState, word: TclWord): Array<[string, string]> {
	let items: TclWord[] = [];
	if (word.kind === "bracket") {
		const inner = splitTclCommands(word.raw);
		const cmd = inner[0];
		if (cmd && cmd[0]?.raw === "list") {
			items = cmd.slice(1);
		} else if (cmd) {
			items = cmd;
		}
	} else {
		items = splitTclListWords(word.raw);
	}

	const pairs: Array<[string, string]> = [];
	for (let i = 0; i + 1 < items.length; i += 2) {
		const key = substituteVar(state, items[i]!).trim();
		const value = substituteVar(state, items[i + 1]!).trim();
		if (key) pairs.push([key, value]);
	}
	return pairs;
}

function applyPropertyPairs(state: ParserState, targets: TargetRef[], pairs: Array<[string, string]>): void {
	for (const target of targets) {
		let bag: Record<string, string> | undefined;
		if (target.kind === "cell") {
			bag = ensureCell(state, target.name).config;
		} else if (target.kind === "pin" && target.cell) {
			bag = ensurePin(ensureCell(state, target.cell), target.name);
		} else if (target.kind === "intf_pin" && target.cell) {
			bag = ensureIntfPin(ensureCell(state, target.cell), target.name);
		} else if (target.kind === "port") {
			if (!state.ports[target.name]) state.ports[target.name] = { name: target.name, config: {} };
			bag = state.ports[target.name]!.config;
		} else if (target.kind === "intf_port") {
			if (!state.intfPorts[target.name]) state.intfPorts[target.name] = { name: target.name, config: {} };
			bag = state.intfPorts[target.name]!.config;
		}
		if (!bag) continue;
		for (const [k, v] of pairs) {
			bag[k] = v;
		}
	}
}

function splitConditionClauses(expr: string, sep: "||" | "&&"): string[] | null {
	const parts: string[] = [];
	let braceDepth = 0;
	let inDouble = false;
	let start = 0;
	for (let i = 0; i < expr.length; i++) {
		const c = expr[i]!;
		if (c === "\\" && i + 1 < expr.length) {
			i++;
			continue;
		}
		if (!inDouble) {
			if (c === "{") braceDepth++;
			else if (c === "}" && braceDepth > 0) braceDepth--;
			else if (braceDepth === 0) {
				if (c === "\"") inDouble = true;
				else if (expr.slice(i, i + 2) === sep) {
					parts.push(expr.slice(start, i).trim());
					i++;
					start = i + 1;
				}
			}
		} else if (c === "\"") {
			inDouble = false;
		}
	}
	if (parts.length === 0) return null;
	parts.push(expr.slice(start).trim());
	return parts;
}

function evalConditionAtom(state: ParserState, atom: string): string | null {
	const trimmed = atom.trim();
	if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
		return trimmed.slice(1, -1);
	}
	if (trimmed.startsWith("\"") && trimmed.endsWith("\"")) {
		const inner = trimmed.slice(1, -1);
		let missing = false;
		const sub = inner.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (_full, b, bare) => {
			const key = (b ?? bare) as string;
			const v = getVar(state, key);
			if (v === undefined) {
				missing = true;
				return "";
			}
			return v;
		});
		return missing ? null : sub;
	}
	const varMatch = /^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/.exec(trimmed);
	if (varMatch) {
		return getVar(state, varMatch[1]!) ?? null;
	}
	if (/^-?\d+(?:\.\d+)?$/.test(trimmed) || /^[A-Za-z_][A-Za-z0-9_]*$/.test(trimmed)) {
		return trimmed;
	}
	return null;
}

function evalTclCondition(state: ParserState, rawExpr: string): boolean | null {
	const expr = rawExpr.trim();
	if (!expr || expr.includes("[")) return null;

	const orParts = splitConditionClauses(expr, "||");
	if (orParts) {
		let hasUnknown = false;
		for (const p of orParts) {
			const res = evalTclCondition(state, p);
			if (res === true) return true;
			if (res === null) hasUnknown = true;
		}
		return hasUnknown ? null : false;
	}

	const andParts = splitConditionClauses(expr, "&&");
	if (andParts) {
		let hasUnknown = false;
		for (const p of andParts) {
			const res = evalTclCondition(state, p);
			if (res === false) return false;
			if (res === null) hasUnknown = true;
		}
		return hasUnknown ? null : true;
	}

	const tokens = splitTclCommands(expr)[0];
	if (!tokens || tokens.length !== 3) return null;
	const op = tokens[1]!.raw;
	if (op !== "eq" && op !== "ne" && op !== "==" && op !== "!=") return null;

	const resolveToken = (w: TclWord): string | null => {
		if (w.kind === "brace") return w.raw;
		if (w.kind === "double") return evalConditionAtom(state, `"${w.raw}"`);
		return evalConditionAtom(state, w.raw);
	};

	const lhs = resolveToken(tokens[0]!);
	const rhs = resolveToken(tokens[2]!);
	if (lhs === null || rhs === null) return null;

	if (op === "eq") return lhs === rhs;
	if (op === "ne") return lhs !== rhs;
	const numL = Number(lhs);
	const numR = Number(rhs);
	const equal = lhs !== "" && rhs !== "" && Number.isFinite(numL) && Number.isFinite(numR) ? numL === numR : lhs === rhs;
	return op === "==" ? equal : !equal;
}

function parseProcParams(rawParams: string): Array<{ name: string; defaultVal?: string }> {
	const words = splitTclListWords(rawParams);
	return words.map((w) => {
		if (w.kind === "brace") {
			const parts = splitTclListWords(w.raw);
			const name = parts[0]?.raw ?? w.raw;
			const defaultVal = parts[1]?.raw;
			return defaultVal !== undefined ? { name, defaultVal } : { name };
		}
		return { name: w.raw };
	});
}

function invokeProc(state: ParserState, name: string, argValues: string[], depth: number): string {
	const proc = state.procs.get(name);
	if (!proc || depth > MAX_DEPTH) return "";
	if (name === "create_root_design") state.calledRootDesign = true;

	const vars = new Map<string, string>();
	for (let i = 0; i < proc.params.length; i++) {
		const param = proc.params[i]!;
		if (i < argValues.length) {
			vars.set(param.name, argValues[i]!);
		} else if (param.defaultVal !== undefined) {
			vars.set(param.name, param.defaultVal);
		}
	}
	state.localFrames.push({ vars, linkedGlobals: new Set() });
	try {
		executeBlock(state, proc.body, depth + 1);
	} finally {
		state.localFrames.pop();
	}
	return "";
}

function splitSegPath(state: ParserState, segPath: string): { cell: string; intf: string } {
	const parts = segPath.split("/").filter(Boolean);
	for (let i = parts.length - 1; i >= 1; i--) {
		const candidate = parts.slice(0, i).join("/");
		if (state.cells[candidate]) {
			return { cell: candidate, intf: parts[i] ?? "" };
		}
	}
	if (parts.length >= 3) {
		return { cell: parts.slice(0, -2).join("/"), intf: parts[parts.length - 2] ?? "" };
	}
	return { cell: parts[0] ?? "", intf: parts[1] ?? "" };
}

function evaluateCommand(state: ParserState, words: TclWord[], depth: number): string {
	if (words.length === 0 || depth > MAX_DEPTH) return "";
	const cmd = words[0]!.raw;

	if (cmd === "proc" && words.length >= 4) {
		const procName = words[1]!.raw;
		state.procs.set(procName, {
			params: parseProcParams(words[2]!.raw),
			body: words[3]!.raw,
		});
		return "";
	}

	if (cmd === "variable" && words.length >= 2) {
		const top = state.localFrames[state.localFrames.length - 1];
		const varName = words[1]!.raw;
		if (top) top.linkedGlobals.add(varName);
		if (words.length >= 3) {
			state.globalVars.set(varName, resolveWordValue(state, words[2]!, depth));
		}
		return "";
	}

	if (cmd === "if" && words.length >= 3) {
		let idx = 1;
		while (idx < words.length) {
			const condWord = words[idx]!;
			const condResult = evalTclCondition(state, condWord.raw);
			idx++;
			if (idx < words.length && words[idx]!.raw === "then") idx++;
			if (idx >= words.length) break;
			const bodyWord = words[idx]!;
			idx++;

			if (condResult === true) {
				if (bodyWord.kind === "brace") executeBlock(state, bodyWord.raw, depth + 1);
				return "";
			}
			if (condResult === null) {
				if (bodyWord.kind === "brace") executeBlock(state, bodyWord.raw, depth + 1);
				return "";
			}

			if (idx < words.length && words[idx]!.raw === "elseif") {
				idx++;
				continue;
			}
			if (idx < words.length && words[idx]!.raw === "else") {
				idx++;
				if (idx < words.length && words[idx]!.kind === "brace") {
					executeBlock(state, words[idx]!.raw, depth + 1);
				}
				return "";
			}
			break;
		}
		return "";
	}

	if (cmd === "set" && words.length >= 2) {
		const varName = words[1]!.raw;
		if (words.length === 2) {
			return getVar(state, varName) ?? "";
		}
		const resolved = resolveWordValue(state, words[2]!, depth);
		setVar(state, varName, resolved);
		return resolved;
	}

	if (cmd === "current_bd_instance") {
		let target: string | undefined;
		for (let i = 1; i < words.length; i++) {
			const w = resolveWordValue(state, words[i]!, depth).trim();
			if (w === "-quiet") continue;
			target = w;
		}
		if (target !== undefined && target !== ".") {
			if (target === "/") {
				state.currentInstance = "";
			} else if (target === "..") {
				const slash = state.currentInstance.lastIndexOf("/");
				state.currentInstance = slash >= 0 ? state.currentInstance.slice(0, slash) : "";
			} else {
				state.currentInstance = resolvePathInInstance(state.currentInstance, target);
			}
		}
		return state.currentInstance ? `/${state.currentInstance}` : "/";
	}

	if (cmd === "get_bd_cells") {
		const paths = resolveGetPaths(state, words.slice(1), true);
		const resolved = paths.map((p) => {
			if (p === "/") return "/";
			const full = resolvePathInInstance(state.currentInstance, p);
			return full ? `/${full}` : "/";
		});
		return resolved.join(" ");
	}

	if (cmd === "get_bd_pins" || cmd === "get_bd_intf_pins") {
		const paths = resolveGetPaths(state, words.slice(1), true);
		return paths
			.map((p) => {
				const full = resolvePathInInstance(state.currentInstance, p);
				return full ? `/${full}` : "";
			})
			.filter(Boolean)
			.join(" ");
	}

	if (cmd === "get_bd_ports" || cmd === "get_bd_intf_ports") {
		return resolveGetPaths(state, words.slice(1)).join(" ");
	}

	if (cmd === "get_property" && words.length >= 3) {
		const propName = resolveWordValue(state, words[1]!, depth).trim();
		const targetRaw = resolveWordValue(state, words[2]!, depth).trim();
		if (propName === "TYPE") {
			if (targetRaw === "/") return "hier";
			const norm = normalizePath(targetRaw);
			return state.cells[norm]?.type ?? "";
		}
		if (propName === "NAME") {
			if (targetRaw === "/") return "/";
			const norm = normalizePath(targetRaw);
			return norm.split("/").pop() ?? norm;
		}
		const norm = normalizePath(targetRaw);
		return state.cells[norm]?.config[propName] ?? state.ports[norm]?.config[propName] ?? "";
	}

	if (cmd === "create_bd_cell") {
		let type = "ip";
		let vlnv: string | undefined;
		let reference: string | undefined;
		let name: string | undefined;
		for (let i = 1; i < words.length; i++) {
			const w = resolveWordValue(state, words[i]!, depth);
			if (w === "-type" && i + 1 < words.length) {
				type = resolveWordValue(state, words[++i]!, depth);
			} else if (w === "-vlnv" && i + 1 < words.length) {
				vlnv = resolveWordValue(state, words[++i]!, depth);
			} else if ((w === "-reference" || w === "-module_name") && i + 1 < words.length) {
				reference = resolveWordValue(state, words[++i]!, depth);
			} else if (!w.startsWith("-")) {
				name = resolvePathInInstance(state.currentInstance, w);
			}
		}
		if (name) {
			const cell = ensureCell(state, name);
			cell.type = type;
			if (vlnv) cell.vlnv = vlnv;
			cell.ipName = extractIpName(vlnv) ?? reference ?? cell.ipName;
			return `/${cell.name}`;
		}
		return "";
	}

	if (cmd === "create_bd_pin") {
		let dir: string | undefined;
		let type: string | undefined;
		let freqHz: string | undefined;
		let name: string | undefined;
		for (let i = 1; i < words.length; i++) {
			const w = resolveWordValue(state, words[i]!, depth);
			if (w === "-dir" && i + 1 < words.length) {
				dir = resolveWordValue(state, words[++i]!, depth);
			} else if (w === "-type" && i + 1 < words.length) {
				type = resolveWordValue(state, words[++i]!, depth);
			} else if (w === "-freq_hz" && i + 1 < words.length) {
				freqHz = resolveWordValue(state, words[++i]!, depth);
			} else if ((w === "-from" || w === "-to") && i + 1 < words.length) {
				i++;
			} else if (!w.startsWith("-")) {
				name = w.trim();
			}
		}
		if (name) {
			const full = resolvePathInInstance(state.currentInstance, name);
			const sp = splitCellAndPin(full);
			if (sp) {
				const cell = ensureCell(state, sp.cell);
				const props = ensurePin(cell, sp.pin);
				if (dir) props["DIR"] = dir;
				if (type) props["TYPE"] = type;
				if (freqHz) props["CONFIG.FREQ_HZ"] = freqHz;
				return `/${sp.cell}/${sp.pin}`;
			}
		}
		return "";
	}

	if (cmd === "create_bd_intf_pin") {
		let mode: string | undefined;
		let vlnv: string | undefined;
		let name: string | undefined;
		for (let i = 1; i < words.length; i++) {
			const w = resolveWordValue(state, words[i]!, depth);
			if (w === "-mode" && i + 1 < words.length) {
				mode = resolveWordValue(state, words[++i]!, depth);
			} else if (w === "-vlnv" && i + 1 < words.length) {
				vlnv = resolveWordValue(state, words[++i]!, depth);
			} else if (!w.startsWith("-")) {
				name = w.trim();
			}
		}
		if (name) {
			const full = resolvePathInInstance(state.currentInstance, name);
			const sp = splitCellAndPin(full);
			if (sp) {
				const cell = ensureCell(state, sp.cell);
				const props = ensureIntfPin(cell, sp.pin);
				if (mode) props["CONFIG.MODE"] = mode;
				if (vlnv) props["VLNV"] = vlnv;
				return `/${sp.cell}/${sp.pin}`;
			}
		}
		return "";
	}

	if (cmd === "create_bd_port") {
		let dir: string | undefined;
		let type: string | undefined;
		let freqHz: string | undefined;
		let name: string | undefined;
		for (let i = 1; i < words.length; i++) {
			const w = substituteVar(state, words[i]!);
			if (w === "-dir" && i + 1 < words.length) {
				dir = substituteVar(state, words[++i]!);
			} else if (w === "-type" && i + 1 < words.length) {
				type = substituteVar(state, words[++i]!);
			} else if (w === "-freq_hz" && i + 1 < words.length) {
				freqHz = substituteVar(state, words[++i]!);
			} else if ((w === "-from" || w === "-to") && i + 1 < words.length) {
				i++;
			} else if (!w.startsWith("-")) {
				name = normalizePath(w);
			}
		}
		if (name) {
			const port: BdPort = state.ports[name] ?? { name, config: {} };
			if (dir) port.dir = dir;
			if (type) port.type = type;
			if (freqHz) port.config["CONFIG.FREQ_HZ"] = freqHz;
			state.ports[name] = port;
			return name;
		}
		return "";
	}

	if (cmd === "create_bd_intf_port") {
		let mode: string | undefined;
		let vlnv: string | undefined;
		let name: string | undefined;
		for (let i = 1; i < words.length; i++) {
			const w = substituteVar(state, words[i]!);
			if (w === "-mode" && i + 1 < words.length) {
				mode = substituteVar(state, words[++i]!);
			} else if (w === "-vlnv" && i + 1 < words.length) {
				vlnv = substituteVar(state, words[++i]!);
			} else if (!w.startsWith("-")) {
				name = normalizePath(w);
			}
		}
		if (name) {
			const port: BdIntfPort = state.intfPorts[name] ?? { name, config: {} };
			if (mode) port.mode = mode;
			if (vlnv) port.vlnv = vlnv;
			state.intfPorts[name] = port;
			return name;
		}
		return "";
	}

	if (cmd === "set_property") {
		let dictWord: TclWord | undefined;
		let propName: string | undefined;
		let propVal: string | undefined;
		const targets: TargetRef[] = [];
		const positional: TclWord[] = [];

		for (let i = 1; i < words.length; i++) {
			const w = words[i]!;
			const raw = substituteVar(state, w);
			if (raw === "-dict" && i + 1 < words.length) {
				dictWord = words[++i]!;
			} else if (raw === "-name" && i + 1 < words.length) {
				propName = substituteVar(state, words[++i]!);
			} else if (raw === "-value" && i + 1 < words.length) {
				propVal = substituteVar(state, words[++i]!);
			} else if (raw === "-objects" && i + 1 < words.length) {
				targets.push(...resolveTargetRefs(state, words[++i]!, true));
			} else if (raw === "-quiet") {
				continue;
			} else {
				positional.push(w);
			}
		}

		if (dictWord) {
			const targetWord = positional[positional.length - 1];
			if (targetWord) targets.push(...resolveTargetRefs(state, targetWord, true));
			applyPropertyPairs(state, targets, parseDictPairs(state, dictWord));
		} else if (propName !== undefined && propVal !== undefined) {
			if (targets.length === 0 && positional.length > 0) {
				targets.push(...resolveTargetRefs(state, positional[positional.length - 1]!, true));
			}
			applyPropertyPairs(state, targets, [[propName, propVal]]);
		} else if (positional.length >= 3) {
			const name = substituteVar(state, positional[0]!).trim();
			const val = substituteVar(state, positional[1]!).trim();
			targets.push(...resolveTargetRefs(state, positional[2]!, true));
			applyPropertyPairs(state, targets, [[name, val]]);
		}
		return "";
	}

	/**
	 * A net given as `-net name` or, as write_bd_tcl writes a monitor or a second driver, `-intf_net
	 * [get_bd_intf_nets name]`: the name, not the command's text (it showed on cards as "net get_bd_intf_nets x").
	 */
	function netWordName(st: ParserState, word: TclWord): string {
		const raw = substituteVar(st, word);
		const m = /^\s*get_bd_(?:intf_)?nets\s+(?:-\S+\s+)*\{?([^\s{}]+)\}?\s*$/.exec(raw);
		return m ? m[1]! : raw;
	}

	if (cmd === "connect_bd_net") {
		let netName: string | undefined;
		const endpoints: BdEndpoint[] = [];
		for (let i = 1; i < words.length; i++) {
			const w = words[i]!;
			const raw = substituteVar(state, w);
			if (raw === "-net" && i + 1 < words.length) {
				netName = resolvePathInInstance(state.currentInstance, netWordName(state, words[++i]!));
			} else if (raw === "-boundary_type" && i + 1 < words.length) {
				i++;
			} else if (raw.startsWith("-")) {
				continue;
			} else {
				endpoints.push(...resolveEndpoints(state, w));
			}
		}
		mergeIntoNet(
			state.nets,
			state.pinToNet,
			netName,
			endpoints,
			() => {
				const auto = `net_${state.autoNetCounter++}`;
				return state.currentInstance ? `${state.currentInstance}/${auto}` : auto;
			},
		);
		return netName ?? "";
	}

	if (cmd === "connect_bd_intf_net") {
		let netName: string | undefined;
		const endpoints: BdEndpoint[] = [];
		for (let i = 1; i < words.length; i++) {
			const w = words[i]!;
			const raw = substituteVar(state, w);
			if (raw === "-intf_net" && i + 1 < words.length) {
				netName = resolvePathInInstance(state.currentInstance, netWordName(state, words[++i]!));
			} else if (raw === "-boundary_type" && i + 1 < words.length) {
				i++;
			} else if (raw.startsWith("-")) {
				continue;
			} else {
				endpoints.push(...resolveEndpoints(state, w));
			}
		}
		mergeIntoNet(
			state.intfNets,
			state.intfToNet,
			netName,
			endpoints,
			() => {
				const auto = `intf_net_${state.autoIntfNetCounter++}`;
				return state.currentInstance ? `${state.currentInstance}/${auto}` : auto;
			},
		);
		return netName ?? "";
	}

	if (cmd === "assign_bd_address") {
		let offsetRaw: string | undefined;
		let rangeRaw: string | undefined;
		let spaceRaw = "default";
		const segWords: TclWord[] = [];

		for (let i = 1; i < words.length; i++) {
			const w = words[i]!;
			const raw = substituteVar(state, w);
			if (raw === "-offset" && i + 1 < words.length) {
				offsetRaw = substituteVar(state, words[++i]!);
			} else if (raw === "-range" && i + 1 < words.length) {
				rangeRaw = substituteVar(state, words[++i]!);
			} else if (raw === "-target_address_space" && i + 1 < words.length) {
				const spaceWord = words[++i]!;
				if (spaceWord.kind === "bracket") {
					const inner = splitTclCommands(spaceWord.raw)[0];
					const paths = inner ? resolveGetPaths(state, inner.slice(1), true) : [];
					if (paths[0]) spaceRaw = resolvePathInInstance(state.currentInstance, paths[0]);
				} else {
					spaceRaw = resolvePathInInstance(state.currentInstance, substituteVar(state, spaceWord)) || "default";
				}
			} else if (raw === "-force" || raw === "-quiet") {
				continue;
			} else if (raw.startsWith("-")) {
				if (i + 1 < words.length && !words[i + 1]!.raw.startsWith("-")) i++;
			} else {
				segWords.push(w);
			}
		}

		if (segWords.length === 0 && offsetRaw === undefined && rangeRaw === undefined) {
			state.hasBareAssignAddress = true;
			return "";
		}

		const offset = offsetRaw ? parseAddressValue(offsetRaw) : null;
		const range = rangeRaw ? parseAddressValue(rangeRaw) : null;
		if (offset !== null && range !== null) {
			for (const sw of segWords) {
				let paths: string[] = [];
				if (sw.kind === "bracket") {
					const inner = splitTclCommands(sw.raw)[0];
					if (inner) paths = resolveGetPaths(state, inner.slice(1), true);
				} else {
					paths = [substituteVar(state, sw)];
				}
				for (const rawSegPath of paths) {
					const segPath = resolvePathInInstance(state.currentInstance, rawSegPath);
					if (!segPath) continue;
					const { cell, intf } = splitSegPath(state, segPath);
					state.addresses.push({
						space: spaceRaw,
						segment: segPath,
						cell,
						intf,
						offset,
						range,
						offsetHex: formatHexBigInt(offset),
						rangeHex: formatHexBigInt(range),
					});
				}
			}
		}
		return "";
	}

	if (state.procs.has(cmd)) {
		const args = words.slice(1).map((w) => resolveWordValue(state, w, depth));
		return invokeProc(state, cmd, args, depth);
	}

	return "";
}

function executeBlock(state: ParserState, block: string, depth: number): void {
	if (depth > MAX_DEPTH) return;
	const commands = splitTclCommands(block);
	for (const words of commands) {
		evaluateCommand(state, words, depth);
	}
}

function leafCellName(cell: BdCell): string {
	return cell.name.split("/").pop() ?? cell.name;
}

function isHierCell(cell: BdCell | undefined): boolean {
	return cell?.type === "hier";
}

function isRealEndpoint(ep: BdEndpoint, state: ParserState): boolean {
	if (ep.kind === "port" || ep.kind === "intf_port") return true;
	if (ep.cell && isHierCell(state.cells[ep.cell])) return false;
	return true;
}

function getRealNetEndpoints(net: { endpoints: BdEndpoint[] } | undefined, state: ParserState): BdEndpoint[] {
	if (!net) return [];
	return net.endpoints.filter((ep) => isRealEndpoint(ep, state));
}

function isPsCell(cell: BdCell | undefined): boolean {
	if (!cell) return false;
	const leaf = leafCellName(cell).toLowerCase();
	const tag = (cell.ipName ?? leaf).toLowerCase();
	return (
		tag === "ps" ||
		/^ps_?\d*$/.test(leaf) ||
		/^(?:processing_system|zynq|versal_cips)/.test(tag)
	);
}

function isAxiInfraCell(cell: BdCell | undefined): boolean {
	if (!cell) return false;
	const tag = (cell.ipName ?? leafCellName(cell)).toLowerCase();
	return /^(?:smartconnect|axi_interconnect|axi_crossbar|axi_protocol_converter|axi_clock_converter|axi_dwidth_converter|axi_register_slice|axi_data_fifo|axi_mmu)/.test(tag);
}

function isMultiClockBridge(cell: BdCell | undefined): boolean {
	if (!cell) return false;
	const tag = (cell.ipName ?? leafCellName(cell)).toLowerCase();
	return /^(?:smartconnect|axi_interconnect|axi_crossbar)/.test(tag);
}

function isKnownStandardAxiCell(cell: BdCell | undefined): boolean {
	if (!cell || isHierCell(cell)) return false;
	if (isPsCell(cell) || isAxiInfraCell(cell)) return true;
	const tag = (cell.ipName ?? leafCellName(cell)).toLowerCase();
	return /^axi_(?:gpio|bram_ctrl|uartlite|timer|intc|quad_spi|iic|cdma|dma)/.test(tag);
}

function isAxiStreamIntf(name: string): boolean {
	return /(?:^|_)axis(?:_|$|\d)/i.test(name) || /^[SM]\d*_AXIS/i.test(name);
}

function isMemoryMappedAxiIntf(name: string): boolean {
	if (isAxiStreamIntf(name)) return false;
	if (/^(?:GPIO|BRAM_PORT|DDR|FIXED_IO|UART|SPI|I2C|IIC)/i.test(name)) return false;
	return /(?:^|_)axi(?:_|$|\d)/i.test(name) || /^[SM]\d*_AXI/i.test(name);
}

function isAnyAxiIntf(name: string): boolean {
	return isMemoryMappedAxiIntf(name) || isAxiStreamIntf(name);
}

function isSlaveAxiIntf(name: string, props: Record<string, string> | undefined): boolean {
	if (!isMemoryMappedAxiIntf(name)) return false;
	if (props?.["CONFIG.MODE"]?.toLowerCase() === "slave") return true;
	return /^S\d*_/i.test(name);
}

function isAxiClockPinName(pin: string): boolean {
	return /^(?:.*_)?aclk(?:_?\d+)?$/i.test(pin);
}

function isActiveLowResetPin(pin: string): boolean {
	return /aresetn(?:_?\d+)?$/i.test(pin) || /_resetn(?:_?\d+)?$/i.test(pin) || /_reset_n(?:_?\d+)?$/i.test(pin);
}

function isActiveHighResetEndpoint(ep: BdEndpoint, state: ParserState): boolean {
	const cfg = getEndpointConfig(ep, state);
	const polarity = cfg["CONFIG.POLARITY"]?.trim().toUpperCase();
	if (polarity === "ACTIVE_HIGH") return true;
	if (polarity === "ACTIVE_LOW") return false;
	if (isActiveLowResetPin(ep.pin)) return false;
	return /^(?:peripheral_reset|bus_struct_reset|mb_reset)$/i.test(ep.pin) || /_reset$/i.test(ep.pin);
}

function getEndpointConfig(ep: BdEndpoint, state: ParserState): Record<string, string> {
	if (ep.kind === "pin" && ep.cell) return state.cells[ep.cell]?.pins[ep.pin] ?? {};
	if (ep.kind === "intf_pin" && ep.cell) return state.cells[ep.cell]?.intfPins[ep.pin] ?? {};
	if (ep.kind === "port") return state.ports[ep.pin]?.config ?? {};
	if (ep.kind === "intf_port") return state.intfPorts[ep.pin]?.config ?? {};
	return {};
}

function stripIntfPrefix(name: string): string {
	return name.toLowerCase().replace(/_/g, "");
}

function stripClockSuffix(pin: string): string {
	return pin.toLowerCase().replace(/_?aclk(?:_?\d+)?$/i, "").replace(/_/g, "");
}

function inferDefaultClockPin(cell: BdCell, intfName: string): string {
	const tag = (cell.ipName ?? leafCellName(cell)).toLowerCase();
	if (isAxiInfraCell(cell) && !/clock_converter/i.test(tag)) {
		return "aclk";
	}
	if (/^axi_dma/.test(tag)) {
		if (/^S_AXIS_S2MM$/i.test(intfName)) return "m_axi_s2mm_aclk";
		if (/^M_AXIS_MM2S$/i.test(intfName)) return "m_axi_mm2s_aclk";
	}
	if (isPsCell(cell)) {
		return `${intfName}_ACLK`;
	}
	return `${intfName.toLowerCase()}_aclk`;
}

function resolveClockPinsForIntf(cell: BdCell, intfName: string): string[] {
	const explicit: string[] = [];
	const intfLower = intfName.toLowerCase();
	for (const [pinName, props] of Object.entries(cell.pins)) {
		const assoc = props["CONFIG.ASSOCIATED_BUSIF"];
		if (!assoc) continue;
		const list = assoc.split(":").map((s) => s.trim().toLowerCase());
		if (list.includes(intfLower)) explicit.push(pinName);
	}
	if (explicit.length > 0) return explicit;

	const clockPins = Object.keys(cell.pins).filter(isAxiClockPinName);
	const normIntf = stripIntfPrefix(intfName);

	const exact = clockPins.filter((p) => {
		const prefix = stripClockSuffix(p);
		if (!prefix) return false;
		if (prefix === normIntf || normIntf.startsWith(`${prefix}axi`)) return true;
		if (isMemoryMappedAxiIntf(intfName) && prefix === "saxi" && normIntf === "saxilite") return true;
		return false;
	});
	if (exact.length > 0) return exact;

	const tag = (cell.ipName ?? leafCellName(cell)).toLowerCase();
	if (/^axi_dma/.test(tag)) {
		if (/^S_AXIS_S2MM$/i.test(intfName) && cell.pins["m_axi_s2mm_aclk"]) return ["m_axi_s2mm_aclk"];
		if (/^M_AXIS_MM2S$/i.test(intfName) && cell.pins["m_axi_mm2s_aclk"]) return ["m_axi_mm2s_aclk"];
	}

	const genericAclk = clockPins.filter((p) => /^aclk\d*$/i.test(p));
	if (genericAclk.length === 1) return genericAclk;

	return [];
}

function getEndpointClockNets(ep: BdEndpoint, state: ParserState): { nets: string[]; pins: string[] } {
	if (ep.kind === "intf_pin" && ep.cell) {
		const cell = state.cells[ep.cell];
		if (!cell || isHierCell(cell)) return { nets: [], pins: [] };
		const clockPins = resolveClockPinsForIntf(cell, ep.pin);
		const nets: string[] = [];
		const connectedPins: string[] = [];
		for (const cp of clockPins) {
			const netName = state.pinToNet.get(`pin:${cell.name}/${cp}`);
			if (netName && getRealNetEndpoints(state.nets[netName], state).length >= 2) {
				nets.push(netName);
				connectedPins.push(cp);
			}
		}
		return { nets, pins: connectedPins };
	}

	if (ep.kind === "intf_port") {
		const portPins: string[] = [];
		const nets: string[] = [];
		for (const [portName, port] of Object.entries(state.ports)) {
			const assoc = port.config["CONFIG.ASSOCIATED_BUSIF"];
			if (assoc && assoc.split(":").map((s) => s.trim().toLowerCase()).includes(ep.pin.toLowerCase())) {
				const netName = state.pinToNet.get(`port:${portName}`);
				if (netName && getRealNetEndpoints(state.nets[netName], state).length >= 2) {
					nets.push(netName);
					portPins.push(portName);
				}
			}
		}
		return { nets, pins: portPins };
	}

	return { nets: [], pins: [] };
}

function parseNumeric(raw: string | undefined): number | null {
	if (!raw) return null;
	const n = Number(raw.trim());
	return Number.isFinite(n) ? n : null;
}

function getEndpointFreqHz(ep: BdEndpoint, state: ParserState): number | null {
	const direct = parseNumeric(getEndpointConfig(ep, state)["CONFIG.FREQ_HZ"]);
	if (direct !== null) return direct;

	if (ep.kind === "intf_pin" && ep.cell) {
		const cell = state.cells[ep.cell];
		if (!cell) return null;
		for (const cp of resolveClockPinsForIntf(cell, ep.pin)) {
			const pinFreq = parseNumeric(cell.pins[cp]?.["CONFIG.FREQ_HZ"]);
			if (pinFreq !== null) return pinFreq;
			const netName = state.pinToNet.get(`pin:${cell.name}/${cp}`);
			if (netName) {
				const net = state.nets[netName];
				if (net) {
					for (const nep of net.endpoints) {
						const nf = parseNumeric(getEndpointConfig(nep, state)["CONFIG.FREQ_HZ"]);
						if (nf !== null) return nf;
					}
				}
			}
		}
	}
	return null;
}

function getEndpointDataWidth(ep: BdEndpoint, state: ParserState): string | null {
	const cfg = getEndpointConfig(ep, state);
	const direct = cfg["CONFIG.DATA_WIDTH"]?.trim();
	if (direct) return direct;
	if (ep.kind === "intf_pin" && ep.cell) {
		const cell = state.cells[ep.cell];
		if (cell && !isAxiInfraCell(cell) && !isPsCell(cell)) {
			const cellWidth = cell.config["CONFIG.DATA_WIDTH"]?.trim();
			if (cellWidth) return cellWidth;
		}
	}
	return null;
}

function expectedAxiIntfsForCell(cell: BdCell): string[] {
	if (isHierCell(cell)) return [];
	const expected = new Set<string>(
		Object.keys(cell.intfPins).filter(isAnyAxiIntf),
	);
	const seenLower = new Set([...expected].map((s) => s.toLowerCase()));
	const addIfAbsent = (name: string): void => {
		if (!seenLower.has(name.toLowerCase())) {
			seenLower.add(name.toLowerCase());
			expected.add(name);
		}
	};

	const tag = (cell.ipName ?? leafCellName(cell)).toLowerCase();
	if (isMultiClockBridge(cell)) {
		const numSi = parseNumeric(cell.config["CONFIG.NUM_SI"]) ?? 1;
		const numMi = parseNumeric(cell.config["CONFIG.NUM_MI"]) ?? 1;
		for (let i = 0; i < Math.min(numSi, 64); i++) {
			addIfAbsent(`S${String(i).padStart(2, "0")}_AXI`);
		}
		for (let i = 0; i < Math.min(numMi, 64); i++) {
			addIfAbsent(`M${String(i).padStart(2, "0")}_AXI`);
		}
	} else if (/^axi_(?:clock_converter|dwidth_converter|protocol_converter|register_slice|data_fifo|mmu)/.test(tag)) {
		addIfAbsent("S_AXI");
		addIfAbsent("M_AXI");
	} else if (/^axi_(?:gpio|bram_ctrl|uartlite|timer|intc|quad_spi|iic|cdma)/.test(tag)) {
		addIfAbsent("S_AXI");
	} else if (/^axi_dma/.test(tag)) {
		addIfAbsent("S_AXI_LITE");
	}

	return [...expected];
}

const PS_SLAVE_ADDR_ALIASES: Record<string, string> = {
	s_axi_hpc0_fpd: "saxigp0",
	s_axi_hpc1_fpd: "saxigp1",
	s_axi_hp0_fpd: "saxigp2",
	s_axi_hp1_fpd: "saxigp3",
	s_axi_hp2_fpd: "saxigp4",
	s_axi_hp3_fpd: "saxigp5",
	s_axi_lpd: "saxigp6",
	s_axi_acp_fpd: "saxiacp",
};

function hasAddressAssignment(cell: BdCell, intf: string, assignedIntfs: Set<string>): boolean {
	const lower = intf.toLowerCase();
	if (assignedIntfs.has(`${cell.name}/${lower}`)) return true;
	if (isPsCell(cell)) {
		const alias = PS_SLAVE_ADDR_ALIASES[lower];
		if (alias && assignedIntfs.has(`${cell.name}/${alias}`)) return true;
	}
	return false;
}

function addFinding(findings: BdFinding[], seen: Set<string>, finding: BdFinding): void {
	const key = `${finding.kind}\0${finding.severity}\0${finding.cell}\0${finding.pin ?? ""}\0${finding.message}`;
	if (seen.has(key)) return;
	seen.add(key);
	findings.push(finding);
}

function checkAddresses(state: ParserState, findings: BdFinding[], seen: Set<string>): void {
	const bySpace = new Map<string, BdAddressAssignment[]>();
	const assignedIntfs = new Set<string>();

	for (const seg of state.addresses) {
		const list = bySpace.get(seg.space) ?? [];
		list.push(seg);
		bySpace.set(seg.space, list);
		if (seg.cell && seg.intf) {
			assignedIntfs.add(`${seg.cell}/${seg.intf.toLowerCase()}`);
		}
	}

	for (const [space, segs] of bySpace.entries()) {
		const sorted = [...segs].sort((a, b) =>
			a.offset < b.offset ? -1 : a.offset > b.offset ? 1 : a.range < b.range ? -1 : a.range > b.range ? 1 : 0,
		);
		for (let i = 0; i < sorted.length; i++) {
			const a = sorted[i]!;
			const aEnd = a.offset + a.range;
			for (let j = i + 1; j < sorted.length; j++) {
				const b = sorted[j]!;
				if (b.offset >= aEnd) break;
				const bEnd = b.offset + b.range;
				if (a.range > 0n && b.range > 0n && a.offset < bEnd && b.offset < aEnd) {
					addFinding(findings, seen, {
						kind: "address",
						severity: "error",
						cell: b.cell || space,
						...(b.intf ? { pin: b.intf } : {}),
						message: `Overlapping address segments in ${space}: ${a.segment} (${a.offsetHex} + ${a.rangeHex}) overlaps ${b.segment} (${b.offsetHex} + ${b.rangeHex}).`,
					});
				}
			}
		}
	}

	if (state.hasBareAssignAddress) return;

	for (const net of Object.values(state.intfNets)) {
		const realEndpoints = getRealNetEndpoints(net, state);
		if (realEndpoints.length < 2) continue;
		for (const ep of realEndpoints) {
			if (ep.kind !== "intf_pin" || !ep.cell) continue;
			const cell = state.cells[ep.cell];
			if (!cell || isHierCell(cell) || isAxiInfraCell(cell)) continue;
			const intfProps = cell.intfPins[ep.pin];
			if (!isSlaveAxiIntf(ep.pin, intfProps)) continue;
			if (!hasAddressAssignment(cell, ep.pin, assignedIntfs)) {
				addFinding(findings, seen, {
					kind: "address",
					severity: "error",
					cell: ep.cell,
					pin: ep.pin,
					message: `Slave AXI interface ${ep.cell}/${ep.pin} has no address assignment (assign_bd_address).`,
				});
			}
		}
	}
}

function checkClocks(state: ParserState, findings: BdFinding[], seen: Set<string>): void {
	// 1. Explicitly referenced AXI clock pins that are unconnected or on a 1-endpoint net
	for (const cell of Object.values(state.cells)) {
		if (isHierCell(cell)) continue;
		for (const pinName of Object.keys(cell.pins)) {
			if (!isAxiClockPinName(pinName)) continue;
			const netName = state.pinToNet.get(`pin:${cell.name}/${pinName}`);
			if (!netName || getRealNetEndpoints(state.nets[netName], state).length < 2) {
				addFinding(findings, seen, {
					kind: "clock",
					severity: "error",
					cell: cell.name,
					pin: pinName,
					message: `AXI clock pin ${cell.name}/${pinName} is unconnected.`,
				});
			}
		}
	}

	// 2. Known AXI interfaces on cells must have a connected associated clock pin
	for (const net of Object.values(state.intfNets)) {
		const realEndpoints = getRealNetEndpoints(net, state);
		if (realEndpoints.length < 2) continue;
		for (const ep of realEndpoints) {
			if (ep.kind !== "intf_pin" || !ep.cell || !isAnyAxiIntf(ep.pin)) continue;
			const cell = state.cells[ep.cell];
			if (!cell || isHierCell(cell)) continue;
			const resolvedPins = resolveClockPinsForIntf(cell, ep.pin);
			if (resolvedPins.length === 0 && !isKnownStandardAxiCell(cell)) continue;
			const { nets } = getEndpointClockNets(ep, state);
			if (nets.length === 0) {
				const missingPin = resolvedPins[0] ?? inferDefaultClockPin(cell, ep.pin);
				addFinding(findings, seen, {
					kind: "clock",
					severity: "error",
					cell: cell.name,
					pin: missingPin,
					message: `AXI interface ${cell.name}/${ep.pin} has no connected associated clock pin (expected ${missingPin} or aclk).`,
				});
			}
		}
	}

	// 3. Connected AXI interfaces must share a clock net and matching FREQ_HZ
	for (const net of Object.values(state.intfNets)) {
		const realEndpoints = getRealNetEndpoints(net, state);
		if (realEndpoints.length < 2) continue;
		for (let i = 0; i < realEndpoints.length; i++) {
			for (let j = i + 1; j < realEndpoints.length; j++) {
				const epA = realEndpoints[i]!;
				const epB = realEndpoints[j]!;
				if (!isAnyAxiIntf(epA.pin) && !isAnyAxiIntf(epB.pin)) continue;

				const clkA = getEndpointClockNets(epA, state);
				const clkB = getEndpointClockNets(epB, state);
				if (clkA.nets.length > 0 && clkB.nets.length > 0) {
					const sharesNet = clkA.nets.some((n) => clkB.nets.includes(n));
					if (!sharesNet) {
						addFinding(findings, seen, {
							kind: "clock",
							severity: "error",
							cell: epB.cell ?? epB.pin,
							pin: clkB.pins[0] ?? epB.pin,
							message: `Connected AXI interfaces ${epA.raw} (${clkA.nets.join("/")}) and ${epB.raw} (${clkB.nets.join("/")}) use different clock nets without a clock converter.`,
						});
					}
				}

				const freqA = getEndpointFreqHz(epA, state);
				const freqB = getEndpointFreqHz(epB, state);
				if (freqA !== null && freqB !== null && freqA !== freqB) {
					addFinding(findings, seen, {
						kind: "clock",
						severity: "error",
						cell: epB.cell ?? epB.pin,
						pin: epB.pin,
						message: `Clock FREQ_HZ mismatch between ${epA.raw} (${freqA} Hz) and ${epB.raw} (${freqB} Hz).`,
					});
				}
			}
		}
	}

	// 4. FREQ_HZ mismatch among endpoints sharing the same net
	for (const net of Object.values(state.nets)) {
		const realEndpoints = getRealNetEndpoints(net, state);
		if (realEndpoints.length < 2) continue;
		const declared: Array<{ ep: BdEndpoint; freq: number }> = [];
		for (const ep of realEndpoints) {
			const freq = parseNumeric(getEndpointConfig(ep, state)["CONFIG.FREQ_HZ"]);
			if (freq !== null) declared.push({ ep, freq });
		}
		if (declared.length >= 2) {
			const first = declared[0]!;
			for (let i = 1; i < declared.length; i++) {
				const other = declared[i]!;
				if (other.freq !== first.freq) {
					addFinding(findings, seen, {
						kind: "clock",
						severity: "error",
						cell: other.ep.cell ?? other.ep.pin,
						pin: other.ep.pin,
						message: `FREQ_HZ mismatch on net ${net.name}: ${first.ep.raw} declares ${first.freq} Hz but ${other.ep.raw} declares ${other.freq} Hz.`,
					});
				}
			}
		}
	}
}

function checkResets(state: ParserState, findings: BdFinding[], seen: Set<string>): void {
	// 1. Explicitly referenced *aresetn pins left unconnected
	for (const cell of Object.values(state.cells)) {
		if (isHierCell(cell)) continue;
		for (const pinName of Object.keys(cell.pins)) {
			if (!isActiveLowResetPin(pinName)) continue;
			const netName = state.pinToNet.get(`pin:${cell.name}/${pinName}`);
			if (!netName || getRealNetEndpoints(state.nets[netName], state).length < 2) {
				addFinding(findings, seen, {
					kind: "reset",
					severity: "error",
					cell: cell.name,
					pin: pinName,
					message: `Reset pin ${cell.name}/${pinName} is unconnected.`,
				});
			}
		}
	}

	// 2. Known non-PS AXI cells with connected AXI interfaces must have at least one connected active-low reset pin
	const axiConnectedCells = new Set<string>();
	for (const net of Object.values(state.intfNets)) {
		const realEndpoints = getRealNetEndpoints(net, state);
		if (realEndpoints.length < 2) continue;
		for (const ep of realEndpoints) {
			if (ep.kind === "intf_pin" && ep.cell && isAnyAxiIntf(ep.pin)) {
				axiConnectedCells.add(ep.cell);
			}
		}
	}

	for (const cellName of axiConnectedCells) {
		const cell = state.cells[cellName];
		if (!cell || isHierCell(cell) || isPsCell(cell) || !isKnownStandardAxiCell(cell)) continue;
		const hasConnectedReset = Object.keys(cell.pins).some((pinName) => {
			if (!isActiveLowResetPin(pinName)) return false;
			const netName = state.pinToNet.get(`pin:${cell.name}/${pinName}`);
			return Boolean(netName && getRealNetEndpoints(state.nets[netName], state).length >= 2);
		});
		if (!hasConnectedReset) {
			addFinding(findings, seen, {
				kind: "reset",
				severity: "error",
				cell: cell.name,
				pin: isAxiInfraCell(cell) ? "aresetn" : "s_axi_aresetn",
				message: `Cell ${cell.name} has connected AXI interfaces but no connected active-low reset (*aresetn) pin.`,
			});
		}
	}

	// 3. Active-low reset pins connected to active-high reset nets
	for (const net of Object.values(state.nets)) {
		const realEndpoints = getRealNetEndpoints(net, state);
		const activeHighDriver = realEndpoints.find((ep) => isActiveHighResetEndpoint(ep, state));
		if (!activeHighDriver) continue;
		for (const ep of realEndpoints) {
			if (!isActiveLowResetPin(ep.pin)) continue;
			addFinding(findings, seen, {
				kind: "reset",
				severity: "error",
				cell: ep.cell ?? ep.pin,
				pin: ep.pin,
				message: `Active-low reset pin ${ep.raw} is driven by active-high reset ${activeHighDriver.raw} on net ${net.name}.`,
			});
		}
	}
}

function checkInterfaces(state: ParserState, findings: BdFinding[], seen: Set<string>): void {
	// 1. Unconnected AXI interface pins on cells
	for (const cell of Object.values(state.cells)) {
		if (isHierCell(cell)) continue;
		for (const intfName of expectedAxiIntfsForCell(cell)) {
			const netName = state.intfToNet.get(`intf_pin:${cell.name}/${intfName}`);
			if (!netName || getRealNetEndpoints(state.intfNets[netName], state).length < 2) {
				addFinding(findings, seen, {
					kind: "interface",
					severity: "error",
					cell: cell.name,
					pin: intfName,
					message: `AXI interface ${cell.name}/${intfName} is unconnected.`,
				});
			}
		}
	}

	// 2. DATA_WIDTH mismatches across connected interfaces
	for (const net of Object.values(state.intfNets)) {
		const realEndpoints = getRealNetEndpoints(net, state);
		if (realEndpoints.length < 2) continue;
		for (let i = 0; i < realEndpoints.length; i++) {
			for (let j = i + 1; j < realEndpoints.length; j++) {
				const epA = realEndpoints[i]!;
				const epB = realEndpoints[j]!;
				const widthA = getEndpointDataWidth(epA, state);
				const widthB = getEndpointDataWidth(epB, state);
				if (widthA && widthB && widthA !== widthB) {
					addFinding(findings, seen, {
						kind: "interface",
						severity: "error",
						cell: epB.cell ?? epB.pin,
						pin: epB.pin,
						message: `CONFIG.DATA_WIDTH mismatch between ${epA.raw} (${widthA}) and ${epB.raw} (${widthB}).`,
					});
				}
			}
		}
	}
}

/** Parse a Vivado write_bd_tcl block design script and check address, clock, reset, and AXI interface connectivity. */
export function checkBlockDesignTcl(text: string): BdConnectivityReport {
	const state: ParserState = {
		cells: {},
		ports: {},
		intfPorts: {},
		nets: {},
		intfNets: {},
		addresses: [],
		globalVars: new Map(),
		localFrames: [],
		procs: new Map(),
		currentInstance: "",
		calledRootDesign: false,
		hasBareAssignAddress: false,
		pinToNet: new Map(),
		intfToNet: new Map(),
		autoNetCounter: 0,
		autoIntfNetCounter: 0,
	};

	executeBlock(state, text, 0);
	if (!state.calledRootDesign && state.procs.has("create_root_design")) {
		invokeProc(state, "create_root_design", [""], 0);
	}

	const findings: BdFinding[] = [];
	const seen = new Set<string>();
	checkAddresses(state, findings, seen);
	checkClocks(state, findings, seen);
	checkResets(state, findings, seen);
	checkInterfaces(state, findings, seen);

	return {
		findings,
		cells: state.cells,
		nets: state.nets,
		intfNets: state.intfNets,
		ports: state.ports,
		intfPorts: state.intfPorts,
		addresses: state.addresses,
	};
}

export type BdConnectionPair = [string, string];

export interface BdPropertyDiff {
	before: string | undefined;
	after: string | undefined;
}

export interface BdDesignDiff {
	hasChanges: boolean;
	addedCells: string[];
	removedCells: string[];
	addedNetConnections: BdConnectionPair[];
	removedNetConnections: BdConnectionPair[];
	addedIntfConnections: BdConnectionPair[];
	removedIntfConnections: BdConnectionPair[];
	changedConfig: Record<string, Record<string, BdPropertyDiff>>;
	/** GP3a: per net, the pins newly on it (each once), its driver (write_bd_tcl lists it first) and its other pins. */
	newNetPins?: BdNewPins[];
	newIntfPins?: BdNewPins[];
	/** Added pairs that no new pin explains: two existing nets joined. */
	joinedNetConnections?: BdConnectionPair[];
	/** SE4b: addresses by address space and segment; an existing one that moved is never applied. */
	addedAddresses?: BdAddressAssignment[];
	movedAddresses?: { before: BdAddressAssignment; after: BdAddressAssignment }[];
	removedAddresses?: BdAddressAssignment[];
}

export interface BdNewPins { net: string; driver: string; pins: string[]; others: string[] }

function asciiCompare(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}

function extractConnectionPairs(nets: Record<string, { endpoints: BdEndpoint[] }>): Map<string, BdConnectionPair> {
	const pairs = new Map<string, BdConnectionPair>();
	for (const net of Object.values(nets)) {
		const unique = [...new Set(net.endpoints.map((ep) => ep.raw))].sort(asciiCompare);
		for (let i = 0; i < unique.length; i++) {
			for (let j = i + 1; j < unique.length; j++) {
				const a = unique[i]!;
				const b = unique[j]!;
				pairs.set(`${a}\0${b}`, [a, b]);
			}
		}
	}
	return pairs;
}

function diffConnectionMaps(
	basePairs: Map<string, BdConnectionPair>,
	candPairs: Map<string, BdConnectionPair>,
): { added: BdConnectionPair[]; removed: BdConnectionPair[] } {
	const added: BdConnectionPair[] = [];
	const removed: BdConnectionPair[] = [];
	for (const [key, pair] of candPairs.entries()) {
		if (!basePairs.has(key)) added.push(pair);
	}
	for (const [key, pair] of basePairs.entries()) {
		if (!candPairs.has(key)) removed.push(pair);
	}
	const sortPairs = (a: BdConnectionPair, b: BdConnectionPair) =>
		asciiCompare(a[0], b[0]) || asciiCompare(a[1], b[1]);
	added.sort(sortPairs);
	removed.sort(sortPairs);
	return { added, removed };
}

/**
 * GP3a: a pin is new on a net when none of the pins it shared a net with before are on it now. A new driver of a net
 * that keeps older pins is listed with the new pins, so every added pair has a new pin at one end, except pairs from
 * two whole nets joined, which are returned apart.
 */
function newPinsOf(base: Record<string, { endpoints: BdEndpoint[] }>, cand: Record<string, { name: string; endpoints: BdEndpoint[] }>, added: BdConnectionPair[]): { lines: BdNewPins[]; joined: BdConnectionPair[] } {
	const peers = new Map<string, Set<string>>();
	for (const net of Object.values(base)) {
		const raws = [...new Set(net.endpoints.map((ep) => ep.raw))];
		for (const r of raws) peers.set(r, new Set([...(peers.get(r) ?? []), ...raws.filter((o) => o !== r)]));
	}
	const lines: BdNewPins[] = [];
	const on = new Map<string, BdNewPins>();
	for (const net of Object.values(cand)) {
		const raws = [...new Set(net.endpoints.map((ep) => ep.raw))];
		if (raws.length < 2) continue;
		const fresh = new Set(raws.filter((r) => ![...(peers.get(r) ?? [])].some((o) => raws.includes(o))));
		if (!fresh.size) continue;
		const driver = raws[0]!;
		const pins = raws.filter((r) => fresh.has(r) && (r !== driver || raws.some((o) => o !== driver && !fresh.has(o)))).sort(asciiCompare);
		if (!pins.length) pins.push(driver);
		const line = { net: net.name, driver, pins, others: raws.filter((r) => r !== driver && !pins.includes(r)).sort(asciiCompare) };
		lines.push(line);
		for (const r of raws) on.set(r, line);
	}
	lines.sort((a, b) => asciiCompare(a.pins[0]!, b.pins[0]!));
	const joined = added.filter(([a, b]) => { const line = on.get(a); return !(line && line === on.get(b) && (line.pins.includes(a) || line.pins.includes(b))); });
	return { lines, joined };
}

/** Diff two Vivado write_bd_tcl scripts by cells, hierarchical net/interface connections, and cell CONFIG properties. */
export function diffBlockDesigns(baselineTcl: string, candidateTcl: string): BdDesignDiff {
	const base = checkBlockDesignTcl(baselineTcl);
	const cand = checkBlockDesignTcl(candidateTcl);

	const baseCellNames = Object.keys(base.cells).sort(asciiCompare);
	const candCellNames = Object.keys(cand.cells).sort(asciiCompare);
	const baseCellSet = new Set(baseCellNames);
	const candCellSet = new Set(candCellNames);

	const addedCells = candCellNames.filter((name) => !baseCellSet.has(name));
	const removedCells = baseCellNames.filter((name) => !candCellSet.has(name));

	const netDiff = diffConnectionMaps(
		extractConnectionPairs(base.nets),
		extractConnectionPairs(cand.nets),
	);
	const intfDiff = diffConnectionMaps(
		extractConnectionPairs(base.intfNets),
		extractConnectionPairs(cand.intfNets),
	);

	const changedConfig: Record<string, Record<string, BdPropertyDiff>> = {};
	for (const name of candCellNames) {
		if (!baseCellSet.has(name)) continue;
		const baseCfg = base.cells[name]!.config;
		const candCfg = cand.cells[name]!.config;
		const keys = [...new Set([...Object.keys(baseCfg), ...Object.keys(candCfg)])]
			.filter((k) => k.startsWith("CONFIG."))
			.sort(asciiCompare);
		const cellDiff: Record<string, BdPropertyDiff> = {};
		for (const k of keys) {
			if (baseCfg[k] !== candCfg[k]) {
				cellDiff[k] = { before: baseCfg[k], after: candCfg[k] };
			}
		}
		if (Object.keys(cellDiff).length > 0) {
			changedConfig[name] = cellDiff;
		}
	}

	const key = (a: BdAddressAssignment) => `${a.space}\u0000${a.segment}`;
	const baseAddr = new Map(base.addresses.map((a) => [key(a), a]));
	const candAddr = new Map(cand.addresses.map((a) => [key(a), a]));
	const addedAddresses = cand.addresses.filter((a) => !baseAddr.has(key(a)));
	const removedAddresses = base.addresses.filter((a) => !candAddr.has(key(a)));
	const movedAddresses = base.addresses.flatMap((before) => {
		const after = candAddr.get(key(before));
		return after && (after.offset !== before.offset || after.range !== before.range) ? [{ before, after }] : [];
	});

	const hasChanges =
		addedAddresses.length > 0 || removedAddresses.length > 0 || movedAddresses.length > 0 ||
		addedCells.length > 0 ||
		removedCells.length > 0 ||
		netDiff.added.length > 0 ||
		netDiff.removed.length > 0 ||
		intfDiff.added.length > 0 ||
		intfDiff.removed.length > 0 ||
		Object.keys(changedConfig).length > 0;

	const nets = newPinsOf(base.nets, cand.nets, netDiff.added);
	const intfs = newPinsOf(base.intfNets, cand.intfNets, intfDiff.added);
	return {
		newNetPins: nets.lines,
		newIntfPins: intfs.lines,
		joinedNetConnections: [...nets.joined, ...intfs.joined],
		addedAddresses,
		movedAddresses,
		removedAddresses,
		hasChanges,
		addedCells,
		removedCells,
		addedNetConnections: netDiff.added,
		removedNetConnections: netDiff.removed,
		addedIntfConnections: intfDiff.added,
		removedIntfConnections: intfDiff.removed,
		changedConfig,
	};
}

/** Format a block design diff into human-readable lines. */
export function formatBlockDesignDiff(diff: BdDesignDiff): string {
	if (!diff.hasChanges) return "Block design matches baseline.";
	const lines: string[] = ["Block design changed compared to baseline:"];
	if (diff.addedCells.length > 0) {
		lines.push("Added cells:");
		for (const cell of diff.addedCells) lines.push(`- ${cell}`);
	}
	if (diff.removedCells.length > 0) {
		lines.push("Removed cells:");
		for (const cell of diff.removedCells) lines.push(`- ${cell}`);
	}
	const configEntries = Object.entries(diff.changedConfig);
	if (configEntries.length > 0) {
		lines.push("Changed CONFIG properties:");
		for (const [cell, props] of configEntries) {
			for (const [prop, change] of Object.entries(props)) {
				lines.push(`- ${cell} ${prop}: ${change.before ?? "<unset>"} -> ${change.after ?? "<unset>"}`);
			}
		}
	}
	if (diff.addedNetConnections.length > 0) {
		lines.push("Added net connections:");
		for (const [a, b] of diff.addedNetConnections) lines.push(`- ${a} <-> ${b}`);
	}
	if (diff.removedNetConnections.length > 0) {
		lines.push("Removed net connections:");
		for (const [a, b] of diff.removedNetConnections) lines.push(`- ${a} <-> ${b}`);
	}
	if (diff.addedIntfConnections.length > 0) {
		lines.push("Added interface connections:");
		for (const [a, b] of diff.addedIntfConnections) lines.push(`- ${a} <-> ${b}`);
	}
	if (diff.removedIntfConnections.length > 0) {
		lines.push("Removed interface connections:");
		for (const [a, b] of diff.removedIntfConnections) lines.push(`- ${a} <-> ${b}`);
	}
	lines.push(...addressLines(diff, false));
	return lines.join("\n");
}

/** write_bd_tcl names segments and spaces without the first /; shown with it, as bd_info shows blocks. */
export const slashed = (p: string) => p === "default" ? p : `/${p.replace(/^\//, "")}`;

/** SE4b: each new address with its range and the address space that reaches it; moved and removed ones apart. */
function addressLines(diff: BdDesignDiff, ja: boolean): string[] {
	const lines: string[] = [];
	const at = (a: BdAddressAssignment) => ja ? `${slashed(a.segment)}: ${a.offsetHex}、範囲 ${a.rangeHex}、${slashed(a.space)} から` : `${slashed(a.segment)}: ${a.offsetHex}, range ${a.rangeHex}, reached from ${slashed(a.space)}`;
	const section = (title: string, items: string[]) => { if (items.length) lines.push(title, ...items.map((i) => `- ${i}`)); };
	section(ja ? "新しいアドレス:" : "New addresses:", (diff.addedAddresses ?? []).map(at));
	section(ja ? "移動したアドレス:" : "Moved addresses:", (diff.movedAddresses ?? []).map(({ before, after }) => ja
		? `${slashed(before.segment)} (${slashed(before.space)}): ${before.offsetHex}、範囲 ${before.rangeHex} -> ${after.offsetHex}、範囲 ${after.rangeHex}`
		: `${slashed(before.segment)} in ${slashed(before.space)}: ${before.offsetHex}, range ${before.rangeHex} -> ${after.offsetHex}, range ${after.rangeHex}`));
	section(ja ? "削除されたアドレス:" : "Removed addresses:", (diff.removedAddresses ?? []).map(at));
	return lines;
}

/**
 * GP3a: the difference for the approval card and bd_apply's result: removed connections first, as pairs; then each pin
 * newly connected once, with its net and driver; interfaces one line each. formatBlockDesignDiff keeps the pair form.
 */
export function formatBlockDesignChanges(diff: BdDesignDiff, ja: boolean): string {
	if (!diff.hasChanges) return ja ? "ブロックデザインに変更はありません。" : "Block design matches baseline.";
	const lines = [ja ? "ブロックデザインの変更:" : "Block design changed compared to baseline:"];
	const section = (title: string, titleJa: string, items: string[]) => { if (items.length) lines.push(ja ? titleJa : title, ...items.map((i) => `- ${i}`)); };
	const pair = ([a, b]: BdConnectionPair) => `${a} <-> ${b}`;
	section("Removed connections:", "削除された接続:", [...diff.removedNetConnections, ...diff.removedIntfConnections].map(pair));
	section("Added cells:", "追加されたブロック:", diff.addedCells);
	section("Removed cells:", "削除されたブロック:", diff.removedCells);
	section("Changed CONFIG properties:", "変更された CONFIG プロパティ:", Object.entries(diff.changedConfig).flatMap(([cell, props]) => Object.entries(props).map(([prop, c]) => `${cell} ${prop}: ${c.before ?? "<unset>"} -> ${c.after ?? "<unset>"}`)));
	const net = (l: BdNewPins) => {
		const also = l.pins.slice(1);
		return l.pins[0] === l.driver
			? (ja ? `${l.driver} -> ネット ${l.net} (同じネット: ${l.others.join(", ")})` : `${l.driver} -> net ${l.net} (also on it: ${l.others.join(", ")})`)
			: ja ? `${l.pins[0]} <- ネット ${l.net} (駆動元 ${l.driver}${also.length ? `。同じネット: ${also.join(", ")}` : ""})`
				: `${l.pins[0]} <- net ${l.net} (driven by ${l.driver}${also.length ? `; also ${also.join(", ")}` : ""})`;
	};
	const intf = (l: BdNewPins) => `${l.pins.join(", ")} <- ${ja ? "インターフェースネット" : "interface net"} ${l.net} (${[l.driver, ...l.others].filter((r) => !l.pins.includes(r)).join(", ")})`;
	section("New connections:", "新しい接続:", [...(diff.newNetPins ?? []).map(net), ...(diff.newIntfPins ?? []).map(intf)]);
	section("Joined nets:", "つながったネット:", (diff.joinedNetConnections ?? []).map(pair));
	lines.push(...addressLines(diff, ja));
	return lines.join("\n");
}

const SKIP_BD_DIRS = new Set(["node_modules", ".git", "runs", ".agentbench", "build", "out", "dist"]);
const BASELINE_BD_NAMES = new Set(["accepted_bd.tcl", "baseline.tcl", "design_1.baseline.tcl"]);

async function readFirstExistingTcl(paths: readonly string[]): Promise<{ path: string; text: string } | null> {
	for (const p of paths) {
		try {
			return { path: p, text: await readFile(p, "utf8") };
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
	}
	return null;
}

async function findCandidateBdTcl(workspace: string, excludePaths: readonly string[] = []): Promise<{ path: string; text: string } | null> {
	const excluded = new Set(excludePaths.map((p) => resolve(p)));
	const preferred = await readFirstExistingTcl(
		[join(workspace, "bd", "design_1.tcl"), join(workspace, "design_1.tcl")].filter(
			(p) => !excluded.has(resolve(p)),
		),
	);
	if (preferred) return preferred;

	const found: Array<{ path: string; text: string }> = [];
	async function scan(dir: string): Promise<void> {
		const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
		entries.sort((a, b) => asciiCompare(a.name, b.name));
		for (const entry of entries) {
			const full = join(dir, entry.name);
			if (entry.isDirectory()) {
				if (!SKIP_BD_DIRS.has(entry.name)) await scan(full);
				continue;
			}
			if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".tcl")) continue;
			if (BASELINE_BD_NAMES.has(entry.name.toLowerCase()) || excluded.has(resolve(full))) continue;
			const text = await readFile(full, "utf8").catch(() => "");
			if (/\b(?:create_bd_cell|create_bd_design)\b/.test(text)) {
				found.push({ path: full, text });
			}
		}
	}
	await scan(workspace);
	return found[0] ?? null;
}

/** Check workspace block design Tcl for connectivity, clock, reset, and address issues. */
export async function checkBdConnectivity(workspace: string): Promise<{ ok: boolean; text: string }> {
	const candidate = await findCandidateBdTcl(workspace);
	if (!candidate) {
		return { ok: false, text: "No block design Tcl found (expected bd/design_1.tcl)." };
	}
	const report = checkBlockDesignTcl(candidate.text);
	if (report.findings.length === 0) {
		return { ok: true, text: `BD connectivity check passed (0 findings) for ${candidate.path}.` };
	}
	const errors = report.findings.filter((f) => f.severity === "error");
	const lines = report.findings.map((f) => `- [${f.severity}:${f.kind}] ${f.message}`);
	return {
		ok: errors.length === 0,
		text: [`BD connectivity findings in ${candidate.path}:`, ...lines].join("\n"),
	};
}

/** Diff workspace block design Tcl against an accepted baseline Tcl script. */
export async function checkBdDiff(workspace: string): Promise<{ ok: boolean; text: string }> {
	const baseline = await readFirstExistingTcl([
		join(workspace, "bd", "accepted_bd.tcl"),
		join(workspace, "bd", "baseline.tcl"),
		join(workspace, "bd", "design_1.baseline.tcl"),
		join(workspace, "accepted_bd.tcl"),
		join(workspace, "reports", "accepted_bd.tcl"),
	]);
	const candidate = await findCandidateBdTcl(workspace, baseline ? [baseline.path] : []);
	if (!candidate) {
		return { ok: false, text: "No candidate block design Tcl found (expected bd/design_1.tcl)." };
	}
	if (!baseline) {
		return {
			ok: true,
			text: `No baseline block design Tcl found for ${candidate.path}. Save baseline as bd/accepted_bd.tcl to enforce BD diffs.`,
		};
	}
	const diff = diffBlockDesigns(baseline.text, candidate.text);
	return { ok: !diff.hasChanges, text: formatBlockDesignDiff(diff) };
}
