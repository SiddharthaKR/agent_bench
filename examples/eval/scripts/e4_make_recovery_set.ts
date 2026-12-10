/**
 * E4 common-failure recovery set. Harvests failing first attempts from a finished R6.2-style sweep (read only) and writes a
 * development project: examples/eval/tasks/rtl-recovery/<id>/{task.json,task.md,check/} plus examples/eval/fixtures/rtl-recovery/.
 *
 *   tsx examples/eval/scripts/e4_make_recovery_set.ts --runs runs/r6-20261210            (dry run: prints counts, writes nothing)
 *   tsx examples/eval/scripts/e4_make_recovery_set.ts --runs runs/r6-20261210 --write
 *
 * Candidates: the file after the first factory repair attempt (trace edits replayed from the fixture), the raw answer of a raw
 * trial, and the first raw answer of a cheap-first trial. Only candidates that compile and fail the public reproducer are kept,
 * deduplicated per task by content hash. The private judge (check/tb.sv) is copied; check/reference is never copied.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import { analyseTraces, discoverR6, readTrace, toLines, traceFiles } from "../src/edit-policy-report.ts";

const evalRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export type CandidateKind = "factory-first-attempt" | "raw-answer" | "cheap-first-raw-answer";
export interface Provenance { arm: string; repeat: number; trial: string; attempt: number; kind: CandidateKind }
export interface Candidate { task: string; file: string; text: string; hash: string; from: Provenance }
export type PublicKind = "pass" | "fail" | "compile-error" | "policy" | "timeout" | "unavailable";
export interface PublicResult { kind: PublicKind; text: string }
export interface Layout { tasksRoot: string; fixtureRoot: string }

const readJson = (file: string): any => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return undefined; } };
/** Normalise line endings and trailing whitespace so cosmetic differences do not defeat deduplication. */
export const normalise = (text: string): string => toLines(text).map(l => l.replace(/\s+$/, "")).join("\n") + "\n";
export const hashText = (text: string): string => createHash("sha256").update(normalise(text)).digest("hex");

export function toolEnv(iverilogDir?: string): NodeJS.ProcessEnv {
	const env = { ...process.env };
	const dir = iverilogDir ?? (existsSync("C:/iverilog/bin") ? "C:/iverilog/bin" : "");
	if (dir) { const key = Object.keys(env).find(k => k.toLowerCase() === "path") ?? "PATH"; env[key] = dir + path.delimiter + (env[key] ?? ""); }
	return env;
}

export function iverilogAvailable(env = toolEnv()): boolean {
	const r = spawnSync("iverilog", ["-V"], { env, encoding: "utf8", timeout: 15000, windowsHide: true });
	return !r.error && r.status === 0;
}

/** Run the public reproducer (checks/factory-repro.mjs) on `text` staged as rtl/<name>.sv beside its bench. */
export function runPublic(reproFile: string, benchFile: string, name: string, text: string, env = toolEnv()): PublicResult {
	const dir = mkdtempSync(path.join(os.tmpdir(), "e4-public-"));
	try {
		mkdirSync(path.join(dir, "rtl")); mkdirSync(path.join(dir, "checks"));
		writeFileSync(path.join(dir, "rtl", name), text);
		writeFileSync(path.join(dir, "checks", name), readFileSync(benchFile));
		writeFileSync(path.join(dir, "checks", "factory-repro.mjs"), readFileSync(reproFile));
		const r = spawnSync(process.execPath, ["checks/factory-repro.mjs"], { cwd: dir, env, encoding: "utf8", timeout: 90000, windowsHide: true });
		const out = [r.stdout, r.stderr, r.error?.message].filter(Boolean).join("\n");
		if (r.error && /ETIMEDOUT/.test(r.error.message)) return { kind: "timeout", text: out };
		if (r.status === 0) return { kind: "pass", text: out };
		if (/ENOENT/.test(out) && /iverilog|vvp/.test(out)) return { kind: "unavailable", text: out };
		if (/ETIMEDOUT/.test(out)) return { kind: "timeout", text: out };
		if (/Expected standalone RTL|Unsupported RTL system function|Expected exactly one standalone/.test(out)) return { kind: "policy", text: out };
		if (/iverilog exited/.test(out)) return { kind: "compile-error", text: out };
		return { kind: "fail", text: out };
	} finally { rmSync(dir, { recursive: true, force: true }); }
}

/** Parse a raw answer the way project_tasks.ts does: a JSON object mapping file paths to complete contents. */
export function parseRawAnswer(reply: string, file: string): string | undefined {
	try {
		const edits = JSON.parse(reply.trim().replace(/^```(?:json)?\s*|\s*```$/g, ""));
		if (!edits || typeof edits !== "object" || Array.isArray(edits)) return undefined;
		return typeof edits[file] === "string" ? edits[file] : undefined;
	} catch { return undefined; }
}

export interface HarvestSource { runs: string; arms: string[]; repeats: number; fixtureRoot: string; tasksRoot: string; project: string; tasks?: string[] }

/** Candidates (unverified) for every finished trial of the sweep. Reads the sweep; writes nothing. */
export function harvest(src: HarvestSource): { candidates: Candidate[]; skipped: Record<string, number> } {
	const candidates: Candidate[] = [];
	const skipped: Record<string, number> = {};
	const skip = (why: string) => { skipped[why] = (skipped[why] ?? 0) + 1; };
	for (const loc of discoverR6(src.runs, src.arms, src.repeats)) {
		if (src.tasks && !src.tasks.includes(loc.task)) continue;
		const taskJson = readJson(path.join(src.tasksRoot, src.project, loc.task, "task.json"));
		const file: string | undefined = taskJson?.files?.[0];
		if (!file) { skip("task not in the frozen project"); continue; }
		const fixturePath = path.join(src.fixtureRoot, file);
		if (!existsSync(fixturePath)) { skip("fixture file missing"); continue; }
		const fixture = readFileSync(fixturePath, "utf8");
		const result = readJson(path.join(loc.dir, "result.json"));
		if (!result) { skip("no result.json"); continue; }
		if (result.status === "invalid") { skip("invalid trial"); continue; }
		let text: string | undefined; let kind: CandidateKind;
		if (/^(on|off|factory)/.test(loc.arm)) {
			kind = "factory-first-attempt";
			const first = traceFiles(loc.dir).find(f => f.includes(`${path.sep}factory-runtime${path.sep}`));
			if (!first) { skip("no factory trace"); continue; }
			const stats = analyseTraces([readTrace(first)], { [file]: fixture });
			if (!stats.edits.some(e => e.outcome === "accepted" && e.path === file)) { skip("first attempt made no accepted edit"); continue; }
			text = stats.replayed[file];
		} else if (loc.arm === "raw") {
			kind = "raw-answer";
			const p = path.join(loc.dir, "work", file);
			text = existsSync(p) ? readFileSync(p, "utf8") : undefined;
		} else {
			kind = "cheap-first-raw-answer";
			const p = path.join(loc.dir, "traces", "reply.txt");
			text = existsSync(p) ? parseRawAnswer(readFileSync(p, "utf8"), file) : undefined;
		}
		if (text === undefined || !text.trim()) { skip("no recoverable candidate"); continue; }
		if (normalise(text) === normalise(fixture)) { skip("identical to the starting fixture"); continue; }
		candidates.push({ task: loc.task, file, text, hash: hashText(text), from: { arm: loc.arm, repeat: loc.repeat, trial: path.relative(src.runs, loc.dir).replace(/\\/g, "/"), attempt: 1, kind } });
	}
	return { candidates, skipped };
}

export interface Unique { task: string; file: string; text: string; hash: string; first: Provenance; alsoFrom: Provenance[] }

/** One entry per (task, content hash); the first provenance in sweep order is primary. */
export function dedupe(candidates: readonly Candidate[]): Unique[] {
	const byKey = new Map<string, Unique>();
	for (const c of candidates) {
		const key = c.task + ":" + c.hash;
		const hit = byKey.get(key);
		if (hit) hit.alsoFrom.push(c.from);
		else byKey.set(key, { task: c.task, file: c.file, text: c.text, hash: c.hash, first: c.from, alsoFrom: [] });
	}
	return [...byKey.values()];
}

export interface Verified extends Unique { public: PublicKind }
export interface Rejected { task: string; hash: string; why: PublicKind }

export function verify(unique: readonly Unique[], src: Pick<HarvestSource, "fixtureRoot">, env = toolEnv()): { kept: Verified[]; rejected: Rejected[] } {
	const kept: Verified[] = []; const rejected: Rejected[] = [];
	const repro = path.join(src.fixtureRoot, "checks", "factory-repro.mjs");
	for (const u of unique) {
		const name = path.basename(u.file);
		const bench = path.join(src.fixtureRoot, "checks", name);
		const r = runPublic(repro, bench, name, u.text, env);
		if (r.kind === "unavailable") throw Error("iverilog is not available; cannot verify candidates.\n" + r.text.slice(0, 300));
		if (r.kind === "fail") kept.push({ ...u, public: r.kind }); else rejected.push({ task: u.task, hash: u.hash, why: r.kind });
	}
	return { kept, rejected };
}

/** At most `perTask` per task, preferring a different primary arm each time (priority order, then lowest repeat). */
export function select(kept: readonly Verified[], perTask: number, armOrder: readonly string[]): Verified[] {
	const out: Verified[] = [];
	for (const task of [...new Set(kept.map(k => k.task))].sort()) {
		const pool = kept.filter(k => k.task === task).sort((a, b) => a.first.repeat - b.first.repeat || a.hash.localeCompare(b.hash));
		const chosen: Verified[] = [];
		const rank = (v: Verified) => armOrder.indexOf(v.first.arm);
		const arms = [...new Set(pool.map(p => p.first.arm))].sort((a, b) => armOrder.indexOf(a) - armOrder.indexOf(b));
		let round = 0;
		while (chosen.length < perTask && chosen.length < pool.length) {
			const arm = arms[round % arms.length]!;
			const next = pool.find(p => !chosen.includes(p) && p.first.arm === arm) ?? pool.filter(p => !chosen.includes(p)).sort((a, b) => rank(a) - rank(b))[0];
			if (next) chosen.push(next);
			round++;
		}
		out.push(...chosen);
	}
	return out;
}

const COPY_FROM_FIXTURE = ["project.json", "factory/goal.json", "checks/factory-repro.mjs"];

export interface ManifestEntry { id: string; task: string; file: string; hash: string; provenance: Provenance; alsoSeenIn: Provenance[] }
export interface Manifest { schemaVersion: 1; source: string; project: string; perTask: number; entries: ManifestEntry[]; note: string }

export const recoveryId = (task: string, hash: string) => `rec-${task}-${hash.slice(0, 8)}`;
/** The candidate file gets a unique name so every task shares one fixtures folder (the public reproducer takes the only rtl file). */
export const recoveryFile = (file: string, hash: string) => `${path.posix.dirname(file)}/${path.posix.basename(file, ".sv")}_r${hash.slice(0, 8)}.sv`;

export interface WriteOptions { layout: Layout; frozen: Layout; project: string; source: string; perTask: number; selected: readonly Verified[] }

/** Write the development project. Only the frozen project's public inputs and its private tb are read. */
export function writeSet(opts: WriteOptions): Manifest {
	const { layout, frozen, selected } = opts;
	const old = readJson(path.join(layout.tasksRoot, "manifest.json")) as Manifest | undefined;
	for (const e of old?.entries ?? []) {
		rmSync(path.join(layout.tasksRoot, e.id), { recursive: true, force: true });
		for (const f of [e.file, `checks/${path.posix.basename(e.file)}`]) rmSync(path.join(layout.fixtureRoot, f), { force: true });
	}
	mkdirSync(layout.tasksRoot, { recursive: true });
	for (const rel of COPY_FROM_FIXTURE) { mkdirSync(path.dirname(path.join(layout.fixtureRoot, rel)), { recursive: true }); cpSync(path.join(opts.frozen.fixtureRoot, rel), path.join(layout.fixtureRoot, rel)); }
	const entries: ManifestEntry[] = [];
	for (const v of selected) {
		const id = recoveryId(v.task, v.hash);
		const file = recoveryFile(v.file, v.hash);
		const base = path.posix.basename(file);
		const origBase = path.posix.basename(v.file);
		const source = path.join(frozen.tasksRoot, v.task);
		const task = readJson(path.join(source, "task.json"));
		const bench = `checks/${base}`;
		mkdirSync(path.join(layout.fixtureRoot, "rtl"), { recursive: true });
		writeFileSync(path.join(layout.fixtureRoot, file), v.text);
		cpSync(path.join(frozen.fixtureRoot, "checks", origBase), path.join(layout.fixtureRoot, bench));
		const dir = path.join(layout.tasksRoot, id);
		mkdirSync(dir, { recursive: true });
		writeFileSync(path.join(dir, "task.json"), JSON.stringify({
			...task, files: [file], supportFiles: [...COPY_FROM_FIXTURE, bench], publicCheck: "checks/factory-repro.mjs",
		}, null, "\t") + "\n");
		const original = readFileSync(path.join(source, "task.md"), "utf8").trimEnd();
		const text = original.split(v.file).join(file).split(origBase).join(base);
		writeFileSync(path.join(dir, "task.md"), `${text}\n\nAn earlier attempt at this repair is already in \`${file}\`; the public reproducer still fails on it. Continue from the file as it is.\n`);
		// The private judge: everything under check/ except the reference edits, which must never reach a solver.
		cpSync(path.join(source, "check"), path.join(dir, "check"), { recursive: true, filter: f => path.basename(f) !== "reference" });
		entries.push({ id, task: v.task, file, hash: v.hash, provenance: v.first, alsoSeenIn: v.alsoFrom });
	}
	const manifest: Manifest = {
		schemaVersion: 1, source: opts.source, project: opts.project, perTask: opts.perTask, entries,
		note: "Development recovery set. Every start file compiles and fails the public reproducer. Same task text, public checks and private judge as the frozen project; do not tune on it as held-out data.",
	};
	writeFileSync(path.join(layout.tasksRoot, "manifest.json"), JSON.stringify(manifest, null, "\t") + "\n");
	return manifest;
}

export function summary(unique: readonly Unique[], kept: readonly Verified[], rejected: readonly Rejected[], selected: readonly Verified[], skipped: Record<string, number>, total: number): string {
	const L = [`harvested ${total} candidate(s); ${unique.length} unique per task; verified: ${kept.length} compile and fail the public reproducer, rejected ${rejected.length}.`];
	const why: Record<string, number> = {}; for (const r of rejected) why[r.why] = (why[r.why] ?? 0) + 1;
	L.push(`rejected by public check: ${JSON.stringify(why)}`, `skipped while harvesting: ${JSON.stringify(skipped)}`, "", "task | verified unique | primary arms | selected");
	for (const task of [...new Set(kept.map(k => k.task))].sort()) {
		const mine = kept.filter(k => k.task === task);
		const arms: Record<string, number> = {}; for (const m of mine) arms[m.first.arm] = (arms[m.first.arm] ?? 0) + 1;
		L.push(`${task} | ${mine.length} | ${JSON.stringify(arms)} | ${selected.filter(s => s.task === task).map(s => `${s.first.arm}-r${s.first.repeat}`).join(", ")}`);
	}
	const byArm: Record<string, number> = {}; for (const s of selected) byArm[s.first.arm] = (byArm[s.first.arm] ?? 0) + 1;
	L.push("", `selected ${selected.length} over ${new Set(selected.map(s => s.task)).size} task(s); by primary arm ${JSON.stringify(byArm)}`);
	return L.join("\n");
}

export async function main(argv: string[]): Promise<void> {
	const { values } = parseArgs({ args: argv, options: {
		runs: { type: "string" }, arms: { type: "string", default: "on,raw,cheap,off" }, repeats: { type: "string", default: "3" }, "per-task": { type: "string", default: "2" },
		tasks: { type: "string" }, write: { type: "boolean", default: false },
	} });
	if (!values.runs) throw Error("Pass --runs <sweep dir> (for example runs/r6-20261210).");
	const runs = path.resolve(values.runs);
	const arms = values.arms!.split(",").map(s => s.trim()).filter(Boolean);
	const perTask = Number(values["per-task"]);
	if (!Number.isInteger(perTask) || perTask < 1) throw Error("--per-task must be a positive integer.");
	const frozen: Layout = { tasksRoot: path.join(evalRoot, "tasks", "rtl-debug"), fixtureRoot: path.join(evalRoot, "fixtures", "rtl-debug") };
	const layout: Layout = { tasksRoot: path.join(evalRoot, "tasks", "rtl-recovery"), fixtureRoot: path.join(evalRoot, "fixtures", "rtl-recovery") };
	const env = toolEnv();
	if (!iverilogAvailable(env)) throw Error("iverilog is not on PATH (and C:/iverilog/bin is missing); it is required to verify candidates.");
	const src: HarvestSource = { runs, arms, repeats: Number(values.repeats), fixtureRoot: frozen.fixtureRoot, tasksRoot: path.join(evalRoot, "tasks"), project: "rtl-debug", ...(values.tasks ? { tasks: values.tasks.split(",") } : {}) };
	const { candidates, skipped } = harvest(src);
	const unique = dedupe(candidates);
	const { kept, rejected } = verify(unique, src, env);
	const selected = select(kept, perTask, arms);
	console.log(summary(unique, kept, rejected, selected, skipped, candidates.length));
	if (!values.write) { console.log("\nDry run: nothing written. Add --write to create examples/eval/tasks/rtl-recovery and examples/eval/fixtures/rtl-recovery."); return; }
	const manifest = writeSet({ layout, frozen, project: "rtl-recovery", source: path.relative(path.resolve(evalRoot, "..", ".."), runs).replace(/\\/g, "/"), perTask, selected });
	// Re-verify what was written, from the written files.
	const bad = manifest.entries.filter(e => runPublic(path.join(layout.fixtureRoot, "checks", "factory-repro.mjs"), path.join(layout.fixtureRoot, "checks", path.posix.basename(e.file)), path.posix.basename(e.file), readFileSync(path.join(layout.fixtureRoot, e.file), "utf8"), env).kind !== "fail");
	if (bad.length) throw Error("Written candidates no longer fail the public reproducer: " + bad.map(b => b.id).join(", "));
	console.log(`\nWrote ${manifest.entries.length} task(s) under ${path.relative(process.cwd(), layout.tasksRoot)} (manifest.json lists provenance).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2));
