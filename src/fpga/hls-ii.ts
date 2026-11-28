import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

export interface HlsLoopMetrics {
	name: string;
	targetII?: number;
	achievedII?: number;
	latencyMin?: number;
	latencyMax?: number;
}

export interface HlsSynthSummary {
	overallLatencyMax?: number;
	loops: HlsLoopMetrics[];
}

export interface HlsLoopTarget {
	name: string;
	maxII: number;
	maxLatency?: number;
}

export interface HlsTargetConfig {
	solution?: string;
	report?: string;
	loops: HlsLoopTarget[];
}

function numOrUndefined(raw: string | undefined): number | undefined {
	if (!raw) return undefined;
	const n = Number(raw.trim());
	return Number.isFinite(n) ? n : undefined;
}

function tagValue(block: string, tag: string): string | undefined {
	const m = new RegExp(`<${tag}>\\s*([^<]+?)\\s*</${tag}>`, "i").exec(block);
	return m?.[1]?.trim();
}

/** Parse Vitis HLS csynth.xml for overall latency and per-loop II/latency. */
export function parseHlsCsynthXml(xml: string): HlsSynthSummary {
	const overallBlock = /<SummaryOfOverallLatency>([\s\S]*?)<\/SummaryOfOverallLatency>/i.exec(xml)?.[1] ?? "";
	const overallLatencyMax = numOrUndefined(tagValue(overallBlock, "Worst-caseLatency"));

	const loops: HlsLoopMetrics[] = [];
	const loopBlock = /<SummaryOfLoopLatency>([\s\S]*?)<\/SummaryOfLoopLatency>/i.exec(xml)?.[1] ?? "";
	const entryRe = /<([A-Za-z0-9_.-]+)>([\s\S]*?)<\/\1>/g;
	for (const match of loopBlock.matchAll(entryRe)) {
		const tagName = match[1]!;
		const body = match[2]!;
		const name = tagValue(body, "Name") ?? tagName;
		const achievedII = numOrUndefined(tagValue(body, "PipelineII"));
		const targetII = numOrUndefined(tagValue(body, "TargetII"));
		const latency = numOrUndefined(tagValue(body, "Latency"));
		const latencyMin = numOrUndefined(tagValue(body, "Best-caseLatency")) ?? latency;
		const latencyMax = numOrUndefined(tagValue(body, "Worst-caseLatency")) ?? latency;
		loops.push({
			name,
			...(targetII !== undefined ? { targetII } : {}),
			...(achievedII !== undefined ? { achievedII } : {}),
			...(latencyMin !== undefined ? { latencyMin } : {}),
			...(latencyMax !== undefined ? { latencyMax } : {}),
		});
	}
	return {
		...(overallLatencyMax !== undefined ? { overallLatencyMax } : {}),
		loops,
	};
}

/** Parse Vitis HLS *_csynth.rpt for overall latency and per-loop II/latency. */
export function parseHlsCsynthRpt(rpt: string): HlsSynthSummary {
	let overallLatencyMax: number | undefined;
	const summaryIdx = rpt.indexOf("+ Latency:");
	if (summaryIdx !== -1) {
		const slice = rpt.slice(summaryIdx, summaryIdx + 1200);
		for (const line of slice.split(/\r?\n/)) {
			const m = /^\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|/.exec(line);
			if (m) {
				overallLatencyMax = Number(m[2]);
				break;
			}
		}
	}

	const loops: HlsLoopMetrics[] = [];
	const loopIdx = rpt.indexOf("* Loop:");
	if (loopIdx !== -1) {
		const lines = rpt.slice(loopIdx).split(/\r?\n/);
		for (const line of lines) {
			if (/^\s*\+ Timing:|^\s*={4,}/.test(line)) break;
			if (!line.trim().startsWith("|")) continue;
			const cols = line.split("|").slice(1, -1).map((c) => c.trim());
			if (cols.length < 6) continue;
			const rawName = cols[0] ?? "";
			if (!rawName.startsWith("-")) continue;
			const name = rawName.replace(/^-\s*/, "").trim();
			if (!name) continue;
			const latencyMin = numOrUndefined(cols[1]);
			const latencyMax = numOrUndefined(cols[2]);
			const achievedII = numOrUndefined(cols[4]);
			const targetII = numOrUndefined(cols[5]);
			loops.push({
				name,
				...(latencyMin !== undefined ? { latencyMin } : {}),
				...(latencyMax !== undefined ? { latencyMax } : {}),
				...(achievedII !== undefined ? { achievedII } : {}),
				...(targetII !== undefined ? { targetII } : {}),
			});
		}
	}
	return {
		...(overallLatencyMax !== undefined ? { overallLatencyMax } : {}),
		loops,
	};
}

/** Check achieved loop II and optional latency bounds against targets. */
export function checkHlsTargets(summary: HlsSynthSummary, targets: HlsTargetConfig): { ok: boolean; text: string } {
	const lines: string[] = [];
	let ok = true;
	for (const target of targets.loops) {
		const found = summary.loops.find((l) => l.name === target.name);
		if (!found) {
			ok = false;
			lines.push(`- Missing loop "${target.name}" in HLS synthesis report.`);
			continue;
		}
		if (found.achievedII === undefined) {
			ok = false;
			lines.push(`- Loop "${target.name}": target II <= ${target.maxII}, achieved II = n/a (not pipelined).`);
		} else if (found.achievedII > target.maxII) {
			ok = false;
			lines.push(`- Loop "${target.name}": target II <= ${target.maxII}, achieved II = ${found.achievedII} (exceeded).`);
		} else {
			lines.push(`- Loop "${target.name}": target II <= ${target.maxII}, achieved II = ${found.achievedII} (ok).`);
		}
		if (target.maxLatency !== undefined) {
			const lat = found.latencyMax ?? summary.overallLatencyMax;
			if (lat === undefined) {
				ok = false;
				lines.push(`  max latency <= ${target.maxLatency}, achieved = n/a.`);
			} else if (lat > target.maxLatency) {
				ok = false;
				lines.push(`  max latency <= ${target.maxLatency}, achieved = ${lat} (exceeded).`);
			} else {
				lines.push(`  max latency <= ${target.maxLatency}, achieved = ${lat} (ok).`);
			}
		}
	}
	return { ok, text: lines.join("\n") };
}

function parseHlsConfig(raw: Record<string, unknown>): HlsTargetConfig | null {
	const hls = raw.hls;
	if (!hls || typeof hls !== "object" || Array.isArray(hls)) return null;
	const obj = hls as Record<string, unknown>;
	const solution = typeof obj.solution === "string" && obj.solution.trim() ? obj.solution.trim() : undefined;
	const report = typeof obj.report === "string" && obj.report.trim() ? obj.report.trim() : undefined;
	const loops: HlsLoopTarget[] = [];

	if (Array.isArray(obj.loops)) {
		for (const item of obj.loops) {
			if (!item || typeof item !== "object" || Array.isArray(item)) continue;
			const entry = item as Record<string, unknown>;
			if (typeof entry.name === "string" && entry.name.trim() && typeof entry.maxII === "number") {
				loops.push({
					name: entry.name.trim(),
					maxII: entry.maxII,
					...(typeof entry.maxLatency === "number" ? { maxLatency: entry.maxLatency } : {}),
				});
			}
		}
	} else if (typeof obj.loop === "string" && obj.loop.trim() && typeof obj.maxII === "number") {
		loops.push({
			name: obj.loop.trim(),
			maxII: obj.maxII,
			...(typeof obj.maxLatency === "number" ? { maxLatency: obj.maxLatency } : {}),
		});
	}

	return loops.length > 0 ? { solution, report, loops } : null;
}

async function findHlsReport(workspace: string, config: HlsTargetConfig): Promise<{ path: string; text: string; kind: "xml" | "rpt" } | null> {
	const candidates: string[] = [];
	if (config.report) candidates.push(join(workspace, config.report));
	if (config.solution) {
		candidates.push(join(workspace, config.solution, "syn", "report", "csynth.xml"));
	}
	candidates.push(
		join(workspace, "solution1", "syn", "report", "csynth.xml"),
		join(workspace, "syn", "report", "csynth.xml"),
		join(workspace, "reports", "csynth.xml"),
		join(workspace, "csynth.xml"),
	);

	for (const p of candidates) {
		try {
			const text = await readFile(p, "utf8");
			return { path: p, text, kind: p.endsWith(".rpt") ? "rpt" : "xml" };
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
	}

	const rptDirs = [
		...(config.solution ? [join(workspace, config.solution, "syn", "report")] : []),
		join(workspace, "solution1", "syn", "report"),
		join(workspace, "syn", "report"),
		join(workspace, "reports"),
		workspace,
	];
	for (const dir of rptDirs) {
		try {
			const entries = await readdir(dir);
			const rpt = entries.find((name) => name.endsWith("_csynth.rpt"));
			if (rpt) {
				const full = join(dir, rpt);
				return { path: full, text: await readFile(full, "utf8"), kind: "rpt" };
			}
		} catch {
			// Try next directory.
		}
	}
	return null;
}

/** Check Vitis HLS synthesis II and optional latency against project.json "hls" bounds. */
export async function checkHlsSynthesis(workspace: string): Promise<{ ok: boolean; text: string }> {
	let rawProject: string;
	try {
		rawProject = await readFile(join(workspace, "project.json"), "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			return { ok: true, text: "No project.json found; skipping HLS II check." };
		}
		throw error;
	}

	const parsed = JSON.parse(rawProject) as Record<string, unknown>;
	const targets = parseHlsConfig(parsed);
	if (!targets) {
		return { ok: true, text: "No HLS II targets configured in project.json." };
	}

	const report = await findHlsReport(workspace, targets);
	if (!report) {
		return { ok: false, text: "No HLS synthesis report found (expected csynth.xml or *_csynth.rpt)." };
	}

	const summary = report.kind === "xml" ? parseHlsCsynthXml(report.text) : parseHlsCsynthRpt(report.text);
	return checkHlsTargets(summary, targets);
}
