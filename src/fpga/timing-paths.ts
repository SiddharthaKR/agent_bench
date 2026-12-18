import { readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { parseCheckTiming, parseTimingSummary } from "../autonomous/impl-gates.ts";
import { timingVerdict } from "./signoff.ts";

export interface TimingPath {
	slack: number | null;
	start: string;
	end: string;
	startClock: string;
	endClock: string;
	clockPair: string;
}

export interface TimingSnapshot {
	part?: string;
	constraints?: string;
	stage?: string;
	setup: TimingPath[];
	hold: TimingPath[];
	unconstrained: TimingPath[];
}

export interface PathDelta {
	kind: "setup" | "hold";
	path: TimingPath;
	prevSlack?: number;
	delta?: number;
}

export interface TimingComparison {
	compatible: boolean;
	mismatchReason?: string;
	worse: PathDelta[];
	newPaths: PathDelta[];
	unconstrained: TimingPath[];
	worstSetupSlack: number | null;
	worstHoldSlack: number | null;
}

function normalizePath(raw: unknown): TimingPath | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const item = raw as Record<string, unknown>;
	const start = typeof item.start === "string" ? item.start.trim() : "";
	const end = typeof item.end === "string" ? item.end.trim() : "";
	if (!start || !end) return null;
	const startClock = typeof item.startClock === "string" ? item.startClock.trim() : "";
	const endClock = typeof item.endClock === "string" ? item.endClock.trim() : "";
	const clockPair = typeof item.clockPair === "string" && item.clockPair.trim()
		? item.clockPair.trim()
		: `${startClock || "?"} -> ${endClock || "?"}`;
	const slack = typeof item.slack === "number" && Number.isFinite(item.slack) ? item.slack : null;
	return { slack, start, end, startClock, endClock, clockPair };
}

function normalizeList(raw: unknown): TimingPath[] {
	if (!Array.isArray(raw)) return [];
	return raw.map(normalizePath).filter((p): p is TimingPath => p !== null);
}

/** Parse timing_paths.json emitted by the Vivado timing Tcl preset. */
export function parseTimingPathsJson(raw: string): TimingSnapshot {
	const parsed = JSON.parse(raw) as Record<string, unknown>;
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		throw new Error("timing_paths.json must be a JSON object.");
	}
	const setupRaw = normalizeList(parsed.setup);
	const holdRaw = normalizeList(parsed.hold);
	const unconstrained = [
		...normalizeList(parsed.unconstrained),
		...setupRaw.filter((p) => p.slack === null),
		...holdRaw.filter((p) => p.slack === null),
	];
	return {
		...(typeof parsed.part === "string" && parsed.part.trim() ? { part: parsed.part.trim() } : {}),
		...(typeof parsed.constraints === "string" && parsed.constraints.trim() ? { constraints: parsed.constraints.trim() } : {}),
		...(typeof parsed.stage === "string" && parsed.stage.trim() ? { stage: parsed.stage.trim() } : {}),
		setup: setupRaw.filter((p) => p.slack !== null),
		hold: holdRaw.filter((p) => p.slack !== null),
		unconstrained,
	};
}

function pathKey(kind: "setup" | "hold", p: TimingPath): string {
	return `${kind}\0${p.start}\0${p.end}\0${p.clockPair}`;
}

function minSlack(paths: readonly TimingPath[]): number | null {
	let worst: number | null = null;
	for (const p of paths) {
		if (p.slack === null) continue;
		if (worst === null || p.slack < worst) worst = p.slack;
	}
	return worst;
}

/** Compare current timing paths against an optional baseline snapshot. */
export function compareTimingSnapshots(current: TimingSnapshot, baseline?: TimingSnapshot): TimingComparison {
	const worstSetupSlack = minSlack(current.setup);
	const worstHoldSlack = minSlack(current.hold);

	if (baseline) {
		const mismatches: string[] = [];
		for (const field of ["part", "constraints", "stage"] as const) {
			if (current[field] && baseline[field] && current[field] !== baseline[field]) {
				mismatches.push(`${field} (${baseline[field]} -> ${current[field]})`);
			}
		}
		if (mismatches.length > 0) {
			return {
				compatible: false,
				mismatchReason: mismatches.join(", "),
				worse: [],
				newPaths: [],
				unconstrained: current.unconstrained,
				worstSetupSlack,
				worstHoldSlack,
			};
		}
	}

	const baselineMap = new Map<string, number>();
	if (baseline) {
		for (const [kind, list] of [["setup", baseline.setup], ["hold", baseline.hold]] as const) {
			for (const p of list) {
				if (p.slack !== null) baselineMap.set(pathKey(kind, p), p.slack);
			}
		}
	}

	const worse: PathDelta[] = [];
	const newPaths: PathDelta[] = [];
	for (const [kind, list] of [["setup", current.setup], ["hold", current.hold]] as const) {
		for (const path of list) {
			if (path.slack === null || !baseline) continue;
			const prev = baselineMap.get(pathKey(kind, path));
			if (prev === undefined) {
				newPaths.push({ kind, path });
			} else if (path.slack < prev - 1e-6) {
				worse.push({ kind, path, prevSlack: prev, delta: path.slack - prev });
			}
		}
	}

	worse.sort((a, b) => (a.path.slack ?? 0) - (b.path.slack ?? 0));
	newPaths.sort((a, b) => (a.path.slack ?? 0) - (b.path.slack ?? 0));

	return {
		compatible: true,
		worse,
		newPaths,
		unconstrained: current.unconstrained,
		worstSetupSlack,
		worstHoldSlack,
	};
}

function formatPathLine(kind: "setup" | "hold", p: TimingPath, extra = ""): string {
	const slack = p.slack === null ? "unconstrained" : `${p.slack.toFixed(3)} ns`;
	return `- [${kind}] ${slack}${extra} | ${p.start} -> ${p.end} | ${p.clockPair}`;
}

/** Format a concise summary of timing slacks, regressions, new paths, and unconstrained paths. */
export function formatTimingComparison(comp: TimingComparison, current: TimingSnapshot): string {
	const lines: string[] = [];
	const wns = comp.worstSetupSlack === null ? "n/a" : `${comp.worstSetupSlack.toFixed(3)} ns`;
	const whs = comp.worstHoldSlack === null ? "n/a" : `${comp.worstHoldSlack.toFixed(3)} ns`;
	lines.push(`Timing summary: WNS=${wns}, WHS=${whs}`);
	if (!comp.compatible && comp.mismatchReason) {
		lines.push(`Baseline skipped: ${comp.mismatchReason}`);
	}
	if (comp.worse.length > 0) {
		lines.push("Worse paths:");
		for (const item of comp.worse.slice(0, 8)) {
			const delta = item.delta !== undefined ? `, ${item.delta >= 0 ? "+" : ""}${item.delta.toFixed(3)} ns` : "";
			const prev = item.prevSlack !== undefined ? ` (was ${item.prevSlack.toFixed(3)} ns${delta})` : "";
			lines.push(formatPathLine(item.kind, item.path, prev));
		}
	}
	if (comp.newPaths.length > 0) {
		lines.push("New paths:");
		for (const item of comp.newPaths.slice(0, 8)) {
			lines.push(formatPathLine(item.kind, item.path));
		}
	}
	if (comp.worse.length === 0 && comp.newPaths.length === 0) {
		const failing = [
			...current.setup.filter((p) => (p.slack ?? 0) < 0).map((p) => ({ kind: "setup" as const, p })),
			...current.hold.filter((p) => (p.slack ?? 0) < 0).map((p) => ({ kind: "hold" as const, p })),
		];
		if (failing.length > 0) {
			lines.push("Failing paths:");
			for (const item of failing.slice(0, 8)) {
				lines.push(formatPathLine(item.kind, item.p));
			}
		}
	}
	if (comp.unconstrained.length > 0) {
		lines.push("Unconstrained paths:");
		for (const p of comp.unconstrained.slice(0, 8)) {
			lines.push(`- ${p.start} -> ${p.end} | ${p.clockPair}`);
		}
	}
	return lines.join("\n");
}

async function readFirstExisting(paths: readonly string[]): Promise<{ path: string; text: string } | null> {
	for (const p of paths) {
		try {
			return { path: p, text: await readFile(p, "utf8") };
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
	}
	return null;
}

export interface TimingCheckResult {
	ok: boolean;
	text: string;
	/** Set when the evidence is missing, unreadable or contradictory: the workflow stops instead of editing RTL. */
	pending?: { phase: string; gate: string; reason: string };
}

const fmtNs = (v: number | null | undefined) => (typeof v === "number" && Number.isFinite(v) ? `${v.toFixed(3)} ns` : "n/a");

/**
 * Standalone timing check for the fpga-timing-check workflow step (REL2-QA11). Uses the shared setup/hold
 * verdict: a pass needs finite WNS and WHS >= 0 from the current reports. The full-design summary report
 * (reports/timing_summary.rpt) is authoritative; timing_paths.json is a top-N path sample used for
 * path comparison and checked for agreement. Bitstream and routing reports are not required here; full
 * implementation signoff stays in src/fpga/signoff.ts.
 */
export async function checkTimingReport(workspace: string): Promise<TimingCheckResult> {
	const rel = (file: string) => relative(workspace, file).replace(/\\/g, "/");
	const unverified = (reason: string, detail: string[] = []): TimingCheckResult => ({
		ok: false,
		text: [`Timing evidence unverified: ${reason}`, "This is missing or unreadable evidence, not a measured timing violation. Regenerate the timing reports (report_timing preset) before changing RTL.", ...detail].join("\n"),
		pending: { phase: "timing evidence", gate: "timing report", reason: `Timing evidence unverified: ${reason}` },
	});

	let rpt: { path: string; text: string } | null;
	let jsonFile: { path: string; text: string } | null;
	try {
		rpt = await readFirstExisting([join(workspace, "reports/timing_summary.rpt"), join(workspace, "timing.rpt")]);
		jsonFile = await readFirstExisting([join(workspace, "reports/timing_paths.json"), join(workspace, "timing_paths.json")]);
	} catch (error) {
		return unverified(`a timing report could not be read (${(error as Error).message}).`);
	}
	if (!rpt && !jsonFile) return unverified("no timing report found (expected reports/timing_summary.rpt or reports/timing_paths.json).");

	const problems: string[] = [];
	let snapshot: TimingSnapshot | undefined;
	if (jsonFile) {
		try {
			snapshot = parseTimingPathsJson(jsonFile.text);
		} catch (error) {
			problems.push(`${rel(jsonFile.path)} is not valid timing JSON (${(error as Error).message}).`);
		}
	}
	const summary = rpt ? parseTimingSummary(rpt.text) : undefined;
	const fromRpt = rpt ? { source: rel(rpt.path), wns: summary?.wns, whs: summary?.whs } : undefined;
	const fromJson = jsonFile && snapshot ? { source: `${rel(jsonFile.path)} (worst of ${snapshot.setup.length} setup / ${snapshot.hold.length} hold sampled paths)`, wns: minSlack(snapshot.setup) ?? undefined, whs: minSlack(snapshot.hold) ?? undefined } : undefined;

	// Any measured negative slack in any current report fails: a positive file never hides a failing one.
	const failed = [fromRpt, fromJson].flatMap((m) => (m ? timingVerdict(m.wns, m.whs).failed.map((f) => `${f} (${m.source})`) : []));
	// The summary report covers the whole design; the JSON is a sample. Use the report when present.
	const primary = fromRpt ?? fromJson;
	if (!primary) return unverified(problems[0] ?? "no readable timing report.");
	const verdict = timingVerdict(primary.wns, primary.whs);
	if (verdict.missing.length) problems.push(`${primary.source} has no finite ${verdict.missing.join(" or ")} value.`);
	if (fromRpt && fromJson) {
		for (const [name, a, b] of [["WNS", fromRpt.wns, fromJson.wns], ["WHS", fromRpt.whs, fromJson.whs]] as const) {
			if (a !== undefined && b !== undefined && Math.abs(a - b) > 0.002) problems.push(`${fromRpt.source} and ${rel(jsonFile!.path)} disagree on ${name} (${a} vs ${b} ns); they may come from different runs.`);
		}
	}

	const lines = [`Timing (${primary.source}): WNS=${fmtNs(primary.wns)}, WHS=${fmtNs(primary.whs)}`];
	if (snapshot) {
		let baseline: TimingSnapshot | undefined;
		try {
			const baselineFile = await readFirstExisting([
				join(workspace, "reports/timing_paths.baseline.json"),
				join(workspace, ".agentbench/timing-baseline.json"),
				join(workspace, "reports/timing_paths.prev.json"),
			]);
			if (baselineFile) {
				try {
					baseline = parseTimingPathsJson(baselineFile.text);
				} catch (error) {
					lines.push(`Baseline ${rel(baselineFile.path)} is unreadable (${(error as Error).message}); path comparison skipped.`);
				}
			}
		} catch (error) {
			lines.push(`Baseline could not be read (${(error as Error).message}); path comparison skipped.`);
		}
		lines.push(formatTimingComparison(compareTimingSnapshots(snapshot, baseline), snapshot));
	}
	const checks = rpt ? parseCheckTiming(rpt.text).counts : {};
	if (checks.no_clock !== undefined || checks.unconstrained_internal_endpoints !== undefined) {
		lines.push(`Unconstrained coverage (check_timing in ${rel(rpt!.path)}): no_clock ${checks.no_clock ?? "n/a"}, unconstrained_internal_endpoints ${checks.unconstrained_internal_endpoints ?? "n/a"}.`);
	} else if (!snapshot?.unconstrained.length) {
		lines.push("Unconstrained coverage: not measured (a sample of the worst paths does not show unconstrained endpoints).");
	}

	if (failed.length) return { ok: false, text: [...failed, ...problems, ...lines].join("\n") };
	if (problems.length) return unverified(problems[0]!, [...problems.slice(1), ...lines]);
	return { ok: true, text: ["Timing met: WNS and WHS are both >= 0.", ...lines].join("\n") };
}
