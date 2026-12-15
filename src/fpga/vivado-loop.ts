import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { VerificationResource } from "../shared/api.ts";
import { parseUtilization } from "./tool-output.ts";
import { drcUnverified } from "../autonomous/impl-gates.mjs";
import { signoffFromReports, type SignoffResult } from "./signoff.ts";
import type { TimingGoals } from "./timing-goals.ts";

/*
 * Closed Vivado loop: baseline synthesis + implementation evidence, failure classification,
 * one bounded change, functional regression BEFORE acceptance, and a baseline comparison.
 * Everything above `runVivadoFlow` is pure so it can be unit tested with report fixtures.
 */

export interface DesignTiming { wns: number; tns: number; whs: number; ths: number }

/** WNS/TNS/WHS/THS from the "Design Timing Summary" table of report_timing_summary. */
export function parseDesignTiming(text: string): DesignTiming | undefined {
	const lines = text.split(/\r?\n/);
	const head = lines.findIndex((l) => /^\s*WNS\(ns\)\s+TNS\(ns\)/.test(l));
	if (head < 0) return undefined;
	for (const row of lines.slice(head + 1, head + 4)) {
		const cells = row.trim().split(/\s+/);
		if (cells.length < 8 || !cells.slice(0, 8).every((c) => /^-?\d+(?:\.\d+)?$/.test(c))) continue;
		const [wns, tns, , , whs, ths] = cells.map(Number) as [number, number, number, number, number, number];
		return { wns, tns, whs, ths };
	}
	return undefined;
}

export interface PathEvidence {
	slack: number;
	start: string;
	end: string;
	startClock: string;
	endClock: string;
	logicLevels: number;
	maxFanout: number;
	logicDelay: number;
	routeDelay: number;
}

/** First (worst) path of a report_timing report. */
export function parseWorstPath(text: string): PathEvidence | undefined {
	const slack = /^Slack \((?:MET|VIOLATED)\)\s*:\s*(-?\d+(?:\.\d+)?)ns/m.exec(text);
	if (!slack) return undefined;
	const start = /^\s*Source:\s+(\S+)/m.exec(text)?.[1] ?? "";
	const end = /^\s*Destination:\s+(\S+)/m.exec(text)?.[1] ?? "";
	const clocks = [...text.matchAll(/clocked by (\S+)/g)].map((m) => m[1]!);
	const levels = /Logic Levels:\s+(\d+)/.exec(text);
	const delay = /Data Path Delay:\s+[\d.]+ns\s+\(logic (-?[\d.]+)ns \([^)]*\)\s+route (-?[\d.]+)ns/.exec(text);
	const firstPath = text.slice(slack.index, text.indexOf("Slack (", slack.index + 1) < 0 ? undefined : text.indexOf("Slack (", slack.index + 1));
	const fanouts = [...firstPath.matchAll(/net \(fo=(\d+), routed\)/g)].map((m) => Number(m[1]));
	return {
		slack: Number(slack[1]),
		start,
		end,
		startClock: clocks[0] ?? "",
		endClock: clocks[1] ?? clocks[0] ?? "",
		logicLevels: levels ? Number(levels[1]) : 0,
		maxFanout: fanouts.length ? Math.max(...fanouts) : 0,
		logicDelay: delay ? Number(delay[1]) : 0,
		routeDelay: delay ? Number(delay[2]) : 0,
	};
}

/** DRC rule rows by severity from report_drc. */
export function parseDrc(text: string): { errors: number; criticalWarnings: number; warnings: number; rules: string[]; unverified?: string } {
	const out: { errors: number; criticalWarnings: number; warnings: number; rules: string[]; unverified?: string } = { errors: 0, criticalWarnings: 0, warnings: 0, rules: [] };
	const unverified = drcUnverified(text);
	if (unverified) out.unverified = unverified;
	for (const line of text.split(/\r?\n/)) {
		const cells = line.split("|").map((c) => c.trim());
		if (cells.length < 5 || !/^\d+$/.test(cells[4]!)) continue;
		const count = Number(cells[4]);
		if (cells[2] === "Error") out.errors += count;
		else if (cells[2] === "Critical Warning") out.criticalWarnings += count;
		else if (cells[2] === "Warning") out.warnings += count;
		else continue;
		if (cells[2] === "Error") out.rules.push(cells[1]!);
	}
	return out;
}

/** Clock name -> period (ns) from report_clocks. */
export function parseClockPeriods(text: string): Record<string, number> {
	const out: Record<string, number> = {};
	for (const m of text.matchAll(/^(\S+)\s+(\d+(?:\.\d+)?)\s+\{[^}]*\}/gm)) out[m[1]!] = Number(m[2]);
	return out;
}

/** Counts per section of check_timing; sections with a non-zero count are the interesting ones. */
export function parseCheckTiming(text: string): Record<string, number> {
	const out: Record<string, number> = {};
	for (const m of text.matchAll(/^\d+\.\s+checking (\w+) \((\d+)\)/gm)) out[m[1]!] = Number(m[2]);
	return out;
}

export type FlowState = "complete" | "failed" | "timeout" | "interrupted";
export type Resources = Partial<Record<VerificationResource, number>>;

export interface FlowEvidence {
	signoff?: SignoffResult;
	state: FlowState;
	stage: "synth" | "impl";
	timing?: DesignTiming;
	path?: PathEvidence;
	resources?: Resources;
	drcErrors?: number;
	/** Why drc.rpt cannot be read as clean (empty, truncated, no violation table). drcErrors is then not a measurement. */
	drcUnverified?: string;
	clocks?: Record<string, number>;
	checkTiming?: Record<string, number>;
	/** CRITICAL WARNING / ERROR lines from the log, first few only. */
	logIssues: string[];
	logPath?: string;
	seconds?: number;
}

export type FailureClass = "none" | "logic-depth" | "fanout" | "routing" | "clock-reset" | "constraint" | "tool-setup";

export interface Classification { failure: FailureClass; reason: string }

/** Classify from report evidence only; "tool-setup" when the evidence is missing. */
export function classifyFailure(ev: FlowEvidence, targetClockNs?: number): Classification {
	if (ev.state !== "complete") return { failure: "tool-setup", reason: `Vivado run ${ev.state}${ev.logIssues[0] ? `: ${ev.logIssues[0]}` : ""}` };
	if (!ev.timing) return { failure: "tool-setup", reason: ev.logIssues[0] ?? "no timing summary produced" };
	const noClock = ev.checkTiming?.no_clock ?? 0;
	const unconstrained = ev.checkTiming?.unconstrained_internal_endpoints ?? 0;
	const periods = Object.values(ev.clocks ?? {});
	if (noClock > 0 || unconstrained > 0 || (ev.clocks && periods.length === 0)) {
		return { failure: "constraint", reason: `${noClock} registers without a clock, ${unconstrained} unconstrained endpoints` };
	}
	if (targetClockNs !== undefined && periods.some((p) => p > targetClockNs + 1e-6)) {
		return { failure: "constraint", reason: `clock period ${Math.max(...periods)} ns exceeds the ${targetClockNs} ns target` };
	}
	if (ev.drcUnverified) return { failure: "tool-setup", reason: `DRC report unverified: ${ev.drcUnverified}` };
	if (ev.drcErrors) return { failure: "tool-setup", reason: `${ev.drcErrors} DRC error(s)` };
	if (ev.timing.wns >= 0 && ev.timing.whs >= 0) return { failure: "none", reason: `timing met (WNS ${ev.timing.wns} ns)` };
	const p = ev.path;
	if (!p) return { failure: "tool-setup", reason: "timing fails but no critical path was reported" };
	if (p.startClock && p.endClock && p.startClock !== p.endClock) return { failure: "clock-reset", reason: `critical path crosses ${p.startClock} -> ${p.endClock}` };
	const total = p.logicDelay + p.routeDelay || 1;
	if (p.maxFanout >= 64 && p.routeDelay / total >= 0.5) return { failure: "fanout", reason: `net with fanout ${p.maxFanout}, route ${(100 * p.routeDelay / total).toFixed(0)}% of the path` };
	if (p.routeDelay / total >= 0.6 && p.logicLevels <= 3) return { failure: "routing", reason: `${p.logicLevels} logic levels but route is ${(100 * p.routeDelay / total).toFixed(0)}% of the path` };
	return { failure: "logic-depth", reason: `${p.logicLevels} logic levels, logic ${(100 * p.logicDelay / total).toFixed(0)}% of the path` };
}

export interface Range { min?: number; max?: number }
export interface LoopPolicy {
	targetClockNs?: number;
	/** Allowed output latency in clock cycles. */
	latency: { min: number; max: number };
	/** Without permission the candidate latency must equal the baseline latency. */
	allowLatencyChange: boolean;
	budget?: Partial<Record<VerificationResource, Range>>;
	/** Files the single bounded change may touch. */
	allowedFiles?: string[];
	maxChangedFiles?: number;
	/** Implementation repeats (different placer directives) used to flag noisy conclusions. */
	implRuns?: number;
}

/** Project goals (project.json timingGoals) become the loop policy. */
export function policyFromGoals(goals: TimingGoals): LoopPolicy {
	return {
		targetClockNs: Math.min(...goals.clocks.map((c) => c.periodNs)),
		latency: goals.latency,
		allowLatencyChange: goals.allowLatencyChange,
		...(Object.keys(goals.resources).length ? { budget: goals.resources } : {}),
		...(goals.implRuns > 1 ? { implRuns: goals.implRuns } : {}),
	};
}

export interface Measurement {
	regression: "pass" | "fail" | "not_run";
	latency?: number;
	flow: FlowEvidence;
}

export interface Decision {
	accepted: boolean;
	meetsTiming: boolean;
	/** "PASS" only when accepted and timing is met; otherwise explicit "NOT PASS". */
	verdict: "PASS" | "NOT PASS";
	reasons: string[];
	deltas: Partial<Record<VerificationResource | "wns" | "tns" | "latency", number>>;
	/** Present when the implementation was repeated; noisy conclusions must not be trusted blindly. */
	noise?: NoiseAssessment;
}

export interface NoiseAssessment { noisy: boolean; runs: number; reasons: string[]; baselineWns: number[]; candidateWns: number[] }

const sign = (n: number) => (n >= 0 ? 1 : -1);

/** Flag a conclusion as noisy when WNS sign or the improvement direction differs between repeated implementations. */
export function assessNoise(base: FlowEvidence[], cand: FlowEvidence[]): NoiseAssessment {
	const wns = (runs: FlowEvidence[]) => runs.map((r) => (r.state === "complete" ? r.timing?.wns : undefined));
	const b = wns(base), c = wns(cand);
	const reasons: string[] = [];
	const runs = Math.max(b.length, c.length);
	if (runs > 1) {
		for (const [name, list] of [["baseline", b], ["candidate", c]] as const) {
			const known = list.filter((v): v is number => v !== undefined);
			if (known.length < list.length) reasons.push(`${list.length - known.length} ${name} run(s) produced no timing`);
			if (known.some((v) => v >= 0) && known.some((v) => v < 0)) reasons.push(`${name} WNS changes sign across runs (${known.join(", ")})`);
		}
		const deltas = c.map((v, i) => (v !== undefined && b[i] !== undefined ? round(v - b[i]!) : undefined)).filter((v): v is number => v !== undefined);
		if (deltas.some((d) => d > 0) && deltas.some((d) => d < 0)) reasons.push(`improvement direction differs across runs (${deltas.map((d) => (d > 0 ? "+" : "") + d).join(", ")} ns)`);
		else if (deltas.length > 1 && deltas.every((d) => d !== 0) && new Set(deltas.map(sign)).size > 1) reasons.push("improvement direction differs across runs");
	}
	return { noisy: reasons.length > 0, runs, reasons, baselineWns: b.filter((v): v is number => v !== undefined), candidateWns: c.filter((v): v is number => v !== undefined) };
}

/** Pick one run to represent several: the best baseline (never overstate gains) or the worst candidate. */
export function pickRun(runs: FlowEvidence[], which: "best" | "worst"): FlowEvidence {
	const bad = runs.find((r) => r.state !== "complete" || !r.timing);
	if (bad) return bad;
	return runs.reduce((a, r) => ((which === "best" ? r.timing!.wns > a.timing!.wns : r.timing!.wns < a.timing!.wns) ? r : a));
}

const round = (n: number) => Math.round(n * 1000) / 1000;

export function computeDeltas(base: Measurement | undefined, cand: Measurement): Decision["deltas"] {
	const out: Decision["deltas"] = {};
	if (!base) return out;
	if (base.flow.timing && cand.flow.timing) {
		out.wns = round(cand.flow.timing.wns - base.flow.timing.wns);
		out.tns = round(cand.flow.timing.tns - base.flow.timing.tns);
	}
	for (const key of ["lut", "ff", "bram", "uram", "dsp"] as const) {
		const a = base.flow.resources?.[key], b = cand.flow.resources?.[key];
		if (a !== undefined && b !== undefined) out[key] = round(b - a);
	}
	if (base.latency !== undefined && cand.latency !== undefined) out.latency = cand.latency - base.latency;
	return out;
}

/** Accept or reject a candidate. With no baseline only absolute checks apply (held-out scoring). */
export function decide(base: Measurement | undefined, cand: Measurement, policy: LoopPolicy, changedFiles: string[] = []): Decision {
	const reasons: string[] = [];
	const deltas = computeDeltas(base, cand);
	if (cand.flow.state !== "complete") reasons.push(`Vivado run ${cand.flow.state}; logs kept${cand.flow.logPath ? ` at ${cand.flow.logPath}` : ""}`);
	if (cand.regression === "fail") reasons.push("functional regression failed");
	else if (cand.regression === "not_run") reasons.push("functional regression not run");
	const timing = cand.flow.state === "complete" ? cand.flow.timing : undefined;
	if (cand.flow.state === "complete" && !timing) reasons.push("no timing summary in the Vivado reports");
	const clocks = Object.values(cand.flow.clocks ?? {});
	if (policy.targetClockNs !== undefined && timing) {
		if (clocks.length === 0) reasons.push("no clock constraint is active");
		else if (clocks.some((p) => p > policy.targetClockNs! + 1e-6)) reasons.push(`clock period ${Math.max(...clocks)} ns is looser than the ${policy.targetClockNs} ns target`);
	}
	if ((cand.flow.checkTiming?.no_clock ?? 0) > 0) reasons.push("registers without a clock");
	if ((cand.flow.checkTiming?.unconstrained_internal_endpoints ?? 0) > 0) reasons.push("unconstrained endpoints");
	if (cand.flow.drcUnverified) reasons.push(`DRC report unverified: ${cand.flow.drcUnverified}`);
	if (cand.flow.drcErrors) reasons.push(`${cand.flow.drcErrors} DRC error(s)`);
	if (cand.latency === undefined) reasons.push("latency was not measured");
	else {
		if (cand.latency < policy.latency.min || cand.latency > policy.latency.max) reasons.push(`latency ${cand.latency} is outside the declared ${policy.latency.min}..${policy.latency.max} cycles`);
		if (base?.latency !== undefined && cand.latency !== base.latency && !policy.allowLatencyChange) reasons.push(`latency changed ${base.latency} -> ${cand.latency} without permission`);
	}
	for (const [key, range] of Object.entries(policy.budget ?? {}) as [VerificationResource, Range][]) {
		const used = cand.flow.resources?.[key];
		if (used === undefined) { if (range.min) reasons.push(`${key} usage unavailable`); continue; }
		if (range.min !== undefined && used < range.min) reasons.push(`${key} ${used} is below the expected ${range.min} (inference lost)`);
		if (range.max !== undefined && used > range.max) reasons.push(`${key} ${used} exceeds the ${range.max} ceiling`);
	}
	if (base) for (const key of ["dsp", "bram", "uram"] as const) {
		const a = base.flow.resources?.[key], b = cand.flow.resources?.[key];
		if (a !== undefined && b !== undefined && a > 0 && b < a && policy.budget?.[key]?.min === undefined) reasons.push(`${key} count dropped ${a} -> ${b} (unintended inference change)`);
	}
	if (changedFiles.length > (policy.maxChangedFiles ?? Infinity)) reasons.push(`${changedFiles.length} files changed, more than the ${policy.maxChangedFiles} allowed`);
	if (policy.allowedFiles) for (const f of changedFiles) if (!policy.allowedFiles.includes(f)) reasons.push(`${f} is outside the allowed change set`);
	const meetsTiming = !!timing && timing.wns >= 0 && timing.whs >= 0;
	if (base?.flow.timing && timing && !meetsTiming && timing.wns <= base.flow.timing.wns && timing.tns <= base.flow.timing.tns) reasons.push("timing did not improve over the baseline");
	if (!meetsTiming && timing) reasons.push(`timing not met (WNS ${timing.wns} ns, WHS ${timing.whs} ns)`);
	const accepted = reasons.filter((r) => !r.startsWith("timing not met")).length === 0;
	return { accepted, meetsTiming, verdict: accepted && meetsTiming ? "PASS" : "NOT PASS", reasons, deltas };
}

/** Placer directives tried in turn when an implementation is repeated; Default is the plain flow. */
export const PLACE_DIRECTIVES = ["Default", "Explore", "ExtraTimingOpt", "AltSpreadLogic_medium", "ExtraNetDelay_low"];

export interface RunSpec { index: number; directive: string }

export interface LoopDeps {
	/** Run synthesis + implementation on the current workspace; `run` selects the placer directive of a repeat. */
	flow: (label: string, run?: RunSpec) => Promise<FlowEvidence>;
	/** Run the functional testbench on the current workspace; latency from the testbench when it measures one. */
	regression: (label: string) => Promise<{ ok: boolean; latency?: number; text: string }>;
}

export interface LoopResult {
	baseline: Measurement;
	classification: Classification;
	candidate?: Measurement;
	decision: Decision;
	changedFiles: string[];
}

export interface Captured { measurement: Measurement; runs: FlowEvidence[] }

async function repeatFlow(deps: LoopDeps, label: string, count: number): Promise<FlowEvidence[]> {
	const runs: FlowEvidence[] = [];
	for (let i = 0; i < Math.max(1, count); i++) {
		runs.push(await deps.flow(label, { index: i, directive: PLACE_DIRECTIVES[i % PLACE_DIRECTIVES.length]! }));
		if (runs.at(-1)!.state !== "complete") break; // a dead run is already a NOT PASS; do not burn more time
	}
	return runs;
}

/** Baseline: regression plus (repeated) implementation; the best run represents it so gains are never overstated. */
export async function captureBaseline(deps: LoopDeps, policy: LoopPolicy): Promise<Captured> {
	const reg = await deps.regression("baseline");
	const runs = await repeatFlow(deps, "baseline", policy.implRuns ?? 1);
	return { measurement: { regression: reg.ok ? "pass" : "fail", latency: reg.latency, flow: pickRun(runs, "best") }, runs };
}

/** Candidate: regression first (Vivado is skipped when function already breaks), then compare with the baseline. */
export async function evaluateCandidate(deps: LoopDeps, policy: LoopPolicy, baseline: Captured, changedFiles: string[]): Promise<{ candidate: Measurement; decision: Decision }> {
	const reg = await deps.regression("candidate");
	if (!reg.ok) {
		const skipped: FlowEvidence = { state: "failed", stage: baseline.measurement.flow.stage, logIssues: ["Vivado skipped: functional regression failed"] };
		const candidate: Measurement = { regression: "fail", latency: reg.latency, flow: skipped };
		return { candidate, decision: { ...decide(baseline.measurement, candidate, policy, changedFiles), accepted: false, verdict: "NOT PASS" } };
	}
	const runs = await repeatFlow(deps, "candidate", policy.implRuns ?? 1);
	const candidate: Measurement = { regression: "pass", latency: reg.latency, flow: pickRun(runs, "worst") };
	const decision = decide(baseline.measurement, candidate, policy, changedFiles);
	return { candidate, decision: runs.length > 1 || baseline.runs.length > 1 ? { ...decision, noise: assessNoise(baseline.runs, runs) } : decision };
}

/**
 * One bounded repair step: baseline evidence, classification, the caller's change, then the
 * regression-gated comparison.
 */
export async function runRepairStep(deps: LoopDeps, policy: LoopPolicy, apply: () => Promise<string[]>): Promise<LoopResult> {
	const baseline = await captureBaseline(deps, policy);
	const classification = classifyFailure(baseline.measurement.flow, policy.targetClockNs);
	const changedFiles = await apply();
	const { candidate, decision } = await evaluateCandidate(deps, policy, baseline, changedFiles);
	return { baseline: baseline.measurement, classification, candidate, decision, changedFiles };
}

const fmt = (n: number | undefined, d = 3) => (n === undefined ? "n/a" : n.toFixed(d).replace(/\.?0+$/, "") || "0");
const signed = (n: number | undefined) => (n === undefined ? "n/a" : `${n > 0 ? "+" : ""}${fmt(n)}`);

/** Final report: absolute values and deltas, never only the latest numbers. */
export function formatLoopReport(result: LoopResult): string {
	const { baseline: b, candidate: c, decision: d } = result;
	const lines = [
		`${d.verdict} (${d.accepted ? "accepted" : "rejected"})`,
		`failure class: ${result.classification.failure} - ${result.classification.reason}`,
		`WNS ${fmt(b.flow.timing?.wns)} -> ${fmt(c?.flow.timing?.wns)} ns (${signed(d.deltas.wns)}), TNS ${fmt(b.flow.timing?.tns)} -> ${fmt(c?.flow.timing?.tns)} (${signed(d.deltas.tns)})`,
		`latency ${b.latency ?? "n/a"} -> ${c?.latency ?? "n/a"} (${signed(d.deltas.latency)})`,
	];
	for (const key of ["lut", "ff", "bram", "uram", "dsp"] as const) {
		if (b.flow.resources?.[key] === undefined && c?.flow.resources?.[key] === undefined) continue;
		lines.push(`${key.toUpperCase()} ${fmt(b.flow.resources?.[key])} -> ${fmt(c?.flow.resources?.[key])} (${signed(d.deltas[key])})`);
	}
	if (d.noise) lines.push(d.noise.noisy ? `NOISY over ${d.noise.runs} implementation runs: ${d.noise.reasons.join("; ")}` : `stable over ${d.noise.runs} implementation runs (WNS ${d.noise.baselineWns.join(", ")} -> ${d.noise.candidateWns.join(", ")})`);
	for (const reason of d.reasons) lines.push(`- ${reason}`);
	return lines.join("\n");
}

/* ------------------------------ Vivado process ------------------------------ */

export function findVivado(env: NodeJS.ProcessEnv = process.env): string | undefined {
	if (env.VIVADO_BIN && existsSync(env.VIVADO_BIN)) return env.VIVADO_BIN;
	const exe = process.platform === "win32" ? "vivado.bat" : "vivado";
	for (const dir of (env.PATH ?? "").split(path.delimiter)) if (dir && existsSync(path.join(dir, exe))) return path.join(dir, exe);
	const roots = process.platform === "win32" ? ["C:/AMDDesignTools", "C:/Xilinx", "D:/Xilinx"] : ["/opt/Xilinx", "/tools/Xilinx"];
	for (const root of roots) {
		const entries = existsSync(root) ? readdirSync(root).sort().reverse() : [];
		for (const name of entries) for (const sub of ["Vivado/bin", `Vivado/${name}/bin`]) {
			const candidate = path.join(root, name, sub, exe);
			if (existsSync(candidate)) return candidate;
		}
	}
	return undefined;
}

export interface FlowOptions {
	vivado?: string;
	/** Build directory; reports and logs stay here after the run. */
	dir: string;
	part: string;
	top: string;
	/** Absolute HDL paths. */
	files: string[];
	xdc?: string;
	/** "synth" stops after synthesis. */
	stage?: "synth" | "impl";
	/** place_design directive for repeated, noise-checking implementations. */
	placeDirective?: string;
	timeoutMs?: number;
	signal?: AbortSignal;
}

const tclPath = (p: string) => p.replaceAll("\\", "/");

export function flowTcl(o: FlowOptions): string {
	const lines = [
		...o.files.map((f) => `read_verilog -sv {${tclPath(f)}}`),
		...(o.xdc ? [`read_xdc {${tclPath(o.xdc)}}`] : []),
		`synth_design -top ${o.top} -part ${o.part} -mode out_of_context`,
		"report_timing_summary -file synth_timing.rpt",
		"report_utilization -file synth_util.rpt",
	];
	if ((o.stage ?? "impl") === "impl") lines.push(
		"opt_design", o.placeDirective && /^\w+$/.test(o.placeDirective) && o.placeDirective !== "Default" ? `place_design -directive ${o.placeDirective}` : "place_design", "route_design",
		"report_timing_summary -file impl_timing.rpt",
		"report_utilization -file impl_util.rpt",
		"report_drc -file drc.rpt",
		"report_route_status -file route_status.rpt",
		"report_clocks -file clocks.rpt",
		"report_timing -sort_by slack -max_paths 1 -nworst 1 -file paths.rpt",
		"check_timing -file check_timing.rpt",
	);
	return lines.join("\n") + "\n";
}

const readOr = async (file: string) => readFile(file, "utf8").catch(() => "");

/** Parse whatever reports the run left behind; used for complete and partial runs alike. */
export async function collectEvidence(dir: string, stage: "synth" | "impl", state: FlowState, logPath: string): Promise<FlowEvidence> {
	const prefix = stage === "impl" ? "impl" : "synth";
	const [timingText, util, drc, clocks, paths, check, log] = await Promise.all(
		[`${prefix}_timing.rpt`, `${prefix}_util.rpt`, "drc.rpt", "clocks.rpt", "paths.rpt", "check_timing.rpt"].map((f) => readOr(path.join(dir, f))).concat(readOr(logPath)),
	) as [string, string, string, string, string, string, string];
	const drcPresent = existsSync(path.join(dir, "drc.rpt"));
	const logIssues = log.split(/\r?\n/).filter((l) => /^(?:ERROR|CRITICAL WARNING):/.test(l)).slice(0, 5);
	const checkTiming = check ? parseCheckTiming(check) : parseCheckTiming(timingText);
	const route = await readFile(path.join(dir, "route_status.rpt"), "utf8").catch(() => undefined);
	return {
		state, stage, logIssues, logPath,
		...(stage === "impl" ? { signoff: signoffFromReports({ implCompleted: state === "complete", timing: timingText || undefined, route, drc: drcPresent ? drc : undefined, utilization: util || undefined, requireBitstream: false }) } : {}),
		...(parseDesignTiming(timingText) ? { timing: parseDesignTiming(timingText)! } : {}),
		...(parseWorstPath(paths || timingText) ? { path: parseWorstPath(paths || timingText)! } : {}),
		...(parseUtilization(util) ? { resources: parseUtilization(util)! } : {}),
		...(drcPresent ? { drcErrors: parseDrc(drc).errors, ...(parseDrc(drc).unverified ? { drcUnverified: parseDrc(drc).unverified } : {}) } : {}),
		...(clocks ? { clocks: parseClockPeriods(clocks) } : {}),
		...(Object.keys(checkTiming).length ? { checkTiming } : {}),
	};
}

function killTree(pid: number | undefined) {
	if (!pid) return;
	if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true });
	else try { process.kill(-pid, "SIGKILL"); } catch { /* already gone */ }
}

/**
 * Run synthesis (+ implementation) in `dir`. Logs and partial reports are always kept; a
 * timeout, abort or crash ends in an explicit non-complete state, never a silent pass.
 */
export async function runVivadoFlow(options: FlowOptions): Promise<FlowEvidence> {
	const stage = options.stage ?? "impl";
	await mkdir(options.dir, { recursive: true });
	const logPath = path.join(options.dir, "vivado.log");
	// Reports from an earlier run in this directory must not be mistaken for this run's evidence.
	await Promise.all(["synth_timing.rpt", "synth_util.rpt", "impl_timing.rpt", "impl_util.rpt", "drc.rpt", "clocks.rpt", "paths.rpt", "check_timing.rpt"].map((f) => rm(path.join(options.dir, f), { force: true })));
	const vivado = options.vivado ?? findVivado();
	if (!vivado) return { state: "failed", stage, logIssues: ["Vivado was not found; set VIVADO_BIN or add it to PATH"], logPath };
	await writeFile(path.join(options.dir, "flow.tcl"), flowTcl(options));
	const started = Date.now();
	const args = ["-mode", "batch", "-nojournal", "-log", logPath, "-source", "flow.tcl"];
	// .bat/.cmd launchers need a shell on Windows; hand it one quoted command line instead of an args array.
	const shell = process.platform === "win32" && /\.(?:bat|cmd)$/i.test(vivado);
	const child = shell
		? spawn([`"${vivado}"`, ...args.map((a) => `"${a}"`)].join(" "), { cwd: options.dir, windowsHide: true, shell: true, stdio: "ignore" })
		: spawn(vivado, args, { cwd: options.dir, windowsHide: true, stdio: "ignore", detached: process.platform !== "win32" });
	let state: FlowState = "complete";
	const done = new Promise<number | null>((resolve) => {
		child.on("error", () => { state = "failed"; resolve(null); });
		child.on("exit", (code) => resolve(code));
	});
	const stop = (why: FlowState) => { if (state === "complete") state = why; killTree(child.pid); };
	const timer = options.timeoutMs ? setTimeout(() => stop("timeout"), options.timeoutMs) : undefined;
	const onAbort = () => stop("interrupted");
	if (options.signal?.aborted) onAbort(); else options.signal?.addEventListener("abort", onAbort, { once: true });
	const code = await done;
	clearTimeout(timer);
	options.signal?.removeEventListener("abort", onAbort);
	if (state === "complete" && code !== 0) state = "failed";
	const evidence = await collectEvidence(options.dir, stage, state, logPath);
	// A non-complete run must never look like a pass, whatever reports it left behind.
	return { ...evidence, seconds: (Date.now() - started) / 1000 };
}
