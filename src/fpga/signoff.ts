// One signoff decision shared by chat vivado_report and the factory gates.
// Statuses: executed (the stage ran, nothing was judged), unverified (some required evidence is missing or unreadable),
// failed (evidence shows a violation), signed-off (every required gate has proof). A finished implementation alone is never signed-off.
import { evaluateGate, parseDrc, parseRouteStatus, parseTimingSummary, parseUtilization, type BuildSpec, type GateContext } from "../autonomous/impl-gates.ts";

export type SignoffStatus = "executed" | "unverified" | "failed" | "signed-off";

export interface SignoffInput {
	/** Implementation-only checks do not claim delivery of a bitstream. Defaults to true. */
	requireBitstream?: boolean;
	/** The requested implementation stage finished. */
	implCompleted: boolean;
	wns?: number;
	whs?: number;
	unrouted?: number;
	routingErrors?: number;
	/** Raw drc.rpt text; undefined when the report is absent. */
	drcText?: string;
	/** Used counts by resource key (lut, ff, bram, dsp). */
	utilization?: Record<string, number>;
	/** Resources that must have a row: lut and ff always, bram or dsp when a limit is declared. */
	requiredResources?: string[];
	/** The bitstream belongs to this build and is non-empty. */
	bitstreamFresh?: boolean;
}

export interface SignoffResult { status: SignoffStatus; failed: string[]; unverified: string[] }

export interface TimingVerdict { status: "pass" | "fail" | "unverified"; failed: string[]; missing: ("WNS" | "WHS")[] }

/**
 * The one setup/hold decision (REL2-QA11). A pass needs finite WNS and WHS, both >= 0.
 * Any measured negative slack fails, even when the other value is missing; a missing value is unverified.
 */
export function timingVerdict(wns: number | undefined | null, whs: number | undefined | null): TimingVerdict {
	const finite = (v: number | undefined | null): v is number => typeof v === "number" && Number.isFinite(v);
	const failed: string[] = [];
	if (finite(wns) && wns < 0) failed.push(`setup timing fails: WNS ${wns} ns`);
	if (finite(whs) && whs < 0) failed.push(`hold timing fails: WHS ${whs} ns`);
	const missing = [...(finite(wns) ? [] : ["WNS" as const]), ...(finite(whs) ? [] : ["WHS" as const])];
	return { status: failed.length ? "fail" : missing.length ? "unverified" : "pass", failed, missing };
}

export function signoff(i: SignoffInput): SignoffResult {
	const failed: string[] = [], unverified: string[] = [];
	if (!i.implCompleted) unverified.push("the implementation stage did not complete");
	const timing = timingVerdict(i.wns, i.whs);
	failed.push(...timing.failed);
	if (timing.missing.length) unverified.push("no WNS/WHS values, so timing is not judged");
	if (i.unrouted === undefined || i.routingErrors === undefined) unverified.push("no routing net counts, so routing completeness is not judged");
	else {
		if (i.unrouted > 0) failed.push(`routing incomplete: ${i.unrouted} unrouted net(s)`);
		if (i.routingErrors > 0) failed.push(`routing errors on ${i.routingErrors} net(s)`);
	}
	if (i.drcText === undefined) unverified.push("no DRC report");
	else {
		const d = parseDrc(i.drcText);
		if (d.unverified) unverified.push(`DRC report is unverified: ${d.unverified}`);
		else if (d.errors.length) failed.push(`DRC errors: ${d.errors.map((e) => e.id).join(", ")}`);
	}
	const util = i.utilization ?? {};
	for (const k of i.requiredResources ?? ["lut", "ff"]) if (util[k] === undefined) unverified.push(`no ${k.toUpperCase()} utilization row`);
	if (i.requireBitstream !== false && i.bitstreamFresh !== true) unverified.push("no fresh bitstream for this build");
	const judged = i.wns !== undefined || i.unrouted !== undefined || i.drcText !== undefined || i.utilization !== undefined || i.bitstreamFresh !== undefined;
	const status: SignoffStatus = failed.length ? "failed" : !judged ? "executed" : unverified.length ? "unverified" : "signed-off";
	return { status, failed, unverified };
}

/** Chat-side entry: the report texts vivado_report read (any may be absent). */
export function signoffFromReports(r: { implCompleted: boolean; timing?: string; route?: string; drc?: string; utilization?: string; bitstreamFresh?: boolean; requiredResources?: string[]; requireBitstream?: boolean }): SignoffResult {
	const t = r.timing === undefined ? undefined : parseTimingSummary(r.timing);
	const route = r.route === undefined ? undefined : parseRouteStatus(r.route);
	return signoff({
		implCompleted: r.implCompleted, wns: t?.wns, whs: t?.whs, unrouted: route?.unrouted, routingErrors: route?.routingErrors,
		drcText: r.drc, utilization: r.utilization === undefined ? undefined : parseUtilization(r.utilization),
		requiredResources: r.requiredResources, bitstreamFresh: r.bitstreamFresh, requireBitstream: r.requireBitstream,
	});
}

/** Factory-side entry: all four build gates must pass AND the shared signoff must hold for the same reports. */
export function signoffFromGates(spec: BuildSpec, ctx: GateContext): SignoffResult {
	const gates = (["synth", "impl", "timing", "bitstream"] as const).map((g) => ({ g, v: evaluateGate(g, ctx) }));
	const bad = gates.filter((x) => !x.v.ok);
	const declared = Object.keys({ ...spec.resourceLimits, ...spec.budget }).filter((k) => k === "bram" || k === "dsp");
	const s = signoffFromReports({
		implCompleted: gates.find((x) => x.g === "impl")!.v.ok, timing: ctx.reports["timing_summary.rpt"], route: ctx.reports["route_status.rpt"],
		drc: ctx.reports["drc.rpt"], utilization: ctx.reports["utilization.rpt"], bitstreamFresh: gates.find((x) => x.g === "bitstream")!.v.ok,
		requiredResources: ["lut", "ff", ...declared],
	});
	for (const x of bad) for (const p of x.v.problems) ((x.v.unverified ?? []).includes(p) ? s.unverified : s.failed).push(`${x.g} gate: ${p}`);
	if (s.failed.length) s.status = "failed";
	else if (s.unverified.length && s.status === "signed-off") s.status = "unverified";
	return s;
}
