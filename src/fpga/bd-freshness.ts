import { readdir, readFile, stat as fsStat } from "node:fs/promises";
import { join } from "node:path";

export type BdArtefactKind = "bd" | "tcl" | "wrapper" | "xsa" | "bitstream";

export interface BdFreshnessPaths {
	bd?: string;
	tcl?: string;
	wrapper?: string;
	xsa?: string;
	bitstream?: string;
}

export type BdStatResult = { mtimeMs: number } | number | Date | null | undefined;
export type BdStatFn = (filePath: string) => Promise<BdStatResult> | BdStatResult;

export interface BdMissingArtefact {
	kind: BdArtefactKind;
	path: string;
}

export interface BdStaleArtefact {
	kind: "wrapper" | "xsa" | "bitstream";
	path: string;
	mtimeMs: number;
	newerThan: Array<{
		kind: "bd" | "tcl" | "wrapper";
		path: string;
		mtimeMs: number;
	}>;
}

export interface BdFreshnessReport {
	fresh: boolean;
	missing: BdMissingArtefact[];
	stale: BdStaleArtefact[];
	checked: Partial<Record<BdArtefactKind, { path: string; mtimeMs: number }>>;
	summary: string;
}

const ALL_KINDS: readonly BdArtefactKind[] = ["bd", "tcl", "wrapper", "xsa", "bitstream"];

const UPSTREAM_KINDS: Record<"wrapper" | "xsa" | "bitstream", readonly ("bd" | "tcl" | "wrapper")[]> = {
	wrapper: ["bd", "tcl"],
	bitstream: ["wrapper", "bd", "tcl"],
	xsa: ["wrapper", "bd", "tcl"],
};

function extractMtimeMs(result: BdStatResult): number | null {
	if (result === null || result === undefined) return null;
	if (typeof result === "number") return Number.isFinite(result) ? result : null;
	if (result instanceof Date) return result.getTime();
	if (typeof result === "object" && typeof result.mtimeMs === "number") return result.mtimeMs;
	return null;
}

/** Format a BD freshness report for human or agent inspection. */
export function formatBdFreshness(report: Pick<BdFreshnessReport, "fresh" | "missing" | "stale" | "checked">): string {
	if (report.fresh) {
		const count = Object.keys(report.checked).length;
		return count > 0
			? `BD artefacts are up to date (${count} file(s) checked).`
			: "No BD artefact paths provided to check.";
	}
	const lines: string[] = [];
	if (report.stale.length > 0) {
		lines.push("Stale BD artefacts (older than upstream source):");
		for (const item of report.stale) {
			const sources = item.newerThan.map((s) => `${s.kind} (${s.path})`).join(", ");
			lines.push(`- ${item.kind} ${item.path} is older than ${sources}`);
		}
	}
	if (report.missing.length > 0) {
		lines.push("Missing BD artefacts:");
		for (const item of report.missing) {
			lines.push(`- ${item.kind}: ${item.path}`);
		}
	}
	return lines.join("\n");
}

/**
 * Compare mtimes along the block-design artefact chain (bd/tcl -> wrapper -> bitstream/xsa)
 * and report missing or stale generated artefacts.
 */
export async function checkBdFreshness(
	paths: BdFreshnessPaths,
	statFn: BdStatFn = (p) => fsStat(p),
): Promise<BdFreshnessReport> {
	const missing: BdMissingArtefact[] = [];
	const checked: Partial<Record<BdArtefactKind, { path: string; mtimeMs: number }>> = {};

	for (const kind of ALL_KINDS) {
		const filePath = paths[kind];
		if (!filePath) continue;
		try {
			const mtimeMs = extractMtimeMs(await statFn(filePath));
			if (mtimeMs === null) {
				missing.push({ kind, path: filePath });
			} else {
				checked[kind] = { path: filePath, mtimeMs };
			}
		} catch (error) {
			if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
				missing.push({ kind, path: filePath });
			} else {
				throw error;
			}
		}
	}

	const stale: BdStaleArtefact[] = [];
	for (const targetKind of ["wrapper", "xsa", "bitstream"] as const) {
		const target = checked[targetKind];
		if (!target) continue;
		const newerThan: BdStaleArtefact["newerThan"] = [];
		for (const srcKind of UPSTREAM_KINDS[targetKind]) {
			const src = checked[srcKind];
			if (src && src.mtimeMs > target.mtimeMs) {
				newerThan.push({ kind: srcKind, path: src.path, mtimeMs: src.mtimeMs });
			}
		}
		if (newerThan.length > 0) {
			stale.push({
				kind: targetKind,
				path: target.path,
				mtimeMs: target.mtimeMs,
				newerThan,
			});
		}
	}

	const fresh = missing.length === 0 && stale.length === 0;
	const summary = formatBdFreshness({ fresh, missing, stale, checked });
	return { fresh, missing, stale, checked, summary };
}

const SKIP_DIRS = new Set(["node_modules", ".git", "runs", ".agentbench"]);
const BASELINE_NAMES = new Set(["accepted_bd.tcl", "baseline.tcl", "design_1.baseline.tcl"]);

async function discoverWorkspaceBdPaths(workspace: string): Promise<BdFreshnessPaths> {
	const found: BdFreshnessPaths = {};
	const allFiles: string[] = [];

	async function walk(dir: string): Promise<void> {
		const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
		entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
		for (const entry of entries) {
			const full = join(dir, entry.name);
			if (entry.isDirectory()) {
				if (!SKIP_DIRS.has(entry.name)) await walk(full);
				continue;
			}
			if (entry.isFile()) allFiles.push(full);
		}
	}
	await walk(workspace);

	found.bd = allFiles.find((p) => /\.bd$/i.test(p));
	for (const p of allFiles) {
		if (!/\.tcl$/i.test(p)) continue;
		const base = p.split(/[\\/]/).pop()?.toLowerCase() ?? "";
		if (BASELINE_NAMES.has(base)) continue;
		const text = await readFile(p, "utf8").catch(() => "");
		if (/\b(?:create_bd_cell|create_bd_design)\b/.test(text)) {
			found.tcl = p;
			break;
		}
	}
	found.wrapper = allFiles.find((p) => /_wrapper\.(?:s?vh?|vhd)$/i.test(p));
	found.xsa = allFiles.find((p) => /\.xsa$/i.test(p));
	found.bitstream = allFiles.find((p) => /\.bit$/i.test(p));

	return found;
}

/** Discover block design sources and generated outputs in a workspace and check their mtime freshness. */
export async function checkWorkspaceBdFreshness(workspace: string): Promise<{ ok: boolean; text: string }> {
	const paths = await discoverWorkspaceBdPaths(workspace);
	if (!paths.bd && !paths.tcl) {
		return { ok: false, text: "No block design source found (expected *.bd or a BD *.tcl script)." };
	}
	if (!paths.wrapper && !paths.xsa && !paths.bitstream) {
		return {
			ok: true,
			text: `No generated BD artefacts (wrapper, xsa, bitstream) found yet for ${paths.bd ?? paths.tcl}.`,
		};
	}
	const report = await checkBdFreshness(paths);
	return { ok: report.fresh, text: report.summary };
}
