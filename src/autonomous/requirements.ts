import { sha256 } from "./clean-start.ts";

/**
 * Requirements model for autonomous design. A SPEC.md carries one fenced block tagged `requirements`
 * whose body is JSON. The parser is deterministic: no block means "needs structuring", never a guess.
 */

export const REQUIREMENT_KINDS = ["behavior", "reset", "clock", "interface", "throughput", "latency", "resource", "timing", "artifact"] as const;
export type RequirementKind = typeof REQUIREMENT_KINDS[number];

export interface Quantity { value: number; unit: string }
/** A check maps to one A0 required gate, or to a named check declared in `checks`. */
export type Acceptance = { gate: string } | { check: string };

export interface Requirement {
	/** Optional explicit ID. Derived from section and title when absent. */
	id?: string;
	section: string;
	/** Short stable name. The derived ID depends on section and title only. */
	title: string;
	kind: RequirementKind;
	/** Observable behaviour, written so a check can decide it. */
	statement: string;
	mandatory?: boolean;
	width?: number;
	quantity?: Quantity;
	acceptance: Acceptance;
}

export interface ClockReq {
	name: string;
	/** `board`: taken from approved board facts. `internal`: derived inside the design. */
	source: "board" | "internal";
	ports: string[];
	/** Fact id of the clock period, required for board clocks. */
	periodFact?: string;
	/** Optional stated frequency or period. It must agree with the board fact. */
	frequencyHz?: number;
	periodNs?: number;
}
export interface PortReq {
	name: string;
	scope: "top" | "core";
	direction: "input" | "output";
	width: number;
	/** Top ports: one pin fact id per bit, LSB first. */
	pins?: string[];
	/** Fact id of the I/O standard. */
	ioStandard?: string;
	/** Explicitly not a package pin. */
	internal?: boolean;
	/** Core ports: how the port is driven or consumed, e.g. `net:rst_sync` or `tie:1'b1`. */
	connect?: string;
	/** A tie needs a documented reason. */
	note?: string;
}
export interface ResetReq {
	name: string;
	scope: "top" | "core";
	port: string;
	style?: "sync" | "async";
	/** Anything other than high or low is ambiguous. */
	polarity?: string;
	/** Polarity is a documented assumption rather than a board fact. */
	assumed?: boolean;
	/** Flops used to synchronize an asynchronous reset. */
	synchronizerStages?: number;
	drives?: string;
}
export interface RateReq {
	name: string;
	/** Parameter value that divides the clock. */
	divider: number;
	clock: string;
	/** Stated duration of one step. */
	every: Quantity;
	/** Allowed relative error. Defaults to 0.001. */
	tolerance?: number;
}
export interface RequirementsDoc {
	schema: 1;
	spec: string;
	/** Author-managed spec version. The hash tracks content regardless. */
	version: number;
	target: { board: string; boardRevision: string; part: string };
	checks: { name: string; description: string }[];
	clocks: ClockReq[];
	ports: PortReq[];
	resets: ResetReq[];
	rates: RateReq[];
	resourceLimits?: Partial<Record<"lut" | "ff" | "bram" | "dsp", number>>;
	requirements: Requirement[];
}
export interface NormalizedRequirement extends Requirement { id: string; mandatory: boolean; contentHash: string }
export interface ParsedRequirements { doc: RequirementsDoc; requirements: NormalizedRequirement[]; requirementsHash: string }
export interface SchemaError { path: string; message: string }

export type ParseResult =
	| { status: "needs_structuring"; message: string }
	| { status: "invalid"; errors: SchemaError[] }
	| ({ status: "parsed" } & ParsedRequirements);

const FENCE = /^```requirements[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*$/gm;

export function slug(text: string): string {
	return text.trim().toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}
/** Stable across re-parse, reordering and edits to other requirements. Depends on section and title only. */
export function deriveId(section: string, title: string): string {
	return `${slug(section)}.${slug(title)}`;
}

/** Sorted-key JSON so equal content hashes equally regardless of key order. */
export function canonicalJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
	if (value && typeof value === "object") {
		const o = value as Record<string, unknown>;
		return `{${Object.keys(o).filter(k => o[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
	}
	return JSON.stringify(value);
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isPosInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1;

export function validateRequirementsDoc(raw: unknown, requiredGates: string[]): SchemaError[] {
	const errors: SchemaError[] = [];
	const err = (path: string, message: string) => errors.push({ path, message });
	if (!isObj(raw)) return [{ path: "$", message: "must be an object" }];
	if (raw.schema !== 1) err("schema", "must be 1");
	if (!isStr(raw.spec)) err("spec", "must be a nonempty string");
	if (!isPosInt(raw.version)) err("version", "must be an integer >= 1");
	const t = raw.target;
	if (!isObj(t)) err("target", "must be an object with board, boardRevision and part");
	else for (const k of ["board", "boardRevision", "part"]) if (!isStr(t[k])) err(`target.${k}`, "must be a nonempty string");
	const list = (key: string): unknown[] => {
		const v = raw[key];
		if (!Array.isArray(v)) { err(key, "must be an array"); return []; }
		return v;
	};
	const checkNames = new Set<string>();
	list("checks").forEach((c, i) => {
		if (!isObj(c) || !isStr(c.name) || !isStr(c.description)) err(`checks[${i}]`, "needs name and description");
		else if (checkNames.has(c.name)) err(`checks[${i}].name`, `duplicate check name ${c.name}`);
		else if (requiredGates.includes(c.name)) err(`checks[${i}].name`, `${c.name} is a required gate and cannot be redeclared as a named check`);
		else checkNames.add(c.name);
	});
	list("clocks").forEach((c, i) => {
		if (!isObj(c)) return err(`clocks[${i}]`, "must be an object");
		if (!isStr(c.name)) err(`clocks[${i}].name`, "must be a nonempty string");
		if (c.source !== "board" && c.source !== "internal") err(`clocks[${i}].source`, "must be board or internal");
		if (!Array.isArray(c.ports) || !c.ports.every(isStr)) err(`clocks[${i}].ports`, "must be an array of port names");
		if (c.frequencyHz !== undefined && !(isNum(c.frequencyHz) && c.frequencyHz > 0)) err(`clocks[${i}].frequencyHz`, "must be a positive number");
		if (c.periodNs !== undefined && !(isNum(c.periodNs) && c.periodNs > 0)) err(`clocks[${i}].periodNs`, "must be a positive number");
	});
	list("ports").forEach((p, i) => {
		if (!isObj(p)) return err(`ports[${i}]`, "must be an object");
		if (!isStr(p.name)) err(`ports[${i}].name`, "must be a nonempty string");
		if (p.scope !== "top" && p.scope !== "core") err(`ports[${i}].scope`, "must be top or core");
		if (p.direction !== "input" && p.direction !== "output") err(`ports[${i}].direction`, "must be input or output");
		if (!isPosInt(p.width)) err(`ports[${i}].width`, "must be an integer >= 1");
		if (p.pins !== undefined && (!Array.isArray(p.pins) || !p.pins.every(isStr))) err(`ports[${i}].pins`, "must be an array of fact ids");
	});
	list("resets").forEach((r, i) => {
		if (!isObj(r)) return err(`resets[${i}]`, "must be an object");
		if (!isStr(r.name)) err(`resets[${i}].name`, "must be a nonempty string");
		if (r.scope !== "top" && r.scope !== "core") err(`resets[${i}].scope`, "must be top or core");
		if (!isStr(r.port)) err(`resets[${i}].port`, "must be a nonempty string");
	});
	list("rates").forEach((r, i) => {
		if (!isObj(r)) return err(`rates[${i}]`, "must be an object");
		if (!isStr(r.name)) err(`rates[${i}].name`, "must be a nonempty string");
		if (!isPosInt(r.divider)) err(`rates[${i}].divider`, "must be an integer >= 1");
		if (!isStr(r.clock)) err(`rates[${i}].clock`, "must name a clock");
		if (!isObj(r.every) || !isNum(r.every.value) || !(r.every.unit === "s" || r.every.unit === "ms" || r.every.unit === "us" || r.every.unit === "ns")) err(`rates[${i}].every`, "must be {value, unit} with unit s, ms, us or ns");
	});
	const ids = new Set<string>();
	list("requirements").forEach((r, i) => {
		const at = `requirements[${i}]`;
		if (!isObj(r)) return err(at, "must be an object");
		for (const k of ["section", "title", "statement"]) if (!isStr(r[k])) err(`${at}.${k}`, "must be a nonempty string");
		if (!REQUIREMENT_KINDS.includes(r.kind as RequirementKind)) err(`${at}.kind`, `must be one of ${REQUIREMENT_KINDS.join(", ")}`);
		if (r.mandatory !== undefined && typeof r.mandatory !== "boolean") err(`${at}.mandatory`, "must be a boolean");
		if (r.width !== undefined && !isPosInt(r.width)) err(`${at}.width`, "must be an integer >= 1");
		if (r.quantity !== undefined && (!isObj(r.quantity) || !isNum(r.quantity.value) || !isStr(r.quantity.unit))) err(`${at}.quantity`, "must be {value, unit}");
		const a = r.acceptance;
		if (!isObj(a)) err(`${at}.acceptance`, "is required: {\"gate\": <required gate>} or {\"check\": <declared check>}");
		else if (isStr(a.gate) === isStr(a.check)) err(`${at}.acceptance`, "must have exactly one of gate or check");
		else if (isStr(a.gate) && !requiredGates.includes(a.gate)) err(`${at}.acceptance.gate`, `${a.gate} is not a required gate (${requiredGates.join(", ")})`);
		else if (isStr(a.check) && !checkNames.has(a.check)) err(`${at}.acceptance.check`, `${a.check} is not declared in checks`);
		if (isStr(r.section) && isStr(r.title)) {
			const id = isStr(r.id) ? r.id : deriveId(r.section, r.title);
			if (!/^[A-Z0-9][A-Z0-9.-]*$/.test(id)) err(`${at}.id`, `${id} must be uppercase letters, digits, dots and dashes`);
			if (ids.has(id)) err(`${at}`, `duplicate requirement ID ${id}`);
			ids.add(id);
		}
	});
	if (Array.isArray(raw.requirements) && raw.requirements.length === 0) err("requirements", "must not be empty");
	return errors;
}

export function normalizeRequirements(doc: RequirementsDoc): NormalizedRequirement[] {
	return doc.requirements.map(r => {
		const id = r.id ?? deriveId(r.section, r.title);
		const mandatory = r.mandatory ?? true;
		return { ...r, id, mandatory, contentHash: sha256(canonicalJson({ ...r, id, mandatory })).slice(0, 12) };
	});
}

/** Hash of the whole structured block, independent of key order, requirement order and surrounding prose. */
export function requirementsHash(doc: RequirementsDoc): string {
	const reqs = normalizeRequirements(doc).sort((a, b) => a.id < b.id ? -1 : 1);
	const { requirements: _omit, ...rest } = doc;
	return sha256(canonicalJson({ ...rest, requirements: reqs.map(({ contentHash: _h, ...r }) => r) }));
}

export function extractRequirementsBlock(markdown: string): string | undefined {
	const matches = [...markdown.matchAll(FENCE)];
	if (matches.length === 0) return undefined;
	if (matches.length > 1) throw new Error("More than one `requirements` block.");
	return matches[0]![1]!;
}

export function parseRequirements(markdown: string, requiredGates: string[]): ParseResult {
	let body: string | undefined;
	try { body = extractRequirementsBlock(markdown); }
	catch (e) { return { status: "invalid", errors: [{ path: "$", message: (e as Error).message }] }; }
	if (body === undefined) {
		return { status: "needs_structuring", message: "The specification has no fenced `requirements` block. Structure it before design generation; nothing is inferred from prose." };
	}
	let raw: unknown;
	try { raw = JSON.parse(body); }
	catch (e) { return { status: "invalid", errors: [{ path: "$", message: `requirements block is not valid JSON: ${(e as Error).message}` }] }; }
	const errors = validateRequirementsDoc(raw, requiredGates);
	if (errors.length) return { status: "invalid", errors };
	const doc = raw as RequirementsDoc;
	return { status: "parsed", doc, requirements: normalizeRequirements(doc), requirementsHash: requirementsHash(doc) };
}

export function acceptanceLabel(a: Acceptance): string {
	return "gate" in a ? `gate:${a.gate}` : `check:${a.check}`;
}

/** Plain-text table for the CLI and for the app's requirements view. */
export function renderRequirementTable(parsed: ParsedRequirements): string {
	const rows = [["ID", "Kind", "Req", "Acceptance", "Behaviour"], ...parsed.requirements.map(r => [r.id, r.kind, r.mandatory ? "must" : "may", acceptanceLabel(r.acceptance), r.statement])];
	const widths = rows[0]!.map((_, c) => c === 4 ? 0 : Math.max(...rows.map(r => r[c]!.length)));
	return rows.map(r => r.map((cell, c) => widths[c] ? cell.padEnd(widths[c]!) : cell).join("  ")).join("\n");
}
