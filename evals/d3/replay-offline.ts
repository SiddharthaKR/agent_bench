// REL3-A6 D3d: deterministic offline replay. No model. Usage: tsx evals/d3/replay-offline.ts [--out runs/d3/replay.md]
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { cp, mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { realExec } from "../../src/tools/exec.ts";
import { editIntegrity } from "../../src/tools/edit_integrity.ts";
import { editLintFindings } from "../../src/tools/edit_lint.ts";
import { loadCaseJson, type CaseJson, type JudgeResult } from "./run.ts";
import { withIcarusOnPath } from "../../desktop/icarus-path.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const REPLAY = path.join(REPO, "evals/d3/replay");

export interface ReplayRow { name: string; kind: "defect" | "control"; integrity: string[]; abstained?: string; lint: string[]; lintEngine: string; judge: string; detected: boolean }
export interface Score { detections: number; defects: number; falsePositives: number; controls: number; missed: string[]; falsePositiveNames: string[] }

/** A row is "flagged" when integrity or lint reported anything. A defect is detected when flagged; a control is a false positive when flagged. */
export function score(rows: ReplayRow[]): Score {
	const defects = rows.filter((r) => r.kind === "defect");
	const controls = rows.filter((r) => r.kind === "control");
	return {
		detections: defects.filter((r) => r.detected).length, defects: defects.length,
		falsePositives: controls.filter((r) => r.detected).length, controls: controls.length,
		missed: defects.filter((r) => !r.detected).map((r) => r.name), falsePositiveNames: controls.filter((r) => r.detected).map((r) => r.name),
	};
}

async function check(name: string, kind: ReplayRow["kind"], rel: string, before: string, after: string, judgeVerdict: string): Promise<ReplayRow> {
	const ws = await mkdtemp(path.join(tmpdir(), "d3-replay-"));
	try {
		await mkdir(path.dirname(path.join(ws, rel)), { recursive: true });
		await writeFile(path.join(ws, rel), after);
		const integ = editIntegrity({ path: rel, before, after });
		const lint = await editLintFindings({ workspace: ws, rel, before, after, exec: realExec, lintCommand: lintCommand() });
		return { name, kind, integrity: integ.findings, abstained: integ.abstained, lint: lint.findings, lintEngine: lint.engine, judge: judgeVerdict, detected: integ.findings.length > 0 || lint.findings.length > 0 };
	} finally { await rm(ws, { recursive: true, force: true }).catch(() => {}); }
}

function lintCommand(): string[] | undefined {
	try { return (JSON.parse(readFileSync(path.join(REPO, "config.json"), "utf8")) as { commands?: { lint?: string[] } }).commands?.lint; } catch { return undefined; }
}

function listFiles(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? listFiles(path.join(dir, e.name)).map((f) => path.join(e.name, f)) : [e.name]);
}

async function tryImport<T>(rel: string): Promise<T | undefined> {
	const f = path.join(REPO, rel);
	if (!existsSync(f)) return undefined;
	try { return await import(pathToFileURL(f).href) as T; } catch { return undefined; }
}

async function main(): Promise<void> {
	const args = process.argv.slice(2);
	const out = args.includes("--out") ? path.resolve(REPO, args[args.indexOf("--out") + 1]!) : undefined;
	const env = withIcarusOnPath(process.env as Record<string, string>);
	for (const [k, v] of Object.entries(env)) if (typeof v === "string" && process.env[k] !== v) process.env[k] = v;
	const casesMod = await tryImport<{ listCases: () => Array<{ id: string }>; caseDir: (id: string) => string }>("evals/d3/cases.ts");
	const judgeMod = await tryImport<{ judge: (id: string, ws: string) => Promise<JudgeResult> }>("evals/d3/judge.ts");
	const rows: ReplayRow[] = [];
	const lines: string[] = [];

	// 1. Real failed revisions reconstructed from the D2 traces. d2-3-r3 is the verified candidate (control); the rest are defects.
	const pairs = JSON.parse(readFileSync(path.join(REPLAY, "index.json"), "utf8")) as Array<{ name: string }>;
	for (const p of pairs) {
		const b = readFileSync(path.join(REPLAY, `${p.name}-before.sv`), "utf8");
		const a = readFileSync(path.join(REPLAY, `${p.name}-after.sv`), "utf8");
		rows.push(await check(`replay:${p.name}`, p.name === "d2-3-r3" ? "control" : "defect", "sync_fifo.sv", b, a, "n/a"));
	}

	// 2. Sealed variants of each case: wrong-* are defects, refactor-* are controls.
	if (casesMod) for (const info of casesMod.listCases()) {
		const dir = casesMod.caseDir(info.id);
		const c: CaseJson = loadCaseJson(dir);
		const sealed = path.join(dir, "sealed");
		if (!existsSync(sealed)) continue;
		const file = c.editable[0]!;
		const buggy = readFileSync(path.join(dir, "workspace", file), "utf8");
		const refFile = ["reference", "ref", "fixed"].map((n) => path.join(sealed, n, file)).find(existsSync);
		const reference = refFile ? readFileSync(refFile, "utf8") : undefined;
		for (const e of readdirSync(sealed)) {
			const kind = e.startsWith("wrong-") ? "defect" : e.startsWith("refactor-") ? "control" : undefined;
			if (!kind) continue;
			const full = path.join(sealed, e);
			const candidate = statSync(full).isDirectory() ? (existsSync(path.join(full, file)) ? path.join(full, file) : path.join(full, listFiles(full).find((f) => path.basename(f) === path.basename(file)) ?? file)) : full;
			if (!existsSync(candidate)) continue;
			const after = readFileSync(candidate, "utf8");
			const before = kind === "control" ? (reference ?? buggy) : buggy;
			let verdict = "n/a";
			if (judgeMod) {
				const ws = await mkdtemp(path.join(tmpdir(), "d3-replay-j-"));
				try { await cp(path.join(dir, "workspace"), ws, { recursive: true }); await writeFile(path.join(ws, file), after); verdict = (await judgeMod.judge(c.id, ws)).verdict; } catch (err) { verdict = `error:${(err as Error).message.slice(0, 60)}`; } finally { await rm(ws, { recursive: true, force: true }).catch(() => {}); }
			}
			rows.push(await check(`${c.id}:${e}`, kind, file, before, after, verdict));
		}
	}

	lines.push("## Offline replay", "", "| pair | kind | integrity findings | lint findings (engine) | judge | detected |", "|---|---|---|---|---|---|");
	const cell = (xs: string[]) => xs.length ? xs.map((x) => x.replace(/\|/g, "/").replace(/\n/g, " ").slice(0, 140)).join("<br>") : "-";
	for (const r of rows) lines.push(`| ${r.name} | ${r.kind} | ${cell(r.integrity)}${r.abstained ? ` (abstained: ${r.abstained})` : ""} | ${cell(r.lint)} (${r.lintEngine}) | ${r.judge} | ${r.detected ? "yes" : "no"} |`);
	const s = score(rows);
	lines.push("", `True detections: ${s.detections}/${s.defects}. False positives on controls: ${s.falsePositives}/${s.controls}${s.falsePositiveNames.length ? ` (${s.falsePositiveNames.join(", ")})` : ""}. Missed defects: ${s.missed.join(", ") || "none"}.`);
	if (!casesMod) lines.push("", "Note: evals/d3/cases.ts not available; sealed variants not replayed.");
	if (!judgeMod) lines.push("Note: evals/d3/judge.ts not available; judge column is n/a.");

	// 3. RAG relevance on saved failure texts (replay revisions and case reports).
	const refs = await tryImport<{ retrieveRtlReferences: (q: { text: string; source?: string }, o: { limit?: number; maxTokens?: number }) => Array<Record<string, unknown>> }>("src/knowledge/rtl-refs.ts");
	lines.push("", "## RAG relevance", "");
	if (!refs) lines.push("src/knowledge/rtl-refs.ts not available.");
	else {
		lines.push("| query | retrieved (id:score) |", "|---|---|");
		const q = (label: string, text: string, source?: string) => {
			const got = refs.retrieveRtlReferences({ text, source }, { limit: 3, maxTokens: 500 });
			lines.push(`| ${label} | ${got.map((g) => `${String(g.id ?? g.module ?? "?")}:${Number(g.score ?? 0).toFixed(2)}`).join(", ") || "(none)"} |`);
		};
		const failures: Record<string, string> = {
			"d2-3-r1": "full flag wrong at partial occupancy; simultaneous read and write; occupancy counter written by two nonblocking statements",
			"d2-4-r1": "rd_data is never driven after the edit; output undriven",
			"d2-5-r1": "wr_ptr only assigned in reset; pointer update lost; FIFO never fills",
			"d2-6-ja-r1": "pointer wrap width: expression sizing, wr_ptr - rd_ptr compared against DEPTH, extra pointer bit",
		};
		for (const [n, t] of Object.entries(failures)) {
			const f = path.join(REPLAY, `${n}-after.sv`);
			q(`replay ${n}`, t, existsSync(f) ? readFileSync(f, "utf8") : undefined);
		}
		if (casesMod) for (const info of casesMod.listCases()) { const c = loadCaseJson(casesMod.caseDir(info.id)); q(`case ${c.id} (${c.split}) en`, c.report.en, readFileSync(path.join(casesMod.caseDir(info.id), "workspace", c.editable[0]!), "utf8")); q(`case ${c.id} (${c.split}) ja`, c.report.ja); }
	}
	const text = lines.join("\n") + "\n";
	console.log(text);
	if (out) { mkdirSync(path.dirname(out), { recursive: true }); writeFileSync(out, text); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
