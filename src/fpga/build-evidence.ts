import { createHash } from "node:crypto";
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import path from "node:path";
import type { BuildEvidence } from "../shared/api.ts";
import type { JobRecord } from "../tools/vivado_job.ts";
import { resolveInWorkspace } from "../tools/paths.ts";
import { signoffFromReports } from "./signoff.ts";
import { parseCheckTiming } from "../autonomous/impl-gates.ts";

/** Content identity, including quoted HDL includes. Missing/unresolved inputs cannot sign off. */
export function captureBuildInputs(workspace: string, files: string[]): Record<string, string> {
	const hashes: Record<string, string> = {};
	const visit = (file: string) => {
		const r = resolveInWorkspace(workspace, file);
		if (!r.ok) { hashes[file] = "missing"; return; }
		if (Object.hasOwn(hashes, r.rel)) return;
		try {
			const bytes = readFileSync(r.abs);
			hashes[r.rel] = createHash("sha256").update(bytes).digest("hex");
			const source = bytes.toString().replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (match, quoted: string | undefined) => quoted ?? "");
			if (/\.s?vh?$/i.test(file)) for (const m of source.matchAll(/`include\s+"([^"]+)"/g)) {
				const candidates = [path.join(path.dirname(r.rel), m[1]!), ...files.map(f => path.join(path.dirname(f), m[1]!))];
				visit(candidates.find(c => { const p = resolveInWorkspace(workspace, c); return p.ok && existsSync(p.abs); }) ?? candidates[0]!);
			}
		} catch { hashes[r.rel] = "missing"; }
	};
	files.forEach(visit);
	return Object.fromEntries(Object.entries(hashes).sort(([a], [b]) => a.localeCompare(b)));
}

const read = (dir: string, name: string) => { try { return readFileSync(path.join(dir, name), "utf8"); } catch { return undefined; } };
const json = (dir: string, name: string) => { try { return JSON.parse(read(dir, name) ?? "null"); } catch { return undefined; } };

/** Submission/query success is deliberately absent from the engineering verdict. Read only the bound attempt. */
export function buildJobEvidence(workspace: string, dir: string, job: JobRecord): BuildEvidence {
	const base: BuildEvidence = { jobId: job.id, attempt: job.attempt, top: job.top, part: job.part ?? "", stage: job.target, status: "incomplete", inputs: Object.keys(job.inputHashes ?? {}), inputHashes: job.inputHashes ?? {}, reasons: [] };
	const result = (status: BuildEvidence["status"], ...reasons: string[]): BuildEvidence => ({ ...base, status, reasons });
	const record = json(dir, "build.json");
	if (record && ["id", "attempt", "top", "part", "startedAt"].some(k => record[k] !== (job as unknown as Record<string, unknown>)[k])) return result("incomplete", "Job and build identity do not match.");
	if (record && JSON.stringify(record.inputHashes) !== JSON.stringify(job.inputHashes)) return result("incomplete", "Job and build input identity do not match.");
	if (job.inputHashes && Object.keys(job.inputHashes).length > 0 && Object.values(job.inputHashes).every(h => /^[a-f0-9]{64}$/.test(h))) {
		if (JSON.stringify(captureBuildInputs(workspace, Object.keys(job.inputHashes))) !== JSON.stringify(job.inputHashes)) return result("stale", "Build inputs changed after launch.");
	} else if (job.state === "succeeded") return result("incomplete", "No complete input identity for this build.");
	try { if (readdirSync(path.dirname(dir)).some(n => /^\d+$/.test(n) && Number(n) > job.attempt)) return result("stale", "A newer build attempt supersedes this job."); } catch { return result("incomplete", "Attempt directory unavailable."); }
	if (job.state === "queued" || job.state === "running") return result("pending", `Job ${job.state}; engineering verification pending.`);
	if (job.state === "cancelled" || job.state === "interrupted") return result("incomplete", `Job ${job.state}.`);
	if (job.state === "failed") return result("failed", job.summary ?? "Vivado job failed.");
	if (job.state !== "succeeded") return result("incomplete", "Unknown job state.");
	if (!record || !record.ok || record.stage !== job.target || record.dir !== job.dir) return result("incomplete", "No matching completed build record.");
	if (!job.part || !["synth", "impl", "bitstream"].includes(job.target) || !Array.isArray(record.sources) || !record.sources.length || [...record.sources, ...(record.xdc ? [record.xdc] : [])].some(f => !job.inputHashes?.[f])) return result("incomplete", "The build manifest does not bind every source, constraint and target.");
	const requiredArtifacts = job.target === "synth" ? ["post_synth_utilization.rpt", "post_synth_timing_summary.rpt"] : ["timing_summary.rpt", "route_status.rpt", "drc.rpt", "utilization.rpt", ...(job.target === "bitstream" ? [`${job.top}.bit`] : [])];
	if (requiredArtifacts.some(f => !record.artifactHashes?.[f])) return result("incomplete", "Required artifacts lack content identity.");
	if (!record.artifactHashes || !Object.keys(record.artifactHashes).length || JSON.stringify(captureBuildInputs(dir, Object.keys(record.artifactHashes))) !== JSON.stringify(record.artifactHashes)) return result("incomplete", "Completed reports or artifacts are missing, changed or lack content identity.");
	if (job.target === "synth") return result("passed");
	const coverage = parseCheckTiming(read(dir, "check_timing.rpt") ?? read(dir, "timing_summary.rpt") ?? "").counts;
	const categories = ["no_clock", "unconstrained_internal_endpoints", "multiple_clock", "loops", "latch_loops"];
	if (categories.some(k => coverage[k] === undefined)) return result("incomplete", "Constraint coverage is not established by check_timing.");
	const violations = categories.filter(k => coverage[k]! > 0);
	if (violations.length) return result("failed", `Constraint coverage violations: ${violations.join(", ")}.`);
	const bitstreamFresh = Boolean(record.bitstream && [`${job.dir}/${job.top}.bit`, `runs/vivado_build/${job.top}/${job.top}.bit`].includes(record.bitstream.path) && (() => { try { return statSync(path.join(dir, `${job.top}.bit`)).size === record.bitstream.bytes && record.bitstream.bytes > 0; } catch { return false; } })());
	const signed = signoffFromReports({ implCompleted: true, timing: read(dir, "timing_summary.rpt"), route: read(dir, "route_status.rpt"), drc: read(dir, "drc.rpt"), utilization: read(dir, "utilization.rpt"), bitstreamFresh, requireBitstream: job.target === "bitstream" });
	return result(signed.status === "signed-off" ? "passed" : signed.status === "failed" ? "failed" : "incomplete", ...signed.failed, ...signed.unverified);
}
