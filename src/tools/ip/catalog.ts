import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { catalogDir, findVivadoRoot } from "./discovery.ts";
import { children, component, condition, value } from "./xml.ts";

export { findVivadoRoot };

interface IpEntry {
	name: string;
	vlnv: string;
	displayName: string;
	description: string;
	version: number[];
	filePath: string;
}

interface BusInterface {
	name: string;
	type: string;
	mode: string;
	enabledWhen: string;
	associatedBusif: string;
	ports: string[];
}

interface StandalonePort {
	name: string;
	direction: string;
	enabledWhen: string;
}

interface IpInterfaceData {
	name: string;
	vlnv: string;
	source: string;
	interfaces: BusInterface[];
	standalonePorts: StandalonePort[];
}

const catalogCache = new Map<string, IpEntry[]>();

function missingVivadoMessage(): string {
	return "Vivado install not found. Set \"vivado.root\" in config.json or config.local.json.";
}

function parseVersionTuple(verStr: string): number[] {
	return (verStr.match(/\d+/g) ?? []).map(Number);
}

function compareVersions(a: number[], b: number[]): number {
	const len = Math.max(a.length, b.length);
	for (let i = 0; i < len; i++) {
		const diff = (a[i] ?? 0) - (b[i] ?? 0);
		if (diff !== 0) return diff;
	}
	return 0;
}

function scanCatalog(vivadoRoot: string): IpEntry[] {
	const cached = catalogCache.get(vivadoRoot);
	if (cached) return cached;
	const dir = catalogDir(vivadoRoot);
	const entries: IpEntry[] = [];
	if (!existsSync(dir)) {
		catalogCache.set(vivadoRoot, entries);
		return entries;
	}
	for (const item of readdirSync(dir, { withFileTypes: true })) {
		if (!item.isDirectory()) continue;
		const idx = item.name.lastIndexOf("_v");
		if (idx <= 0) continue;
		const xmlPath = path.join(dir, item.name, "component.xml");
		if (!statSync(xmlPath, { throwIfNoEntry: false })?.isFile()) continue;
		const name = item.name.slice(0, idx);
		const version = parseVersionTuple(item.name.slice(idx + 2));
		try {
			const doc = component(readFileSync(xmlPath, "utf8"), new Set(["vendor", "library", "name", "version", "description", "vendorExtensions"]));
			const vlnv = ["vendor", "library", "name", "version"].map((tag) => value(doc, tag)).join(":");
			const displayName = value(doc, "vendorExtensions", "coreExtensions", "displayName") || value(doc, "displayName");
			const description = value(doc, "description");
			entries.push({ name, vlnv, displayName, description, version, filePath: xmlPath });
		} catch {
			// Skip malformed component.xml files in third-party/custom trees.
		}
	}
	entries.sort((a, b) => a.name.localeCompare(b.name) || compareVersions(a.version, b.version));
	catalogCache.set(vivadoRoot, entries);
	return entries;
}

function findIpPaths(vivadoRoot: string, name: string, version?: string): string[] {
	const dir = catalogDir(vivadoRoot);
	if (!existsSync(dir)) return [];
	const prefix = `${name.toLowerCase()}_v`;
	const matched: { version: number[]; filePath: string }[] = [];
	for (const item of readdirSync(dir, { withFileTypes: true })) {
		if (!item.isDirectory() || !item.name.toLowerCase().startsWith(prefix)) continue;
		const xmlPath = path.join(dir, item.name, "component.xml");
		if (!statSync(xmlPath, { throwIfNoEntry: false })?.isFile()) continue;
		matched.push({ version: parseVersionTuple(item.name.slice(prefix.length)), filePath: xmlPath });
	}
	matched.sort((a, b) => compareVersions(a.version, b.version));
	if (version) {
		const target = parseVersionTuple(version);
		return matched.filter((entry) => compareVersions(entry.version, target) === 0).map((entry) => entry.filePath);
	}
	return matched.map((entry) => entry.filePath);
}

function loadIpInterface(xmlPath: string, name: string): IpInterfaceData {
	const doc = component(readFileSync(xmlPath, "utf8"), new Set(["vendor", "library", "name", "version", "busInterfaces", "model"]));
	const portCond = new Map<string, string>();
	for (const port of children(doc, "model", "ports", "port")) {
		portCond.set(value(port, "name"), condition(port));
	}
	const mapped = new Set<string>();
	const interfaces: BusInterface[] = [];
	for (const bus of children(doc, "busInterfaces", "busInterface")) {
		const busType = children(bus, "busType")[0];
		const mode = ["master", "slave", "mirroredMaster", "mirroredSlave", "monitor"].find((m) => children(bus, m).length > 0) ?? "";
		const params = new Map<string, string>();
		for (const param of children(bus, "parameters", "parameter")) {
			params.set(value(param, "name"), value(param, "value"));
		}
		const ports = children(bus, "portMaps", "portMap").map((m) => value(m, "physicalPort", "name")).filter(Boolean);
		for (const p of ports) mapped.add(p);
		interfaces.push({
			name: value(bus, "name"),
			type: busType?.attrs.name ?? "",
			mode,
			enabledWhen: condition(bus) || (ports.length === 1 ? (portCond.get(ports[0]!) ?? "") : ""),
			associatedBusif: params.get("ASSOCIATED_BUSIF") ?? "",
			ports,
		});
	}
	const standalonePorts: StandalonePort[] = [];
	for (const port of children(doc, "model", "ports", "port")) {
		const portName = value(port, "name");
		if (mapped.has(portName)) continue;
		standalonePorts.push({
			name: portName,
			direction: value(port, "wire", "direction"),
			enabledWhen: condition(port),
		});
	}
	const vlnv = ["vendor", "library", "name", "version"].map((tag) => value(doc, tag)).join(":");
	return { name, vlnv, source: xmlPath, interfaces, standalonePorts };
}

function formatIpInterface(data: IpInterfaceData, trim: boolean, linesPerIp = 40): string {
	// "*_decl" entries are the catalog's declarations for ports the IP makes when configured, not pins of a block.
	const declared = data.interfaces.some((i) => i.name.endsWith("_decl"));
	const interfaces = data.interfaces.filter((i) => !i.name.endsWith("_decl"));
	const lines = [
		`${data.vlnv} (${path.basename(data.source)} in ${path.basename(path.dirname(data.source))})${trim ? " [already in the design; only the interfaces the request names]" : ""}`,
		...(interfaces.length ? ["  interfaces (get_bd_intf_pins):"] : []),
	];
	for (const i of interfaces) {
		const singlePort = i.ports.length === 1 ? i.ports[0]! : "";
		const extra = (["clock", "reset", "interrupt"].includes(i.type) && singlePort ? ` pin ${singlePort}` : "")
			+ (i.associatedBusif ? ` for ${i.associatedBusif}` : "");
		lines.push(`    ${i.name} [${i.type} ${i.mode}]${extra}${i.enabledWhen ? ` only if ${i.enabledWhen}` : ""}`);
	}
	if (data.standalonePorts.length > 0) {
		lines.push("  other pins (get_bd_pins):");
		for (const p of data.standalonePorts) {
			lines.push(`    ${p.name} ${p.direction}${p.enabledWhen ? ` only if ${p.enabledWhen}` : ""}`);
		}
	}
	if (declared) {
		lines.push("  note: this IP makes its pins when it is configured, so the catalog cannot list them. Create and configure it with bd_edit; if a pin name is wrong there, bd_edit lists the block's real pins.");
	}
	if (lines.length > linesPerIp) {
		const omitted = lines.length - linesPerIp;
		return [...lines.slice(0, linesPerIp), `    ... ${omitted} more (use ip_pins or ip_params)`].join("\n");
	}
	return lines.join("\n");
}

export function ipSearch(query: string, root?: string): string {
	const vivadoRoot = findVivadoRoot(root);
	if (!vivadoRoot) return missingVivadoMessage();
	const entries = scanCatalog(vivadoRoot);
	const latest = new Map<string, IpEntry>();
	for (const entry of entries) latest.set(entry.name, entry);
	const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
	const matches: IpEntry[] = [];
	for (const entry of latest.values()) {
		const haystack = `${entry.name} ${entry.displayName} ${entry.description}`.toLowerCase();
		if (terms.every((term) => haystack.includes(term))) matches.push(entry);
		if (matches.length >= 15) break;
	}
	if (matches.length === 0) return `No installed IP matching "${query}".`;
	return matches.map((entry) => `${entry.name}  ${entry.vlnv}${entry.displayName ? `  ${entry.displayName}` : ""}`).join("\n");
}

/** A full VLNV (vendor:library:name:version, as ip_search prints it) stands for its name and version. */
function plainIp(name: string, version?: string): { name: string; version?: string } {
	const vlnv = /^[\w.-]+:[\w.-]+:(\w+)(?::(\d+(?:\.\d+)*))?$/.exec(name.trim());
	return vlnv ? { name: vlnv[1]!, version: version || vlnv[2] } : { name: name.trim(), version };
}
const PLAIN_IP = "Use a plain IP name such as axi_dma, or a full VLNV such as xilinx.com:ip:axi_dma:7.1.";

export function ipPins(rawName: string, rawVersion?: string, root?: string): string {
	const { name, version } = plainIp(rawName, rawVersion);
	if (!/^[A-Za-z0-9_]+$/.test(name)) return PLAIN_IP;
	const vivadoRoot = findVivadoRoot(root);
	if (!vivadoRoot) return missingVivadoMessage();
	const paths = findIpPaths(vivadoRoot, name, version);
	if (paths.length === 0) return `IP "${name}" not found${version ? ` at version ${version}` : ""}.`;
	const data = loadIpInterface(paths[paths.length - 1]!, name);
	return formatIpInterface(data, false);
}

export function ipParams(rawName: string, filter = "", offset = 0, limit = 20, root?: string, ja = false): string {
	const { name } = plainIp(rawName);
	if (!/^[A-Za-z0-9_]+$/.test(name)) return PLAIN_IP;
	const vivadoRoot = findVivadoRoot(root);
	if (!vivadoRoot) return missingVivadoMessage();
	const paths = findIpPaths(vivadoRoot, name);
	if (paths.length === 0) return `IP "${name}" not found.`;
	const doc = component(readFileSync(paths[paths.length - 1]!, "utf8"), new Set(["vendor", "library", "name", "version", "parameters"]));
	const vlnv = ["vendor", "library", "name", "version"].map((tag) => value(doc, tag)).join(":");
	const needle = filter.toLowerCase();
	const params = children(doc, "parameters", "parameter")
		.map((p) => {
			// The catalog's allowed range, when it gives one (C_NUM_MONITOR_SLOTS: 0 to 16).
			const attrs = children(p, "value")[0]?.attrs ?? {};
			const range = attrs.minimum !== undefined && attrs.maximum !== undefined ? ` (${attrs.minimum} to ${attrs.maximum})` : "";
			return { name: value(p, "name"), default: value(p, "value") + range };
		})
		.filter((p) => p.name.toLowerCase().includes(needle));
	const start = Math.max(0, Math.floor(Number.isFinite(offset) ? offset : 0));
	const pageSize = Math.max(1, Math.min(Math.floor(Number.isFinite(limit) ? limit : 20), 50));
	const page = params.slice(start, start + pageSize);
	const lines = [`${vlnv} (${params.length} parameters)`];
	// How a setting is written in a bd_edit list (the NAME = value lines below are not that form).
	if (page[0]) lines.push(ja ? `  bd_edit のリストでは設定を次のように書きます: set <ブロック> ${page[0].name} <値>` : `  In a bd_edit list, write a setting as: set <block> ${page[0].name} <value>`);
	for (const p of page) lines.push(`  ${p.name} = ${p.default}`);
	if (start + pageSize < params.length) {
		lines.push(`  ... next offset ${start + pageSize} of ${params.length}`);
	}
	return lines.join("\n");
}

function ipNamesIn(text: string, known: Set<string>): string[] {
	const found: string[] = [];
	for (const match of text.matchAll(/xilinx\.com:ip:(\w+)|\b([A-Za-z][A-Za-z0-9_]*)\b/g)) {
		const vlnv = match[1];
		const tok = match[2];
		const name = (vlnv ?? tok ?? "").toLowerCase();
		if (known.has(name) && !found.includes(name) && (vlnv || (tok && (tok.includes("_") || tok.length >= 8)))) {
			found.push(name);
		}
	}
	const words = text.match(/[A-Za-z][A-Za-z0-9]*/g) ?? [];
	for (const n of [2, 3]) {
		for (let i = 0; i <= words.length - n; i++) {
			const name = words.slice(i, i + n).join("_").toLowerCase();
			if (known.has(name) && !found.includes(name)) found.push(name);
		}
	}
	return found;
}

export function ipReference(task: string, existing = "", root?: string): string {
	const vivadoRoot = findVivadoRoot(root);
	if (!vivadoRoot) return "";
	const known = new Set(scanCatalog(vivadoRoot).map((entry) => entry.name.toLowerCase()));
	const namedIp = ipNamesIn(task, known);
	const existingIps = new Set(existing ? ipNamesIn(existing, known) : []);
	const candidates = [...new Set([...namedIp, ...existingIps])].slice(0, 8);
	const words = new Set((task.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []).map((w) => w.toLowerCase()));
	const out: string[] = [];
	for (const name of candidates) {
		const verMatch = new RegExp(`\\b${name}[ :_v]+(\\d+)[._](\\d+)\\b`, "i").exec(task);
		let paths = verMatch ? findIpPaths(vivadoRoot, name, `${verMatch[1]}.${verMatch[2]}`) : [];
		if (paths.length === 0) paths = findIpPaths(vivadoRoot, name);
		if (paths.length === 0) continue;
		let data = loadIpInterface(paths[paths.length - 1]!, name);
		const trim = existingIps.has(name);
		if (trim) {
			data = {
				...data,
				interfaces: data.interfaces.filter((i) => words.has(i.name.toLowerCase()) || i.ports.some((p) => words.has(p.toLowerCase()))),
				standalonePorts: data.standalonePorts.filter((p) => words.has(p.name.toLowerCase())),
			};
			if (data.interfaces.length === 0 && data.standalonePorts.length === 0) continue;
		}
		out.push(formatIpInterface(data, trim));
	}
	return out.join("\n\n").slice(0, 9000);
}
