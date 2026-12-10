import { blank } from "../tools/hdl_check.ts";
import { balanced, NOT_INSTANCE_TYPES, shapes, splitTop, type ModuleShape } from "./hdl_shape.ts";

/**
 * Lexical read of the clock, reset and synchronizer structure of a module, so an edit that keeps the ports and the instance
 * types but rewires or disconnects a clock buffer, a reset path or a synchronizer is caught. Not a parser: it follows plain
 * connections (assign, registers, instance ports) and reports only what it can establish from the best revision.
 */
export interface HdlSource { text: string; /** False for testbench files: their modules are public simulation models, not design. */ design: boolean }

interface Conn { port: string; expr: string }
interface Inst { type: string; name: string; conns: Conn[] }
interface Driver { kind: "assign" | "comb" | "ff"; rhs: string; clock?: string; controls?: string[] }
interface Mod { name: string; shape: ModuleShape; insts: Inst[]; drivers: Map<string, Driver[]>; edges: string[][]; widths: Map<string, number> }
interface Lib { mods: Map<string, Mod>; design: Set<string> }

const IDENT = /[A-Za-z_$][\w$]*/g;
const spaces = (text: string) => text.replace(/[^\n]/g, " ");

function idents(expr: string): string[] {
	const cleaned = expr.replace(/\d*\s*'[sS]?[bBoOdDhH]\s*[0-9a-fA-FxXzZ_?]+/g, " ").replace(/\b\d[\w.]*/g, " ");
	return [...new Set(cleaned.match(IDENT) ?? [])];
}

/** Only names, selects, concatenation and constants: no operator can change the value on the way. */
const trivial = (expr: string) => /^[\s\w$'{},]*$/.test(expr.replace(/\[[^\]]*\]/g, ""));

function skipSpace(text: string, at: number) {
	while (/\s/.test(text[at] ?? "")) at++;
	return at;
}

/** Index just after the statement that starts at `at`. */
function statementEnd(text: string, at: number): number {
	at = skipSpace(text, at);
	const rest = text.slice(at);
	const word = /^([A-Za-z_]\w*)/.exec(rest)?.[1];
	if (word === "begin") {
		let depth = 0;
		for (const m of text.slice(at).matchAll(/\b(begin|end)\b/g)) {
			depth += m[1] === "begin" ? 1 : -1;
			if (depth === 0) return at + m.index! + m[0].length;
		}
		return text.length;
	}
	if (word === "case" || word === "casez" || word === "casex") {
		let depth = 0;
		for (const m of text.slice(at).matchAll(/\b(case[xz]?|endcase)\b/g)) {
			depth += m[1] === "endcase" ? -1 : 1;
			if (depth === 0) return at + m.index! + m[0].length;
		}
		return text.length;
	}
	if (word === "if" || word === "for" || word === "while" || word === "repeat" || word === "foreach") {
		const open = text.indexOf("(", at);
		if (open < 0) return text.length;
		const body = statementEnd(text, balanced(text, open) + 1);
		if (word !== "if") return body;
		const after = skipSpace(text, body);
		return /^else\b/.test(text.slice(after, after + 5)) ? statementEnd(text, after + 4) : body;
	}
	const semi = text.indexOf(";", at);
	return semi < 0 ? text.length : semi + 1;
}

function parseConns(inner: string): Conn[] {
	return splitTop(inner).map((item, index) => {
		const named = /^\.\s*([A-Za-z_$][\w$]*)\s*(?:\(([\s\S]*)\))?$/.exec(item);
		if (named) return { port: named[1]!, expr: (named[2] ?? named[1]!).trim() };
		if (item === ".*") return { port: "*", expr: "" };
		return { port: `#${index}`, expr: item.trim() };
	});
}

function parseInstances(body: string): Inst[] {
	const found: Inst[] = [];
	const candidate = /(?<![\w$.`])([A-Za-z_]\w*)(?![\w$])(?=\s*(?:#\s*\(|[A-Za-z_]))/g;
	let match: RegExpExecArray | null;
	while ((match = candidate.exec(body))) {
		const type = match[1]!;
		if (NOT_INSTANCE_TYPES.has(type)) continue;
		let at = skipSpace(body, match.index + type.length);
		if (body[at] === "#") {
			at = skipSpace(body, at + 1);
			if (body[at] !== "(") continue;
			at = skipSpace(body, balanced(body, at) + 1);
		}
		for (;;) {
			const name = /^[A-Za-z_]\w*/.exec(body.slice(at))?.[0];
			if (!name || NOT_INSTANCE_TYPES.has(name)) break;
			at = skipSpace(body, at + name.length);
			if (body[at] === "[") at = skipSpace(body, body.indexOf("]", at) + 1);
			if (body[at] !== "(") break;
			const close = balanced(body, at);
			found.push({ type, name, conns: parseConns(body.slice(at + 1, close)) });
			at = skipSpace(body, close + 1);
			candidate.lastIndex = at;
			if (body[at] !== ",") break;
			at = skipSpace(body, at + 1);
		}
	}
	return found;
}

const ASSIGN = /(?<=(?:^|[;)]|\bbegin\b|\belse\b|:)\s*)([A-Za-z_$][\w$]*(?:\s*\[[^\]]*\])*|\{[^};]*\})\s*(<=|=)(?!=)\s*([^;]*);/g;

/** A state update can depend on an enable read only by an enclosing branch. */
function proceduralControls(block: string) {
	return [...block.matchAll(/\b(?:if|case[xz]?)\s*\(/g)].map(match => {
		const open = match.index + match[0].length - 1;
		const close = balanced(block, open);
		return { from: close + 1, to: statementEnd(block, match.index), expr: block.slice(open + 1, close) };
	});
}

function parseModules(source: string): Map<string, Mod> {
	const text = blank(source).replace(/\(\*[\s\S]*?\*\)/g, spaces);
	const declared = shapes(source);
	const result = new Map<string, Mod>();
	for (const head of text.matchAll(/\bmodule\s+(?:automatic\s+|static\s+)?([A-Za-z_$][\w$]*)/g)) {
		let at = skipSpace(text, head.index! + head[0].length);
		if (text[at] === "#") { at = skipSpace(text, at + 1); if (text[at] === "(") at = balanced(text, at) + 1; }
		at = skipSpace(text, at);
		if (text[at] === "(") at = balanced(text, at) + 1;
		const end = text.indexOf("endmodule", at);
		const body = text.slice(at, end < 0 ? text.length : end);
		const drivers = new Map<string, Driver[]>();
		const widths = new Map<string, number>();
		for (const m of body.matchAll(/\b(?:reg|logic)\b\s*(?:signed\s*)?\[\s*(\d+)\s*:\s*(\d+)\s*\]([^;]*);/g)) {
			for (const item of splitTop(m[3]!)) {
				const name = item.split("=")[0]!.replace(/\[[^\]]*\]/g, " ").trim().split(/\s+/).at(-1);
				if (name) widths.set(name, Math.abs(Number(m[1]) - Number(m[2])) + 1);
			}
		}
		const edges: string[][] = [];
		const drive = (lhs: string, driver: Driver) => { for (const net of idents(lhs)) drivers.set(net, [...(drivers.get(net) ?? []), driver]); };
		for (const m of body.matchAll(/\bassign\b\s*(?:#\s*\d+\s*|#\s*\([^)]*\)\s*)?([^=;]+?)\s*=\s*([^;]+);/g)) drive(m[1]!, { kind: "assign", rhs: m[2]! });
		for (const m of body.matchAll(/\b(?:wire|logic|tri|wand|wor|uwire)\b([^;=]*?)=\s*([^;]+);/g)) drive(m[1]!.replace(/\[[^\]]*\]/g, " ").trim().split(/\s+/).at(-1) ?? "", { kind: "assign", rhs: m[2]! });
		for (const m of body.matchAll(/\balways(?:_ff|_comb|_latch)?\b/g)) {
			let cursor = skipSpace(body, m.index! + m[0].length);
			let nets: string[] = [];
			if (body[cursor] === "@") {
				cursor = skipSpace(body, cursor + 1);
				if (body[cursor] === "(") {
					const close = balanced(body, cursor);
					nets = [...body.slice(cursor, close).matchAll(/\b(?:posedge|negedge)\s+([A-Za-z_$][\w$]*)/g)].map(e => e[1]!);
					cursor = close + 1;
				} else if (body[cursor] === "*") cursor++;
			}
			if (nets.length) edges.push(nets);
			const block = body.slice(cursor, statementEnd(body, cursor));
			const kind = nets.length ? "ff" : "comb";
			const controls = proceduralControls(block);
			for (const a of block.matchAll(ASSIGN)) {
				const enclosing = controls.filter(c => c.from <= a.index && a.index < c.to).map(c => c.expr);
				drive(a[1]!, { kind, rhs: a[3]!, clock: nets[0], controls: enclosing });
			}
		}
		const shape = declared.get(head[1]!) ?? { params: new Set(), ports: new Map(), instances: new Set() };
		if (!result.has(head[1]!)) result.set(head[1]!, { name: head[1]!, shape, insts: parseInstances(body), drivers, edges, widths });
	}
	return result;
}

function buildLib(sources: readonly HdlSource[]): Lib {
	const mods = new Map<string, Mod>();
	const design = new Set<string>();
	for (const source of [...sources.filter(s => s.design), ...sources.filter(s => !s.design)]) {
		for (const [name, mod] of parseModules(source.text)) if (!mods.has(name)) { mods.set(name, mod); if (source.design) design.add(name); }
	}
	return { mods, design };
}

const OUTPUT_NAME = /^(?:O\d*|OB|Q\w*|DO\w*|DOUT\w*|CLKOUT\w*|CLKFBOUT|LOCKED|\w*_(?:o|out|q))$/;

interface Resolved extends Conn { out: boolean }

/** Connections with names, direction and expression. Positional and `.*` connections are named from the module's ports when it is known. */
function resolve(lib: Lib, inst: Inst): Resolved[] {
	const ports = [...(lib.mods.get(inst.type)?.shape.ports ?? new Map<string, string>())];
	const direction = (name: string) => {
		const known = ports.find(([port]) => port === name)?.[1].split(" ")[0];
		return known ? known === "output" : OUTPUT_NAME.test(name);
	};
	const out: Resolved[] = [];
	for (const conn of inst.conns) {
		if (conn.port === "*") {
			const named = new Set(inst.conns.map(c => c.port));
			for (const [port] of ports) if (!named.has(port)) out.push({ port, expr: port, out: direction(port) });
			continue;
		}
		const port = conn.port.startsWith("#") ? ports[Number(conn.port.slice(1))]?.[0] ?? conn.port : conn.port;
		out.push({ port, expr: conn.expr, out: direction(port) });
	}
	return out;
}

/** Root sources of a net, each with the fewest flops between it and the net. Keys: port:X, prim:TYPE, @clockroot, logic, open. */
type Prov = Map<string, number>;
interface Ctx { lib: Lib; mod: Mod; inputs?: Map<string, Prov>; level: number; path: string; trackControls?: boolean }

function merge(into: Prov, from: Prov, add = 0) {
	for (const [key, depth] of from) {
		const value = depth + add;
		const old = into.get(key);
		if (old === undefined || value < old) into.set(key, value);
	}
}

function exprProv(ctx: Ctx, expr: string, seen: Set<string>): Prov {
	const out: Prov = new Map();
	for (const net of idents(expr)) merge(out, netProv(ctx, net, seen));
	return out;
}

function netProv(ctx: Ctx, net: string, seen: Set<string>): Prov {
	const out: Prov = new Map();
	const key = `${ctx.path}:${net}`;
	if (seen.has(key)) return out;
	seen = new Set(seen).add(key);
	const direction = ctx.mod.shape.ports.get(net)?.split(" ")[0];
	if (direction === "input" || direction === "inout") {
		if (!ctx.inputs) out.set(`port:${net}`, 0);
		else merge(out, ctx.inputs.get(net) ?? new Map([["open", 0]]));
		return out;
	}
	for (const driver of ctx.mod.drivers.get(net) ?? []) {
		const from = exprProv(ctx, driver.rhs, seen);
		if (!trivial(driver.rhs)) from.set("logic", 0);
		// A register that shifts into itself is as many stages as it is wide.
		const stages = driver.kind === "ff" ? (idents(driver.rhs).includes(net) ? ctx.mod.widths.get(net) ?? 1 : 1) : 0;
		merge(out, from, stages);
		if (ctx.trackControls) {
			for (const control of driver.controls ?? []) merge(out, exprProv(ctx, control, seen), driver.kind === "ff" ? 1 : 0);
		}
		if (driver.kind === "ff" && driver.clock) {
			for (const [root, depth] of netProv({ ...ctx, trackControls: false }, driver.clock, seen)) merge(out, new Map([[root.startsWith("@") ? root : `@${root}`, depth]]));
		}
	}
	for (const inst of ctx.mod.insts) {
		const conns = resolve(ctx.lib, inst);
		if (!conns.some(c => c.out && idents(c.expr).includes(net))) continue;
		if (ctx.lib.design.has(inst.type) && ctx.level < 6) {
			const inputs = new Map<string, Prov>();
			for (const c of conns) if (!c.out) inputs.set(c.port, exprProv(ctx, c.expr, seen));
			const child: Ctx = { lib: ctx.lib, mod: ctx.lib.mods.get(inst.type)!, inputs, level: ctx.level + 1, path: `${ctx.path}/${inst.name}`, trackControls: ctx.trackControls };
			for (const c of conns) if (c.out && idents(c.expr).includes(net)) merge(out, netProv(child, c.port, seen));
		} else {
			out.set(`prim:${inst.type}`, 0);
			for (const c of conns) if (!c.out) merge(out, exprProv(ctx, c.expr, seen));
		}
	}
	return out;
}

/** The ports of a project module that are clocks (used as an edge) or resets (async edge, or named like one), also through its own instances. */
function roles(lib: Lib, type: string, level = 0): { clock: Set<string>; reset: Set<string> } {
	const found = { clock: new Set<string>(), reset: new Set<string>() };
	const mod = lib.mods.get(type);
	if (!mod || !lib.design.has(type) || level > 4) return found;
	const input = (name: string) => ["input", "inout"].includes(mod.shape.ports.get(name)?.split(" ")[0] ?? "");
	for (const nets of mod.edges) nets.forEach((net, i) => { if (input(net)) (i === 0 ? found.clock : found.reset).add(net); });
	// A stub with no logic yet shows no edge; its port names are the evidence then.
	for (const port of mod.shape.ports.keys()) {
		if (input(port) && /rst|reset/i.test(port)) found.reset.add(port);
		else if (input(port) && /(?:^|_)(?:clk|clock)(?:_|\d|$)/i.test(port)) found.clock.add(port);
	}
	for (const inst of mod.insts) {
		if (!lib.design.has(inst.type)) continue;
		const child = roles(lib, inst.type, level + 1);
		for (const c of resolve(lib, inst)) {
			if (!input(c.expr.trim())) continue;
			if (child.clock.has(c.port)) found.clock.add(c.expr.trim());
			if (child.reset.has(c.port)) found.reset.add(c.expr.trim());
		}
	}
	return found;
}

interface Sink { prov: Prov; label: string; synchronized?: boolean }
interface InputPath { prov: Prov; withControls?: () => Prov }
interface Primitive { name: string; ports: Map<string, { prov?: Prov; loaded?: boolean; text: string }> }
/** `sinks` are the connections this module is held to; `all` is every connection into the same places, to say what replaced one. */
interface Analysis { sinks: Map<string, Sink[]>; all: Map<string, InputPath[]>; primitives: Map<string, Primitive[]> }

function analyze(lib: Lib, mod: Mod): Analysis {
	const ctx: Ctx = { lib, mod, level: 0, path: mod.name };
	const sinks = new Map<string, Sink[]>();
	const primitives = new Map<string, Primitive[]>();
	const all = new Map<string, InputPath[]>();
	const seen = (key: string, input: InputPath) => all.set(key, [...(all.get(key) ?? []), input]);
	const add = (key: string, sink: Sink) => sinks.set(key, [...(sinks.get(key) ?? []), sink]);
	for (const nets of mod.edges) for (const net of nets) { const prov = netProv(ctx, net, new Set()); seen("clocked process", { prov }); add("clocked process", { prov, label: `edge of ${net}` }); }
	const references = (net: string, except?: Inst) => {
		let count = 0;
		for (const inst of mod.insts) if (inst !== except) for (const c of resolve(lib, inst)) if (idents(c.expr).includes(net)) count++;
		for (const list of mod.drivers.values()) for (const d of list) if (idents(d.rhs).includes(net) || d.clock === net) count++;
		for (const nets of mod.edges) if (nets.includes(net)) count++;
		return count;
	};
	for (const inst of mod.insts) {
		const conns = resolve(lib, inst);
		if (lib.design.has(inst.type)) {
			const role = roles(lib, inst.type);
			for (const c of conns) {
				if (c.out) continue;
				const prov = exprProv(ctx, c.expr, new Set());
				const kind = role.clock.has(c.port) ? "clock" : role.reset.has(c.port) ? "reset" : undefined;
				seen(`${inst.type}.${c.port}`, { prov, withControls: () => exprProv({ ...ctx, trackControls: true }, c.expr, new Set()) });
				const synchronized = [...prov].some(([key, depth]) => key.startsWith("port:") && depth >= 1);
				if (kind || synchronized) add(`${inst.type}.${c.port}`, { prov, label: `${kind ?? "synchronized input"} ${inst.type}.${c.port}`, synchronized: !kind });
			}
			continue;
		}
		const ports = new Map<string, { prov?: Prov; loaded?: boolean; text: string }>();
		for (const c of conns) {
			if (c.out) {
				const loaded = idents(c.expr).some(net => ["output", "inout"].includes(mod.shape.ports.get(net)?.split(" ")[0] ?? "") || references(net, inst) > 0);
				ports.set(c.port, { loaded, text: c.expr });
			} else ports.set(c.port, { prov: exprProv(ctx, c.expr, new Set()), text: c.expr });
		}
		primitives.set(inst.type, [...(primitives.get(inst.type) ?? []), { name: inst.name, ports }]);
	}
	return { sinks, all, primitives };
}

/** The new sources must keep every flop, buffer and root the best one had, and may add to them. Narrowing a concatenation is fine. */
function compatible(was: Prov, now: Prov): boolean {
	for (const [key, depth] of was) {
		if (key.startsWith("port:")) continue;
		if (key === "open") continue;
		if (key === "logic") continue;
		if (now.get(key) !== depth) return false;
	}
	const ports = (prov: Prov) => [...prov].filter(([key]) => key.startsWith("port:"));
	if (ports(was).length > 0 && ports(now).length === 0) return false;
	for (const [key, depth] of ports(now)) {
		const before = was.get(key);
		if (before === undefined || depth < before) return false;
	}
	return !now.has("logic") || was.has("logic");
}

/** A synchronized data input can be qualified or routed through other logic in its clock domain. */
function compatibleSynchronized(was: Prov, now: Prov): boolean {
	let keptSource = false;
	for (const [root, depth] of was) {
		if (root.startsWith("@") || root.startsWith("prim:")) {
			if (now.get(root) !== depth) return false;
		} else if (root.startsWith("port:") && depth > 0 && (now.get(root) ?? 0) >= depth) {
			keptSource = true;
		}
	}
	for (const [root, depth] of now) {
		if ((root.startsWith("@") && !was.has(root)) || root === "open") return false;
		if (root.startsWith("port:") && depth < (was.get(root) ?? 1)) return false;
	}
	return keptSource;
}

function words(prov: Prov): string {
	if (prov.size === 0) return "no source";
	const name = (key: string) => key.replace(/^@/, "").replace(/^port:/, "").replace(/^prim:/, "") + (/^@?prim:/.test(key) ? " output" : "");
	const entries = [...prov].sort(([a], [b]) => a.localeCompare(b));
	const sources = entries.filter(([key]) => !key.startsWith("@")).map(([key, depth]) => `${name(key)}${depth ? ` through ${depth} flop${depth > 1 ? "s" : ""}` : ""}`);
	const clocks = entries.filter(([key]) => key.startsWith("@")).map(([key]) => name(key));
	return [...sources, ...(clocks.length ? [`clocked by ${clocks.join(" + ")}`] : [])].join(", ");
}

/**
 * Problems in the clock, reset and synchronizer structure of the modules in `before` that survive in `after`. `context` is every
 * other HDL file of the project: it says which modules are project design and which are only public simulation models.
 */
export function structureProblems(before: readonly string[], after: readonly string[], context: readonly HdlSource[]): string[] {
	const old = buildLib([...before.map(text => ({ text, design: true })), ...context]);
	const now = buildLib([...after.map(text => ({ text, design: true })), ...context]);
	const names = new Set(before.flatMap(text => [...parseModules(text).keys()]));
	const problems: string[] = [];
	for (const name of names) {
		const was = old.mods.get(name);
		const next = now.mods.get(name);
		if (!was || !next) continue;
		const a = analyze(old, was);
		const b = analyze(now, next);
		for (const [type, list] of a.primitives) {
			const have = [...(b.primitives.get(type) ?? [])];
			if (have.length === 0) { problems.push(`module ${name}: instance of ${type} removed`); continue; }
			if (have.length < list.length) problems.push(`module ${name}: ${list.length - have.length} of ${list.length} instances of ${type} removed`);
			const same = (x: Primitive, y: Primitive) => [...x.ports].every(([port, was]) => {
				const is = y.ports.get(port);
				return is !== undefined && (was.prov ? !!is.prov && compatible(was.prov, is.prov) : was.loaded === is.loaded || !was.loaded);
			});
			for (const wanted of list) {
				const index = have.findIndex(x => x.name === wanted.name && same(wanted, x));
				const at = index >= 0 ? index : have.findIndex(x => same(wanted, x));
				if (at >= 0) { have.splice(at, 1); continue; }
				const partner = have.find(x => x.name === wanted.name) ?? have[0];
				if (!partner) continue;
				have.splice(have.indexOf(partner), 1);
				for (const [port, was] of wanted.ports) {
					const is = partner.ports.get(port);
					if (was.prov ? is?.prov && compatible(was.prov, is.prov) : !was.loaded || is?.loaded) continue;
					problems.push(was.prov
						? `module ${name}: ${type} ${wanted.name} input .${port} was ${was.text || "unconnected"} (${words(was.prov)}), now ${is ? `${is.text || "unconnected"} (${words(is.prov ?? new Map())})` : "not connected"}`
						: `module ${name}: ${type} ${wanted.name} output .${port} drove ${was.text}, which fed other logic; now it is ${is?.text ? `connected to ${is.text} but nothing uses it` : "unconnected"}`);
				}
			}
		}
		for (const [key, list] of a.sinks) {
			for (const sink of list) {
				const candidates = (b.all.get(key) ?? []).map(c => sink.synchronized ? c.withControls?.() ?? c.prov : c.prov);
				const matches = sink.synchronized ? compatibleSynchronized : compatible;
				if (candidates.some(c => matches(sink.prov, c))) continue;
				problems.push(`module ${name}: ${sink.label} no longer has the same source: was ${words(sink.prov)}; now ${candidates.length ? candidates.map(words).join(" / ") : "not connected"}`);
			}
		}
	}
	return [...new Set(problems)];
}
