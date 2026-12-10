import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { checksHash } from "./checks.ts";
import { sha256, takeInventory, type ChecksRecord } from "./clean-start.ts";
import { runGates, isBuildGate, type GateRecord, type RunGatesOptions } from "./gates.ts";
import { parseTimingSummary, parseUtilization, type BuildSpec } from "./impl-gates.mjs";
import { DELIVERED_ROLES, GATE_RESULTS_FILE, verifyPackage, type GateResultsFile, type PackageProblem } from "./package.ts";

/**
 * A6 clean rebuild. In a fresh folder, copy only the package's delivered sources, constraints, scripts and public tests (never the
 * original run's reports, logs, bitstream or build folder), re-verify the freeze, rerun every gate through the frozen drivers and
 * compare with what the original run reported. Equality of bitstream bytes is not required: Vivado can write different bytes
 * from identical inputs (header date and time, and routing decisions under multithreading). Both bitstreams must pass the gates
 * and name the same part and top.
 */
export interface BitHeader { design?: string; part?: string; date?: string; time?: string; payloadSha256?: string; payloadBytes?: number }

/** Parse a Xilinx .bit header: fields a (design), b (part), c (date), d (time), e (raw configuration data). */
export function parseBitHeader(buf: Uint8Array): BitHeader {
	const out: BitHeader = {};
	if (buf.length < 16) return out;
	let i = 2 + ((buf[0]! << 8) | buf[1]!); // length-prefixed 0x0ff0 filler
	i += 2; // 0x0001
	const text = (s: number, n: number) => Buffer.from(buf.subarray(s, s + n)).toString("latin1").replace(/\0+$/, "");
	for (let guard = 0; guard < 8 && i < buf.length; guard++) {
		const key = String.fromCharCode(buf[i]!);
		if (key === "e") {
			const len = (buf[i + 1]! * 2 ** 24) + (buf[i + 2]! << 16) + (buf[i + 3]! << 8) + buf[i + 4]!;
			const payload = buf.subarray(i + 5, i + 5 + len);
			out.payloadBytes = len;
			out.payloadSha256 = createHash("sha256").update(payload).digest("hex");
			return out;
		}
		const len = (buf[i + 1]! << 8) | buf[i + 2]!;
		const value = text(i + 3, len);
		if (key === "a") out.design = value; else if (key === "b") out.part = value; else if (key === "c") out.date = value; else if (key === "d") out.time = value; else break;
		i += 3 + len;
	}
	return out;
}

export interface RebuildTolerance { slackNs: number; utilizationRelative: number; utilizationAbsolute: number }
export const DEFAULT_TOLERANCE: RebuildTolerance = { slackNs: 0.1, utilizationRelative: 0.05, utilizationAbsolute: 2 };

export interface Comparison { name: string; ok: boolean; detail: string }
export interface RebuildResult {
	schema: 1;
	rebuildVerified: boolean;
	packageHash: string;
	packageProblems: PackageProblem[];
	dir: string;
	workspace: string;
	copied: string[];
	gates: { gate: string; original: boolean; rebuilt: boolean | null; seconds: number }[];
	comparisons: Comparison[];
	timing: { original: { wns?: number; whs?: number }; rebuilt: { wns?: number; whs?: number } };
	utilization: { original: Record<string, number | undefined>; rebuilt: Record<string, number | undefined> };
	bitstream: { original?: { sha256: string; header: BitHeader }; rebuilt?: { sha256: string; header: BitHeader }; identical: boolean; payloadIdentical: boolean; explanation: string };
	elapsedSec: number;
}

const within = (a: number | undefined, b: number | undefined, tol: number) => a !== undefined && b !== undefined && Math.abs(a - b) <= tol;

async function readText(path: string): Promise<string | undefined> { return existsSync(path) ? readFile(path, "utf8") : undefined; }

/** Rules shared by the unit tests and the report. Pure. */
export function compareBuilds(input: {
	originalTiming: { wns?: number; whs?: number; clocks: { name: string; periodNs: number }[] }; rebuiltTiming: { wns?: number; whs?: number; clocks: { name: string; periodNs: number }[] };
	originalUtil: Record<string, number | undefined>; rebuiltUtil: Record<string, number | undefined>; tolerance?: RebuildTolerance;
}): Comparison[] {
	const tol = input.tolerance ?? DEFAULT_TOLERANCE;
	const out: Comparison[] = [];
	for (const k of ["wns", "whs"] as const) {
		const a = input.originalTiming[k], b = input.rebuiltTiming[k];
		const bothMet = a !== undefined && b !== undefined && a >= 0 && b >= 0;
		const close = within(a, b, tol.slackNs);
		out.push({ name: `timing_${k}`, ok: bothMet || close, detail: `${k.toUpperCase()} original ${a} ns, rebuilt ${b} ns: ${bothMet ? "both meet timing" : close ? `within ${tol.slackNs} ns` : "differ beyond tolerance and not both nonnegative"}.` });
	}
	const clockKey = (c: { name: string; periodNs: number }) => `${c.name}@${c.periodNs}`;
	const ca = input.originalTiming.clocks.map(clockKey).sort().join(","), cb = input.rebuiltTiming.clocks.map(clockKey).sort().join(",");
	out.push({ name: "timing_constraints", ok: ca === cb && ca !== "", detail: ca === cb ? `Same timed clocks: ${ca || "none"}.` : `Timed clocks differ: original ${ca}, rebuilt ${cb}.` });
	for (const k of ["lut", "ff", "bram", "dsp"]) {
		const a = input.originalUtil[k], b = input.rebuiltUtil[k];
		if (a === undefined && b === undefined) continue;
		const ok = a !== undefined && b !== undefined && Math.abs(a - b) <= Math.max(tol.utilizationAbsolute, tol.utilizationRelative * Math.max(a, b));
		out.push({ name: `utilization_${k}`, ok, detail: `${k.toUpperCase()} original ${a}, rebuilt ${b}.` });
	}
	return out;
}

export interface RebuildOptions {
	packageDir: string;
	outDir: string;
	tolerance?: RebuildTolerance;
	vivadoLog?: string;
	/** Test seam, passed to runGates. */
	before?: RunGatesOptions["before"];
}

export async function rebuildPackage(options: RebuildOptions): Promise<RebuildResult> {
	const started = Date.now();
	const out = (partial: Partial<RebuildResult>): RebuildResult => ({
		schema: 1, rebuildVerified: false, packageHash: "", packageProblems: [], dir: options.outDir, workspace: join(options.outDir, "workspace"), copied: [], gates: [], comparisons: [],
		timing: { original: {}, rebuilt: {} }, utilization: { original: {}, rebuilt: {} }, bitstream: { identical: false, payloadIdentical: false, explanation: "not built" }, elapsedSec: 0, ...partial,
	});
	const finish = async (r: RebuildResult) => { r.elapsedSec = Math.round((Date.now() - started) / 1000); if (existsSync(options.outDir)) await writeFile(join(options.outDir, "rebuild-result.json"), JSON.stringify(r, null, "\t") + "\n"); return r; };

	const verified = await verifyPackage(options.packageDir);
	if (verified.problems.length || !verified.manifest) return { ...out({ packageProblems: verified.problems }), elapsedSec: 0 };
	const manifest = verified.manifest;
	if (existsSync(options.outDir) && (await readdir(options.outDir)).length) throw new Error(`Rebuild folder ${options.outDir} is not empty.`);
	const ws = join(options.outDir, "workspace");
	await mkdir(ws, { recursive: true });
	const copied: string[] = [];
	for (const f of manifest.files.filter(f => (DELIVERED_ROLES as string[]).includes(f.role))) {
		await mkdir(dirname(join(ws, f.path)), { recursive: true });
		await copyFile(join(options.packageDir, f.path), join(ws, f.path));
		copied.push(f.path);
	}
	const base = out({ packageHash: manifest.packageHash, copied });
	const problems: PackageProblem[] = [];
	const comparisons: Comparison[] = [];

	// The copied checks must still be the frozen set the package records.
	const provenance = JSON.parse(await readFile(join(options.packageDir, "provenance.json"), "utf8")) as { scaffold?: { checks?: ChecksRecord } };
	const frozen = provenance.scaffold?.checks;
	if (!frozen) comparisons.push({ name: "freeze", ok: false, detail: "provenance.json has no frozen checks record." });
	else {
		const bad: string[] = [];
		for (const f of frozen.files) if (!existsSync(join(ws, f.path)) || sha256(await readFile(join(ws, f.path))) !== f.sha256) bad.push(f.path);
		if (checksHash(frozen.files) !== frozen.hash) bad.push("checks hash");
		const project = JSON.parse(await readFile(join(ws, "project.json"), "utf8")) as { commands: Record<string, { run: string }> };
		for (const r of frozen.replaced) if (project.commands[r.gate]?.run !== r.to) bad.push(`command ${r.gate}`);
		comparisons.push({ name: "freeze", ok: bad.length === 0, detail: bad.length ? `Frozen checks differ in the rebuild copy: ${bad.join(", ")}.` : `Frozen checks intact in the clean copy (${frozen.files.length} files, hash ${frozen.hash.slice(0, 12)}).` });
	}
	if (comparisons.some(c => !c.ok)) return finish({ ...base, comparisons });

	const original = (JSON.parse(await readFile(join(options.packageDir, "evidence", GATE_RESULTS_FILE), "utf8")) as GateResultsFile).gates;
	const records: GateRecord[] = await runGates(ws, { vivadoLog: options.vivadoLog, before: options.before, gates: original.map(g => g.gate) });
	const gates = original.map(o => { const r = records.find(x => x.gate === o.gate); return { gate: o.gate, original: o.passed, rebuilt: r ? r.passed : null, seconds: r?.seconds ?? 0 }; });
	for (const g of gates) comparisons.push({ name: `gate_${g.gate}`, ok: g.original && g.rebuilt === true, detail: `${g.gate}: original ${g.original ? "pass" : "fail"}, rebuilt ${g.rebuilt === null ? "not run" : g.rebuilt ? "pass" : "fail"}.` });
	// Functional results: the simulation and fact-check summary lines must match exactly (same counts, same cycles).
	for (const o of original.filter(g => !isBuildGate(g.gate) && g.gate !== "compile")) {
		const r = records.find(x => x.gate === o.gate);
		const line = (g?: GateRecord) => g?.output.split(/\r?\n/).filter(l => /^(SIM_CHECK|FACT_CHECK)/.test(l)).join("|");
		comparisons.push({ name: `functional_${o.gate}`, ok: !!r && line(o) === line(r) && !!line(o), detail: `${o.gate} summary original "${line(o)}", rebuilt "${line(r) ?? "none"}".` });
	}
	// Same constraints and build inputs as the package.
	const xdc = manifest.files.find(f => f.role === "constraints");
	const build = manifest.files.find(f => f.path === "checks/build.json");
	for (const f of [xdc, build, manifest.files.find(f => f.path === "checks/build.tcl")]) if (f) comparisons.push({ name: `same_${f.path}`, ok: existsSync(join(ws, f.path)) && sha256(await readFile(join(ws, f.path))) === f.sha256, detail: `${f.path} in the rebuild is byte-identical to the package.` });

	const spec = JSON.parse(await readFile(join(ws, "checks/build.json"), "utf8")) as BuildSpec;
	const timingOf = async (dir: string) => parseTimingSummary(await readText(dir) ?? "");
	const utilOf = async (path: string) => parseUtilization(await readText(path) ?? "");
	const origTiming = await timingOf(join(options.packageDir, "evidence/build/timing_summary.rpt"));
	const origUtil = await utilOf(join(options.packageDir, "evidence/build/utilization.rpt"));
	const id = records.find(r => r.buildId)?.buildId;
	const rebTiming = id ? await timingOf(join(ws, spec.buildDir, id, "timing_summary.rpt")) : { clocks: [] as { name: string; periodNs: number }[] };
	const rebUtil = id ? await utilOf(join(ws, spec.buildDir, id, "utilization.rpt")) : {};
	comparisons.push(...compareBuilds({ originalTiming: origTiming, rebuiltTiming: rebTiming, originalUtil: origUtil, rebuiltUtil: rebUtil, tolerance: options.tolerance }));

	// Bitstreams.
	const origBitPath = join(options.packageDir, "evidence/bitstream", `${spec.top}.bit`);
	const rebBitPath = id ? join(ws, spec.buildDir, id, `${spec.top}.bit`) : undefined;
	const bits = async (p?: string) => { if (!p || !existsSync(p)) return undefined; const b = await readFile(p); return { sha256: sha256(b), header: parseBitHeader(b) }; };
	const ob = await bits(origBitPath), rb = await bits(rebBitPath);
	const identical = !!ob && !!rb && ob.sha256 === rb.sha256;
	const payloadIdentical = !!ob?.header.payloadSha256 && ob.header.payloadSha256 === rb?.header.payloadSha256;
	const headerOk = (h?: BitHeader) => !!h && h.part === spec.part && !!h.design?.includes(spec.top);
	comparisons.push({ name: "bitstream_header", ok: headerOk(ob?.header) && headerOk(rb?.header), detail: `Original header part ${ob?.header.part}, rebuilt ${rb?.header.part}; target ${spec.part}, top ${spec.top}.` });
	const explanation = !ob || !rb ? "A bitstream is missing." : identical ? "The two bitstreams are byte-identical."
		: payloadIdentical ? `The configuration data is identical; the files differ only in the header (design string, date ${ob.header.date} ${ob.header.time} versus ${rb.header.date} ${rb.header.time}).`
		: "The configuration data differs. Vivado does not guarantee bit-identical output across runs: multithreaded placement and routing (maxThreads 2) and the build time stamp can change the bytes. Both builds passed every gate, meet timing and name the same part and top, so the difference is recorded and not treated as a failure.";
	const bitstream = { original: ob, rebuilt: rb, identical, payloadIdentical, explanation };
	const verified2 = comparisons.every(c => c.ok) && gates.every(g => g.rebuilt === true) && records.length === original.length;
	return finish({ ...base, rebuildVerified: verified2, packageProblems: problems, gates, comparisons, timing: { original: { wns: origTiming.wns, whs: origTiming.whs }, rebuilt: { wns: rebTiming.wns, whs: rebTiming.whs } }, utilization: { original: origUtil, rebuilt: rebUtil }, bitstream });
}
