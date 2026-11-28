import { readFile } from "node:fs/promises";
import { join } from "node:path";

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

/** Check workspace timing reports (JSON timing paths first, falling back to timing_summary.rpt). */
export async function checkTimingReport(workspace: string): Promise<{ ok: boolean; text: string }> {
	const jsonFile = await readFirstExisting([
		join(workspace, "reports/timing_paths.json"),
		join(workspace, "timing_paths.json"),
	]);
	if (jsonFile) {
		const current = parseTimingPathsJson(jsonFile.text);
		const baselineFile = await readFirstExisting([
			join(workspace, "reports/timing_paths.baseline.json"),
			join(workspace, ".agentbench/timing-baseline.json"),
			join(workspace, "reports/timing_paths.prev.json"),
		]);
		const baseline = baselineFile ? parseTimingPathsJson(baselineFile.text) : undefined;
		const comp = compareTimingSnapshots(current, baseline);
		const ok = (comp.worstSetupSlack === null || comp.worstSetupSlack >= 0) &&
			(comp.worstHoldSlack === null || comp.worstHoldSlack >= 0);
		return { ok, text: formatTimingComparison(comp, current) };
	}

	const rptFile = await readFirstExisting([
		join(workspace, "reports/timing_summary.rpt"),
		join(workspace, "timing.rpt"),
	]);
	if (rptFile) {
		const match = /WNS\(ns\)[\s\S]*?\n\s*([-\d.]+)/.exec(rptFile.text);
		if (match && Number(match[1]) < 0) {
			return { ok: false, text: `Negative WNS in ${rptFile.path}: ${match[1]} ns\n${rptFile.text.slice(0, 1500)}` };
		}
		return { ok: true, text: match ? `Timing passed (WNS=${match[1]} ns).` : "Timing report checked." };
	}

	return { ok: false, text: "No timing report found (expected reports/timing_paths.json or timing.rpt)." };
}
