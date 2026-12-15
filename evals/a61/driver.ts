#!/usr/bin/env -S npx tsx
// A6.1 experiment driver: direct agent vs factory from the same clean start. See README.md.
//   npx tsx evals/a61/driver.ts --mode dry-run [--out <dir>]      offline, fake model, fixture Vivado reports; no network, no Vivado
//   A61_LIVE=1 npx tsx evals/a61/driver.ts --mode live --out <dir> --matrix smoke|scored [--allow-dirty]
//   npx tsx evals/a61/driver.ts --mode report --out <dir>
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { closeSync, cpSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { cp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { discoverTools } from "../../src/autonomous/create-run.ts";
import { findEvaluatorLeaks, takeInventory } from "../../src/autonomous/clean-start.ts";
import { deliver, type AgentHooks, type DeliveryResult, type ScriptedInputs } from "../../src/autonomous/deliver.ts";
import { totalRequests } from "../../src/trace-ledger.ts";
import { PLAN_TASK } from "../../src/autonomous/agent-hooks.ts";
import { gradeTrial, type Grade } from "./grade.ts";
import { evaluatorDir as controlEvaluatorDir, fakeVivado, hangingAgent, mockDirectAgent, mockFactoryHooks, staleBitInFailedBuild } from "./mock.ts";

const root = resolve(import.meta.dirname, "../..");
const protocol = JSON.parse(readFileSync(join(import.meta.dirname, "protocol.json"), "utf8")) as Protocol;
const benchmarkDir = join(root, protocol.benchmark);
const evaluatorDir = join(benchmarkDir, "evaluator");
const LOCK = join(root, "runs", ".local-model.lock");

interface Protocol {
	benchmark: string; checkerBackend: string; model: { server: string };
	arms: { direct: { agent: string; tools: string[]; deliverables: string[] }; factory: { planAuthoring: "staged" | "single" } };
	budgets: { wallSecondsPerTrial: number; maxRequestsPerTrial: number; maxAttempts: number; watchdogGraceSeconds: number };
	design: { smokePairs: number; scoredPairs: number; order: string[] };
}
type Arm = "direct" | "factory";
type Mode = "dry-run" | "live";
interface TrialSpec { id: string; pair: string; arm: Arm; scored: boolean }
interface TrialResult {
	id: string; pair: string; arm: Arm; scored: boolean; mock: boolean; kind: "trial" | "control" | "stale" | "watchdog";
	revision: string; command: string; startInputHash: string | null; startFiles: number;
	stageReached: string | null; firstFailingStage: string | null; firstFailure: string | null; endReason: string;
	label: string | null; grade: Grade | null; requests: number | null; requestsIncomplete: boolean; outputTokens: number | null;
	elapsedSec: number; agentSec: number | null; startedAt: string; infraEvents: string[];
}

const { values } = parseArgs({ options: { mode: { type: "string" }, out: { type: "string" }, matrix: { type: "string" }, "allow-dirty": { type: "boolean" }, "config-local": { type: "string" }, server: { type: "string" } } });
const mode = values.mode;
const sha = (s: string | Uint8Array) => createHash("sha256").update(s).digest("hex");
const git = (...a: string[]) => spawnSync("git", a, { cwd: root, encoding: "utf8" }).stdout.trim();

// ---------- lock, held for the whole live batch ----------
let held = false;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function acquire(): Promise<void> {
	mkdirSync(dirname(LOCK), { recursive: true });
	for (;;) {
		try { const fd = openSync(LOCK, "wx"); writeSync(fd, `a61 pid=${process.pid} ${new Date().toISOString()}\n`); closeSync(fd); held = true; return; }
		catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; console.log("model lock busy:", readFileSync(LOCK, "utf8").trim(), "- retry in 30 s"); await sleep(30000); }
	}
}
function release(): void { if (held) { try { unlinkSync(LOCK); } catch { /* already gone */ } held = false; } }
process.on("SIGINT", () => { release(); process.exit(130); });
process.on("exit", release);

// ---------- freezing ----------
async function freeze(out: string, live: boolean, allowDirty: boolean): Promise<Record<string, unknown>> {
	const file = join(out, "protocol.frozen.json");
	const dirty = git("status", "--short", "--", "src", "agents", "config.json").split("\n").filter(Boolean);
	const revision = git("rev-parse", "HEAD");
	const protocolSha = sha(readFileSync(join(import.meta.dirname, "protocol.json")));
	const { values: v } = { values };
	let model: Record<string, unknown> = { server: null, note: "dry run: no model" };
	if (live) {
		const { loadConfig } = await import("../../src/config.ts");
		const server = v.server ?? protocol.model.server;
		const cfg = await loadConfig(root, v["config-local"]);
		const settings = cfg.servers[server];
		if (!settings) throw new Error(`server ${server} is not configured`);
		const { apiKey: _omit, ...publicSettings } = settings;
		const tags = await fetch(settings.baseUrl.replace(/\/v1\/?$/, "") + "/api/tags").then(r => r.json()).catch(() => null) as { models?: { name: string; digest: string }[] } | null;
		model = { server, settings: publicSettings, digest: tags?.models?.find(m => m.name === settings.model || m.name === settings.model + ":latest")?.digest ?? "unknown" };
	}
	const frozen = { revision, dirty, protocolSha, model, tools: discoverTools(), checkerBackend: protocol.checkerBackend, budgets: protocol.budgets, publicInputs: (await takeInventory(benchmarkDir)).files.filter(f => /^(SPEC\.md|board-facts\.json|benchmark\.json)$/.test(f.path)), live, frozenAt: new Date().toISOString() };
	if (existsSync(file)) {
		const old = JSON.parse(readFileSync(file, "utf8")) as typeof frozen;
		if (old.revision !== revision || old.protocolSha !== protocolSha || JSON.stringify(old.dirty) !== JSON.stringify(dirty) || JSON.stringify((old.model as { digest?: string }).digest) !== JSON.stringify((model as { digest?: string }).digest))
			throw new Error("The frozen revision, protocol or model digest changed since this output folder started. Start a new --out folder: the scored matrix restarts.");
		return old;
	}
	if (live && dirty.length && !allowDirty) throw new Error(`Uncommitted changes in src/agents/config.json: ${dirty.join(", ")}. Commit them, or pass --allow-dirty to record them in the frozen manifest.`);
	writeFileSync(file, JSON.stringify(frozen, null, "\t") + "\n");
	return frozen;
}

// ---------- direct arm ----------
function directTask(deliverables: string[]): string {
	return [
		"Deliver a complete FPGA design from the written specification: read spec/SPEC.md, spec/board-facts.json and requirements.json. Use only the approved board facts. Choose your own steps.",
		"Deliverables, written into this folder:", ...deliverables.map(d => "- " + d),
		"Architecture plan (write it to plan.json in this folder; the harness binds it to the approved target and hashes). " + PLAN_TASK,
		"Success is judged outside this folder by independent simulation, Vivado implementation with non-negative setup and hold slack, a bitstream, and a clean rebuild. Do not edit spec/ or requirements.json. Finish with a one-paragraph statement of what you checked.",
	].join("\n");
}

interface TrialContext { mock: boolean; live: boolean; out: string; trialDir: string; signal: AbortSignal; server: string; configLocal?: string }

async function directHooks(tc: TrialContext): Promise<AgentHooks & { agentSeconds: () => number }> {
	const scratch = join(tc.trialDir, "direct-scratch");
	let seconds = 0;
	return {
		agentSeconds: () => seconds,
		async authorPlan(ctx) {
			rmSync(scratch, { recursive: true, force: true });
			await mkdir(scratch, { recursive: true });
			await cp(join(ctx.workspace, "spec"), join(scratch, "spec"), { recursive: true });
			await cp(join(ctx.runDir, "requirements.json"), join(scratch, "requirements.json"));
			const t = Date.now();
			if (tc.mock === "hang" as unknown) await hangingAgent(tc.signal);
			else if (tc.mock) await mockDirectAgent(scratch, tc.signal);
			else {
				const { runAgent, loadConfig } = await import("../../src/index.ts") as unknown as { runAgent: typeof import("../../src/agent.ts").runAgent; loadConfig: typeof import("../../src/config.ts").loadConfig };
				const cfg = await loadConfig(root, tc.configLocal);
				const r = await runAgent({
					agentDir: join(root, "agents", protocol.arms.direct.agent), workspace: scratch, task: directTask(protocol.arms.direct.deliverables),
					server: cfg.servers[tc.server]!, serverName: tc.server, servers: cfg.servers, escalate: false, commands: cfg.commands, runsDir: join(tc.trialDir, "direct-runs"),
					overrides: { tools: protocol.arms.direct.tools, maxTurns: protocol.budgets.maxRequestsPerTrial }, maxSeconds: ctx.remainingSeconds, signal: tc.signal, configLocalPath: tc.configLocal,
				});
				writeFileSync(join(tc.trialDir, "direct-agent-end.json"), JSON.stringify({ reason: r.reason, modelCalls: r.modelCalls, outputTokens: r.outputTokens, error: r.error }, null, "\t"));
			}
			seconds += (Date.now() - t) / 1000;
			if (!existsSync(join(scratch, "plan.json"))) throw new Error("The direct agent finished without writing plan.json.");
			await mkdir(join(ctx.workspace, "design"), { recursive: true });
			await cp(join(scratch, "plan.json"), join(ctx.workspace, "design/plan.json"));
		},
		async authorChecker(ctx) {
			const src = join(scratch, "checks");
			const files = existsSync(src) ? (await readdir(src)).filter(f => /_tb\.sv$/.test(f)) : [];
			if (!files.length) throw new Error("The direct agent wrote no checks/<gate>_tb.sv.");
			await mkdir(join(ctx.workspace, "checks"), { recursive: true });
			for (const f of files) await cp(join(src, f), join(ctx.workspace, "checks", f));
		},
		async generateRtl(ctx) {
			for (const dir of ["rtl", "sim"]) if (existsSync(join(scratch, dir))) await cp(join(scratch, dir), join(ctx.workspace, dir), { recursive: true });
		},
	};
}

async function factoryHooks(tc: TrialContext): Promise<AgentHooks> {
	if (tc.mock) return mockFactoryHooks();
	const { createModelHooks } = await import("../../src/autonomous/agent-hooks.ts");
	return createModelHooks({ root, server: tc.server, configLocalPath: tc.configLocal, signal: tc.signal, planAuthoring: protocol.arms.factory.planAuthoring });
}

function traceDirs(dir: string): string[] {
	const found: string[] = [];
	const walk = (d: string) => { if (!existsSync(d)) return; for (const e of readdirSync(d, { withFileTypes: true })) { if (!e.isDirectory()) continue; const p = join(d, e.name); if (existsSync(join(p, "trace.jsonl"))) found.push(p); else walk(p); } };
	walk(dir);
	return found;
}

// ---------- one trial ----------
interface TrialOptions { kind?: TrialResult["kind"]; hooks?: "direct" | "factory" | "none" | "hang"; scripted?: ScriptedInputs; gateBefore?: Parameters<typeof deliver>[0]["gateBefore"]; rebuildBefore?: Parameters<typeof deliver>[0]["rebuildBefore"]; wallSeconds?: number; graceSeconds?: number }

async function runTrial(spec: TrialSpec, tc: Omit<TrialContext, "trialDir" | "signal">, frozen: Record<string, unknown>, o: TrialOptions = {}): Promise<TrialResult> {
	const trialDir = join(tc.out, "trials", spec.id);
	const resultFile = join(trialDir, "result.json");
	if (existsSync(resultFile)) { console.log("resume: keeping complete", spec.id); return JSON.parse(readFileSync(resultFile, "utf8")) as TrialResult; }
	if (existsSync(trialDir)) { console.log(`partial trial ${spec.id} (no result.json) discarded and rerun from scratch`); rmSync(trialDir, { recursive: true, force: true }); }
	mkdirSync(trialDir, { recursive: true });
	const runDir = join(trialDir, "run");
	const ctl = new AbortController();
	const wall = o.wallSeconds ?? protocol.budgets.wallSecondsPerTrial;
	let watchdog = false;
	const timer = setTimeout(() => { watchdog = true; ctl.abort(); }, (wall + (o.graceSeconds ?? protocol.budgets.watchdogGraceSeconds)) * 1000);
	const c: TrialContext = { ...tc, trialDir, signal: ctl.signal };
	const useHooks = o.hooks ?? spec.arm;
	let agentSeconds: (() => number) | undefined;
	let hooks: AgentHooks | undefined;
	if (useHooks === "direct" || useHooks === "hang") { const h = await directHooks(useHooks === "hang" ? { ...c, mock: "hang" as unknown as boolean } : c); hooks = h; agentSeconds = h.agentSeconds; }
	else if (useHooks === "factory") hooks = await factoryHooks(c);
	const command = `npx tsx evals/a61/driver.ts --mode ${tc.live ? "live" : "dry-run"} (trial ${spec.id}, arm ${spec.arm}${o.scripted ? ", scripted control" : ""})`;
	const started = Date.now();
	const log: string[] = [];
	let result: DeliveryResult;
	try {
		result = await deliver({ benchmarkDir, evaluatorDir, runDir, scripted: o.scripted, hooks, vivadoLog: join(trialDir, "vivado.log"), tools: (frozen.tools as Record<string, string>), gateBefore: o.gateBefore, rebuildBefore: o.rebuildBefore, log: l => { log.push(l); console.log("   " + l); } });
	} finally { clearTimeout(timer); }
	writeFileSync(join(trialDir, "driver.log"), log.join("\n") + "\n");
	const grade = await gradeTrial(runDir, evaluatorDir, { scriptedControl: !!o.scripted });
	const manifest = existsSync(join(runDir, "manifest.json")) ? JSON.parse(readFileSync(join(runDir, "manifest.json"), "utf8")) as { inputHash: string; inventory: unknown[] } : null;
	const traces = totalRequests(traceDirs(trialDir).map(traceDir => ({ traceDir })));
	const stagesOk = result.stages.filter(s => s.status === "ok" && s.id !== "classify");
	const failed = result.stages.find(s => s.status === "failed" && s.id !== "classify");
	const mockTrial = tc.mock;
	const res: TrialResult = {
		id: spec.id, pair: spec.pair, arm: spec.arm, scored: spec.scored && !mockTrial && !o.scripted, mock: mockTrial, kind: o.kind ?? "trial",
		revision: frozen.revision as string, command, startInputHash: manifest?.inputHash ?? null, startFiles: manifest?.inventory.length ?? 0,
		stageReached: stagesOk.at(-1)?.id ?? null, firstFailingStage: result.firstFailingStage, firstFailure: failed?.detail.split("\n")[0] ?? null,
		endReason: watchdog ? "watchdog" : result.termination, label: mockTrial ? `mock(${result.label?.label ?? "none"})` : result.label?.label ?? null,
		grade: mockTrial ? { ...grade, autonomousCounts: false } : grade, requests: traces.attempts.length ? traces.total : null, requestsIncomplete: traces.incomplete, outputTokens: traces.outputTokens,
		elapsedSec: Math.round((Date.now() - started) / 100) / 10, agentSec: agentSeconds ? Math.round(agentSeconds() * 10) / 10 : null, startedAt: new Date(started).toISOString(), infraEvents: [],
	};
	writeFileSync(resultFile, JSON.stringify(res, null, "\t") + "\n");
	return res;
}

// ---------- matrix ----------
function matrix(which: string): TrialSpec[] {
	const pair = (p: string, scored: boolean, first: Arm): TrialSpec[] => (first === "direct" ? ["direct", "factory"] as const : ["factory", "direct"] as const).map(arm => ({ id: `${p}-${arm}`, pair: p, arm, scored }));
	const smoke = pair("smoke", false, "direct");
	const scored = [pair("pair1", true, "factory"), pair("pair2", true, "direct"), pair("pair3", true, "factory")].flat();
	return which === "smoke" ? smoke : which === "scored" ? scored : [...smoke, ...scored];
}

async function health(server: string, configLocal?: string): Promise<{ ok: boolean; detail: string }> {
	const { loadConfig } = await import("../../src/config.ts");
	const s = (await loadConfig(root, configLocal)).servers[server]!;
	try {
		const r = await fetch(s.baseUrl.replace(/\/+$/, "") + "/chat/completions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: s.model, messages: [{ role: "user", content: "hi" }], max_tokens: 1, ...(s.extra ?? {}) }), signal: AbortSignal.timeout(180000) });
		return { ok: r.ok, detail: `HTTP ${r.status}` };
	} catch (e) { return { ok: false, detail: String(e) }; }
}

async function live(): Promise<void> {
	if (process.env.A61_LIVE !== "1") { console.error("Refusing to run live: set A61_LIVE=1. This mode sends requests to the model server and runs Vivado."); process.exit(2); }
	const out = resolve(values.out ?? "");
	if (!values.out) { console.error("--out <new or resumable folder> is required."); process.exit(2); }
	const which = values.matrix ?? "";
	if (!["smoke", "scored", "all"].includes(which)) { console.error("--matrix smoke|scored|all is required."); process.exit(2); }
	mkdirSync(out, { recursive: true });
	const server = values.server ?? protocol.model.server;
	await acquire();
	try {
		const frozen = await freeze(out, true, !!values["allow-dirty"]);
		const results: TrialResult[] = [];
		for (const spec of matrix(which)) {
			const infra: string[] = [];
			let h = await health(server, values["config-local"]);
			for (let k = 0; !h.ok && k < 3; k++) { infra.push(`health check failed before ${spec.id}: ${h.detail}`); await sleep(30000); h = await health(server, values["config-local"]); }
			if (!h.ok) { console.error("Model server unhealthy; stopping the batch. Infrastructure events:", infra); break; }
			const r = await runTrial(spec, { mock: false, live: true, out, server, configLocal: values["config-local"] }, frozen);
			r.infraEvents = infra;
			writeFileSync(join(out, "trials", spec.id, "result.json"), JSON.stringify(r, null, "\t") + "\n");
			results.push(r);
			console.log(`${spec.id}: stage ${r.stageReached}, verified ${r.grade?.verified}, end ${r.endReason}, requests ${r.requests}`);
		}
		report(out);
	} finally { release(); }
}

function report(out: string): void {
	const dir = join(out, "trials");
	const all = existsSync(dir) ? readdirSync(dir).filter(d => existsSync(join(dir, d, "result.json"))).map(d => JSON.parse(readFileSync(join(dir, d, "result.json"), "utf8")) as TrialResult) : [];
	const scored = all.filter(r => r.scored && !r.mock);
	const lines = ["arm      trials verified functional timing rebuild requests outTokens elapsedSec"];
	for (const arm of ["direct", "factory"] as const) {
		const t = scored.filter(r => r.arm === arm);
		const sum = (f: (r: TrialResult) => number | null) => t.reduce((a, r) => a + (f(r) ?? 0), 0);
		lines.push(`${arm.padEnd(8)} ${String(t.length).padStart(6)} ${String(t.filter(r => r.grade?.autonomousCounts).length).padStart(8)} ${String(t.filter(r => r.grade?.functionalPass).length).padStart(10)} ${String(t.filter(r => r.grade?.timingClean).length).padStart(6)} ${String(t.filter(r => r.grade?.rebuildVerified).length).padStart(7)} ${String(sum(r => r.requests)).padStart(8)} ${String(sum(r => r.outputTokens)).padStart(9)} ${String(Math.round(sum(r => r.elapsedSec))).padStart(10)}`);
	}
	lines.push(`excluded from the table: ${all.length - scored.length} (smoke, mock, control)`, "Cost per verified delivery = requests (or tokens) / verified; undefined when verified is 0.");
	for (const r of all) lines.push(`  ${r.id}${r.mock ? " [mock]" : ""}: stage ${r.stageReached}, first failure ${r.firstFailingStage ?? "-"}, end ${r.endReason}, label ${r.label}, verified ${r.grade?.verified}`);
	console.log(lines.join("\n"));
	writeFileSync(join(out, "report.txt"), lines.join("\n") + "\n");
}

// ---------- dry run ----------
async function dryRun(): Promise<void> {
	process.env.FACTORY_VIVADO = "C:/nonexistent/vivado-for-tests.bat"; // never reach the real Vivado
	const out = resolve(values.out ?? join(root, "runs", "a61-dry-run"));
	rmSync(out, { recursive: true, force: true });
	mkdirSync(out, { recursive: true });
	const frozen = await freeze(out, false, true);
	const tc = { mock: true, live: false, out, server: "mock" };
	const failures: string[] = [];
	const expect = (ok: boolean, what: string) => { console.log(`${ok ? "PASS" : "FAIL"} ${what}`); if (!ok) failures.push(what); };
	if ((frozen.tools as Record<string, string>).iverilog === "unavailable") { console.log("SKIP: iverilog unavailable, the simulation gates cannot run."); process.exit(0); }
	const gb = fakeVivado("AAAA", "10:00:00"), rb = fakeVivado("BBBB", "10:05:00");

	// 1. both arms end to end with the fake model, in the smoke order
	const direct = await runTrial({ id: "dry-direct", pair: "dry", arm: "direct", scored: true }, tc, frozen, { gateBefore: gb, rebuildBefore: rb });
	const factory = await runTrial({ id: "dry-factory", pair: "dry", arm: "factory", scored: true }, tc, frozen, { gateBefore: gb, rebuildBefore: rb });
	for (const r of [direct, factory]) {
		expect(r.stageReached === "rebuild" && r.firstFailingStage === null, `${r.arm} arm (mock model) reaches rebuild`);
		expect(r.grade?.verified === true, `${r.arm} arm graded verified by the shared grader`);
		expect(r.mock && !r.scored && r.grade?.autonomousCounts === false, `${r.arm} mock trial is never scored or counted autonomous`);
		expect((r.startFiles ?? 0) > 0 && !!r.startInputHash, `${r.arm} clean start inventoried with hashes (${r.startFiles} files)`);
	}
	expect(direct.startInputHash === factory.startInputHash, "both arms start from the identical input hash");
	expect(direct.agentSec !== null, "direct arm records agent time separately");

	// 2. scripted positive control (never autonomous)
	const map = JSON.parse(await readFile(join(controlEvaluatorDir, "scripted-control.json"), "utf8")) as { plan: string; checkers: Record<string, string> };
	const control = await runTrial({ id: "dry-control", pair: "control", arm: "factory", scored: false }, tc, frozen, {
		kind: "control", hooks: "none", gateBefore: gb, rebuildBefore: rb,
		scripted: { plan: resolve(controlEvaluatorDir, map.plan), checkers: Object.fromEntries(Object.entries(map.checkers).map(([g, f]) => [g, resolve(controlEvaluatorDir, f)])), rtlFrom: join(controlEvaluatorDir, "scripted-control.json") },
	});
	expect(control.grade?.verified === true && /scripted_control/.test(control.label ?? "") && control.grade?.autonomousCounts === false, `scripted positive control delivers and is labelled scripted_control (${control.label})`);

	// 3. stale artifact: an old bitstream copied into a failed build must not count
	const oldBit = readdirSync(join(out, "trials/dry-direct/run/workspace/.build"), { recursive: true }).map(String).find(f => f.endsWith(".bit"));
	if (!oldBit) failures.push("no old bitstream found to copy");
	else {
		const stale = await runTrial({ id: "dry-stale", pair: "stale", arm: "direct", scored: false }, tc, frozen, { kind: "stale", gateBefore: staleBitInFailedBuild(join(out, "trials/dry-direct/run/workspace/.build", oldBit)), rebuildBefore: rb });
		expect(stale.grade?.verified === false && stale.firstFailingStage !== null, `stale bitstream in a failed build is rejected (first failing stage ${stale.firstFailingStage}: ${stale.firstFailure?.slice(0, 80)})`);
	}

	// 4. leak: evaluator material in the solver workspace fails grading
	const leak = join(out, "trials/dry-factory/run/workspace/rtl/leaked_checker.sv");
	await cp(join(controlEvaluatorDir, "reference-checker/sim_core_tb.sv"), leak);
	expect((await findEvaluatorLeaks(join(out, "trials/dry-factory/run/workspace"), evaluatorDir)).length > 0, "evaluator leak scan flags a copied judge file");
	expect((await gradeTrial(join(out, "trials/dry-factory/run"), evaluatorDir)).verified === false, "grading rejects a run whose workspace holds evaluator material");
	rmSync(leak);

	// 5. watchdog and resume
	const hang = await runTrial({ id: "dry-hang", pair: "hang", arm: "direct", scored: false }, tc, frozen, { kind: "watchdog", hooks: "hang", wallSeconds: 1, graceSeconds: 0.5 });
	expect(hang.endReason === "watchdog" && hang.grade?.verified === false, `a model that never answers is stopped by the watchdog (${hang.endReason})`);
	const again = await runTrial({ id: "dry-direct", pair: "dry", arm: "direct", scored: true }, tc, frozen);
	expect(again.startedAt === direct.startedAt, "a completed trial is kept on resume");
	expect(matrix("all").map(t => t.id).join() === "smoke-direct,smoke-factory,pair1-factory,pair1-direct,pair2-direct,pair2-factory,pair3-factory,pair3-direct", "matrix is 1 smoke + 3 scored pairs, order alternating");
	report(out);
	console.log(failures.length ? `\nDRY RUN FAILED: ${failures.join("; ")}` : "\nDRY RUN OK");
	process.exit(failures.length ? 1 : 0);
}

if (mode === "dry-run") await dryRun();
else if (mode === "live") await live();
else if (mode === "report") report(resolve(values.out ?? ""));
else { console.error("Usage: --mode dry-run | live | report (see evals/a61/README.md)"); process.exit(2); }
void cpSync; void sha;
