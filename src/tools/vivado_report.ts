// vivado_report: reads the report files that vivado_build wrote and returns a compact table.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import * as path from "node:path";
import { parseClockPeriods, parseCheckTiming, parseDesignTiming, parseDrc, parseWorstPath } from "../fpga/vivado-loop.ts";
import { parseRouteStatus } from "../autonomous/impl-gates.mjs";
import { signoffFromReports } from "../fpga/signoff.ts";
import type { ToolSpec } from "../types.ts";
import { resolveInWorkspace } from "./paths.ts";
import { lastGoodLine, readBuildRecord, type BuildRecord } from "./vivado_build.ts";

const KINDS = ["summary", "utilization", "timing", "clocks", "paths", "power", "drc"] as const;
const MAX_LINES = 60;
const BUILD_ROOT = "runs/vivado_build";
/** Which vivado_build stage writes each file. */
const PRODUCER: Record<string, string> = {
	"post_synth_utilization.rpt": "synth", "post_synth_timing_summary.rpt": "synth", "clocks.rpt": "synth",
	"utilization.rpt": "impl", "timing_summary.rpt": "impl", "route_status.rpt": "impl", "drc.rpt": "impl", "clock_utilization.rpt": "impl",
	"clock_interaction.rpt": "impl", "worst_setup_paths.rpt": "impl", "worst_hold_paths.rpt": "impl", "power.rpt": "impl",
};

type Found = { ok: true; abs: string; rel: string } | { ok: false; text: string };

/** RFSoC board t10: .rpt files outside runs/vivado_build, newest first, from a bounded walk that skips hidden and dependency folders. */
function projectReports(workspace: string, limit = 5): string[] {
	const found: { rel: string; time: number }[] = [];
	let seen = 0;
	const walk = (dir: string, rel: string): void => {
		let entries;
		try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
		for (const e of entries) {
			if (++seen > 20000) return;
			const childRel = rel ? `${rel}/${e.name}` : e.name;
			if (e.isDirectory()) { if (!e.name.startsWith(".") && e.name !== "node_modules" && childRel !== BUILD_ROOT) walk(path.join(dir, e.name), childRel); }
			else if (/\.rpt$/i.test(e.name)) { try { found.push({ rel: childRel, time: statSync(path.join(dir, e.name)).mtimeMs }); } catch { /* gone */ } }
		}
	};
	walk(workspace, "");
	return found.sort((a, b) => b.time - a.time).slice(0, limit).map((r) => r.rel);
}

function projectReportsHint(workspace: string): string {
	const existing = projectReports(workspace);
	return existing.length ? ` Report files already in the project (vivado_report reads only vivado_build's output; read these with read_file): ${existing.join(", ")}.` : "";
}

function pickDir(workspace: string, args: Record<string, string | number>): Found {
	const dirArg = String(args.dir ?? "").trim();
	const top = String(args.top ?? "").trim();
	if (dirArg) {
		const r = resolveInWorkspace(workspace, dirArg);
		if (!r.ok) return r;
		return existsSync(r.abs) && statSync(r.abs).isDirectory() ? r : { ok: false, text: `The folder ${r.rel} does not exist.` };
	}
	if (top) {
		if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(top)) return { ok: false, text: `"${top}" is not a valid module name.` };
		const r = resolveInWorkspace(workspace, `${BUILD_ROOT}/${top}`);
		if (!r.ok) return r;
		return existsSync(r.abs) ? r : { ok: false, text: `No reports for ${top}: ${r.rel} does not exist. Run vivado_build first.` };
	}
	const root = resolveInWorkspace(workspace, BUILD_ROOT);
	if (!root.ok) return root;
	let newest: { name: string; time: number } | undefined;
	try {
		for (const e of readdirSync(root.abs, { withFileTypes: true })) {
			if (!e.isDirectory()) continue;
			const time = statSync(path.join(root.abs, e.name)).mtimeMs;
			if (!newest || time > newest.time) newest = { name: e.name, time };
		}
	} catch { /* none */ }
	if (!newest) {
		return { ok: false, text: `No reports found under ${BUILD_ROOT}/. Run vivado_build first.${projectReportsHint(workspace)}` };
	}
	return resolveInWorkspace(workspace, `${BUILD_ROOT}/${newest.name}`);
}

function readReport(dir: Found & { ok: true }, record: BuildRecord | undefined, ...names: string[]): { text: string; file: string } | { missing: string } {
	for (const n of names) {
		const f = path.join(dir.abs, n);
		if (record ? record.reports.includes(n) && existsSync(f) : existsSync(f)) return { text: readFileSync(f, "utf8"), file: n };
	}
	const n = names[0]!;
	if (record) return { missing: `${dir.rel}/${n} was not produced by the latest build (attempt ${record.attempt}, stage ${record.stage}).` };
	return { missing: `${dir.rel}/${n} is missing; the vivado_build stage ${PRODUCER[n] ?? "impl"} writes it${PRODUCER[n] === "impl" ? " (run stage impl or bitstream)" : ""}.` };
}

const cellsOf = (line: string) => line.split("|").map((c) => c.trim());
const num = (s: string | undefined) => (s !== undefined && /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : undefined);

const UTIL_ROWS: [string, RegExp][] = [
	["LUT", /^(CLB|Slice) LUTs\*?$/], ["LUTRAM", /^LUT as Memory$/], ["FF", /^(CLB|Slice) Registers$/], ["BRAM tiles", /^Block RAM Tile$/],
	["RAMB36", /^RAMB36\/FIFO\*?$/], ["RAMB18", /^RAMB18$/], ["URAM", /^URAM$/], ["DSP", /^DSPs$/], ["IO", /^Bonded IOB$/], ["BUFG", /^BUFG(CE|CTRL)?$/],
];

function utilRows(text: string): { label: string; used: string; avail: string; pct: string }[] {
	const out: { label: string; used: string; avail: string; pct: string }[] = [];
	const seen = new Set<string>();
	for (const line of text.split(/\r?\n/)) {
		if (!line.startsWith("|")) continue;
		const c = cellsOf(line);
		const name = (c[1] ?? "").replace(/\s+/g, " ");
		for (const [label, re] of UTIL_ROWS) {
			if (seen.has(label) || !re.test(name)) continue;
			// "| name | Used | Fixed | [Prohibited |] Available | Util% |"
			const cells = c.slice(1, -1);
			if (cells.length < 4 || num(cells[1]) === undefined) continue;
			seen.add(label);
			out.push({ label, used: cells[1]!, avail: cells[cells.length - 2] ?? "", pct: cells[cells.length - 1] ?? "" });
		}
	}
	return out;
}

function utilText(text: string, file: string): string[] {
	const rows = utilRows(text);
	if (rows.length === 0) return [`No utilization rows found in ${file}.`];
	return [`Utilization (${file}):`, "resource | used | available | util%", ...rows.map((r) => `${r.label} | ${r.used} | ${r.avail} | ${r.pct}`)];
}

function timingBlock(text: string): string[] {
	const t = parseDesignTiming(text);
	if (!t) return ["No Design Timing Summary table found."];
	const lines = text.split(/\r?\n/);
	const head = lines.findIndex((l) => /^\s*WNS\(ns\)\s+TNS\(ns\)/.test(l));
	const cells = lines.slice(head + 1, head + 4).map((r) => r.trim().split(/\s+/)).find((c) => c.length >= 12 && c.every((x) => /^-?\d/.test(x)));
	const out = [
		`Setup: WNS ${t.wns} ns, TNS ${t.tns} ns${cells ? `, failing endpoints ${cells[2]} of ${cells[3]}` : ""}  ${t.wns < 0 ? "FAILED" : "met"}`,
		`Hold: WHS ${t.whs} ns, THS ${t.ths} ns${cells ? `, failing endpoints ${cells[6]} of ${cells[7]}` : ""}  ${t.whs < 0 ? "FAILED" : "met"}`,
	];
	if (cells) out.push(`Pulse width: WPWS ${cells[8]} ns, TPWS ${cells[9]} ns, failing endpoints ${cells[10]} of ${cells[11]}`);
	const check = parseCheckTiming(text);
	const nonzero = Object.entries(check).filter(([, n]) => n > 0).map(([k, n]) => `${k} ${n}`);
	out.push(`Unconstrained / check_timing: ${nonzero.length ? nonzero.join(", ") : Object.keys(check).length ? "none" : "not in this report"}`);
	if (/All user specified timing constraints are met/i.test(text)) out.push("All user specified timing constraints are met.");
	return out;
}

interface Clock { name: string; period: number; wave: string; source: string }
function clockRows(text: string): Clock[] {
	const periods = parseClockPeriods(text);
	const out: Clock[] = [];
	for (const m of text.matchAll(/^(\S+)\s+(\d+(?:\.\d+)?)\s+\{([^}]*)\}\s*(.*)$/gm)) {
		if (periods[m[1]!] === undefined) continue;
		out.push({ name: m[1]!, period: Number(m[2]), wave: m[3]!.trim().replace(/\s+/g, " "), source: (m[4] ?? "").trim() || "-" });
	}
	return out;
}

function clockText(clocks: Clock[]): string[] {
	if (clocks.length === 0) return ["No clocks reported (no clock constraints)."];
	return ["clock | period ns | MHz | waveform | source", ...clocks.map((c) => `${c.name} | ${c.period} | ${(1000 / c.period).toFixed(2)} | {${c.wave}} | ${c.source}`)];
}

const CLASS_RE = /^(Timed( \(unsafe\))?|Partial False Path|No Common [\w ]+|False Path|Asynchronous Groups|Clock Groups|Unconstrained)$/i;
function interactionRows(text: string): string[] {
	const out: string[] = [];
	for (const line of text.split(/\r?\n/)) {
		if (!line.startsWith("|")) continue;
		const c = cellsOf(line);
		const cls = c.find((x) => CLASS_RE.test(x));
		if (!cls || /^Timed$/i.test(cls)) continue;
		out.push(`${c[1]} -> ${c[2]}: ${cls}`);
	}
	return out;
}

/** Rows of the clock interaction table that carry a classification, timed or not. Zero means the table is missing or unrecognized. */
const interactionTableRows = (text: string) => text.split(/\r?\n/).filter((l) => l.startsWith("|") && cellsOf(l).some((x) => CLASS_RE.test(x))).length;

function clockUtil(text: string): string {
	const found: string[] = [];
	const seen = new Set<string>();
	for (const line of text.split(/\r?\n/)) {
		if (!line.startsWith("|")) continue;
		const c = cellsOf(line);
		const name = c[1] ?? "";
		if (seen.has(name) || !/^(BUFG\w*|BUFH\w*|BUFR|BUFIO|MMCM\w*|PLL\w*)$/.test(name) || num(c[2]) === undefined) continue;
		seen.add(name);
		found.push(`${name} ${c[2]}/${c[3]}`);
	}
	return found.join(", ");
}

function pathBlocks(text: string, max: number): { slack: number; start: string; end: string; levels: number; req: string; logic: number; route: number }[] {
	const out = [];
	const parts = text.split(/^(?=Slack \((?:MET|VIOLATED)\))/m).filter((p) => p.startsWith("Slack ("));
	for (const p of parts.slice(0, max)) {
		const ev = parseWorstPath(p);
		if (!ev) continue;
		out.push({ slack: ev.slack, start: ev.start, end: ev.end, levels: ev.logicLevels, req: /^\s*Requirement:\s+(\S+)/m.exec(p)?.[1] ?? "?", logic: ev.logicDelay, route: ev.routeDelay });
	}
	return out;
}

function pathText(title: string, text: string): string[] {
	const paths = pathBlocks(text, 10);
	if (paths.length === 0) return [`${title}: no paths in report.`];
	return [`${title}:`, "slack | source -> destination | levels | requirement | logic/route ns", ...paths.map((p) => `${p.slack} | ${p.start} -> ${p.end} | ${p.levels} | ${p.req} | ${p.logic}/${p.route}`)];
}

function powerText(text: string): string[] {
	const get = (re: RegExp) => { for (const l of text.split(/\r?\n/)) { const c = cellsOf(l); if (c.length > 2 && re.test(c[1]!)) return c[2]!; } return "?"; };
	return [`Total on-chip power: ${get(/^Total On-Chip Power \(W\)$/)} W`, `Dynamic: ${get(/^Dynamic \(W\)$/)} W`, `Device static: ${get(/^Device Static \(W\)$/)} W`, `Junction temperature: ${get(/^Junction Temperature \(C\)$/)} C`];
}

function drcText(text: string): string[] {
	const d = parseDrc(text);
	const rules: string[] = [];
	for (const line of text.split(/\r?\n/)) {
		const c = cellsOf(line);
		if (c.length >= 5 && /^(Error|Critical Warning|Warning)$/.test(c[2]!) && /^\d+$/.test(c[4]!)) rules.push(`${c[1]} (${c[2]}, ${c[4]}): ${c[3]}`);
	}
	if (d.unverified) return [`DRC unverified: ${d.unverified}. Zero errors parsed is not a clean result.`];
	return [`DRC violations: ${d.errors} errors, ${d.criticalWarnings} critical warnings, ${d.warnings} warnings`, ...rules.slice(0, 40)];
}

const routeStatus = (text: string) => {
	const { unrouted, routingErrors } = parseRouteStatus(text);
	return unrouted === undefined ? "route status unknown" : `unrouted nets ${unrouted}${routingErrors !== undefined ? `, nets with routing errors ${routingErrors}` : ""}`;
};

export const vivadoReport: ToolSpec = {
	name: "vivado_report",
	summary: "Read the reports vivado_build wrote and show a compact summary, utilization, timing, clocks, paths, power or DRC table.",
	args: [
		{ name: "kind", type: "string", required: true, help: "summary, utilization, timing, clocks, paths, power or drc" },
		{ name: "dir", type: "string", required: false, help: "folder with the .rpt files, relative to the project folder; default is the newest folder under runs/vivado_build/" },
		{ name: "top", type: "string", required: false, help: "module name; reads runs/vivado_build/<top>" },
	],
	async run(args, ctx) {
		const kind = String(args.kind ?? "").trim().toLowerCase();
		if (!(KINDS as readonly string[]).includes(kind)) return { ok: false, text: `kind must be one of ${KINDS.join(", ")}.` };
		const dir = pickDir(ctx.workspace, args);
		if (!dir.ok) return { ok: false, text: dir.text };
		const record = readBuildRecord(dir.abs);
		// RFSoC board t10: a folder that is not vivado_build output holds the project's own reports under other names.
		const outside = !record && dir.rel !== BUILD_ROOT && !dir.rel.startsWith(`${BUILD_ROOT}/`);
		const fail = (r: { missing: string }) => ({ ok: false, text: r.missing + (outside ? projectReportsHint(ctx.workspace) : "") });
		const lines: string[] = [record
			? `Reading reports from build attempt ${record.attempt} (stage ${record.stage}, ${record.ok ? "OK" : "FAILED"}: ${record.lastStage})`
			: `No build record (build.json) in ${dir.rel}; these files may come from an older attempt.`];
		const finish = () => ({ ok: true, text: lines.slice(0, MAX_LINES).join("\n") });
		if (kind === "utilization") {
			const r = readReport(dir, record, "utilization.rpt", "post_synth_utilization.rpt");
			if ("missing" in r) return fail(r);
			lines.push(...utilText(r.text, r.file));
		} else if (kind === "timing") {
			const r = readReport(dir, record, "timing_summary.rpt", "post_synth_timing_summary.rpt");
			if ("missing" in r) return fail(r);
			lines.push(`Timing (${r.file}):`, ...timingBlock(r.text));
		} else if (kind === "clocks") {
			const r = readReport(dir, record, "clocks.rpt");
			if ("missing" in r) return fail(r);
			lines.push(...clockText(clockRows(r.text)));
			const ci = readReport(dir, record, "clock_interaction.rpt");
			if (!("missing" in ci)) {
				const rows = interactionRows(ci.text);
				const seen = interactionTableRows(ci.text);
				lines.push(rows.length ? `Clock interaction, not fully timed (${rows.length}):` : seen ? "Clock interaction: all crossings timed." : "Clock interaction: table missing or empty, so crossings are unverified (timed paths do not prove CDC safety).", ...rows.slice(0, 15));
			}
			const cu = readReport(dir, record, "clock_utilization.rpt");
			if (!("missing" in cu)) lines.push(`Clock resources: ${clockUtil(cu.text) || "none found"}`);
		} else if (kind === "paths") {
			const s = readReport(dir, record, "worst_setup_paths.rpt");
			if ("missing" in s) return fail(s);
			lines.push(...pathText("Worst setup paths", s.text));
			const h = readReport(dir, record, "worst_hold_paths.rpt");
			if ("missing" in h) lines.push(h.missing); else lines.push(...pathText("Worst hold paths", h.text));
		} else if (kind === "power") {
			const r = readReport(dir, record, "power.rpt");
			if ("missing" in r) return fail(r);
			lines.push(...powerText(r.text));
		} else if (kind === "drc") {
			const r = readReport(dir, record, "drc.rpt");
			if ("missing" in r) return fail(r);
			lines.push(...drcText(r.text));
		} else {
			lines.push(`Summary of ${dir.rel}:`);
			const t = readReport(dir, record, "timing_summary.rpt", "post_synth_timing_summary.rpt");
			if ("missing" in t) lines.push(t.missing); else { const d = parseDesignTiming(t.text); lines.push(d ? `Timing (${t.file}): WNS ${d.wns}, TNS ${d.tns}, WHS ${d.whs}, THS ${d.ths}  ${d.wns < 0 || d.whs < 0 ? "FAILED" : "met"}` : `Timing (${t.file}): no Design Timing Summary table.`); }
			const u = readReport(dir, record, "utilization.rpt", "post_synth_utilization.rpt");
			if ("missing" in u) lines.push(u.missing); else lines.push(`Utilization (${u.file}): ${utilRows(u.text).filter((r) => ["LUT", "FF", "BRAM tiles", "DSP"].includes(r.label)).map((r) => `${r.label} ${r.used}/${r.avail} (${r.pct}%)`).join(", ") || "no rows"}`);
			const c = readReport(dir, record, "clocks.rpt");
			if ("missing" in c) lines.push(c.missing); else { const cl = clockRows(c.text); lines.push(`Clocks: ${cl.length ? cl.map((x) => `${x.name} ${x.period} ns (${(1000 / x.period).toFixed(1)} MHz)`).join(", ") : "none (no clock constraints)"}`); }
			const rs = readReport(dir, record, "route_status.rpt");
			lines.push(`Route: ${"missing" in rs ? "not run (stage synth)" : routeStatus(rs.text)}`);
			let bitFresh = false;
			if (record) {
				const bitSize = record.bitstream ? (() => { try { return statSync(path.join(dir.abs, `${record.top}.bit`)).size; } catch { return 0; } })() : 0;
				const current = record.bitstream && bitSize > 0;
				bitFresh = !!current;
				lines.push(current && record.bitstream ? `Bitstream: ${record.bitstream.path} (attempt ${record.attempt})` : `Bitstream: not written by attempt ${record.attempt}`);
				if (!current) { const lg = lastGoodLine(dir.abs, dir.rel, record.top); if (lg) lines.push(lg); }
			} else {
				const bit = readdirSync(dir.abs).find((f) => f.endsWith(".bit"));
				lines.push(bit ? `Bitstream: ${dir.rel}/${bit} (no build record)` : "Bitstream: not written");
			}
			const text = (n: string) => { const x = readReport(dir, record, n); return "missing" in x ? undefined : x.text; };
			const sg = signoffFromReports({ implCompleted: !!record?.ok && record.stage !== "synth" && text("route_status.rpt") !== undefined, timing: text("timing_summary.rpt"), route: text("route_status.rpt"), drc: text("drc.rpt"), utilization: text("utilization.rpt"), bitstreamFresh: bitFresh });
			lines.push(`Signoff: ${sg.status}${[...sg.failed, ...sg.unverified].length ? ` (${[...sg.failed, ...sg.unverified].join("; ")})` : ""}`);
		}
		return finish();
	},
};
