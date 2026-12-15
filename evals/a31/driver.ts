// A3.1 public experiment driver: author a public bench, freeze it, repair RTL against only that bench, hand both to the
// external grader. It never reads evaluator or private grader files; the grader is an external command.
//   npx tsx evals/a31/driver.ts trial --case c1-enable-ignored --arm cocotb --rep 0 --out evals/a31/work/<id> [--grader <entry.mjs>]
//   npx tsx evals/a31/driver.ts matrix --out evals/a31/work/<id> [--grader <entry.mjs>] [--dry]
// Every live model call holds runs/.local-model.lock (atomic create, retried every 30 s, removed in finally).
import { spawnSync } from "node:child_process";
import { closeSync, cpSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Agent, setGlobalDispatcher } from "undici";
import { evaluateOutput, resolveIcarus, runBench, staticGuards } from "../../src/autonomous/checker-contract.mjs";
import { sha256 } from "../../src/autonomous/clean-start.ts";
import { cocotbStaticGuards, judgeCocotbRun, resolveCocotb, runCocotbBench } from "../../src/autonomous/cocotb-backend.ts";

// Node's default 300 s headers timeout kills a non-streamed local reply that takes longer (found in smoke 3). A reply may take up to 20 minutes.
setGlobalDispatcher(new Agent({ headersTimeout: 1_200_000, bodyTimeout: 1_200_000 }));
const ROOT = resolve(import.meta.dirname, "../..");
const protocol = JSON.parse(readFileSync(join(import.meta.dirname, "protocol.json"), "utf8"));
const LOCK = join(ROOT, "runs", ".local-model.lock");
export type Arm = "sv" | "cocotb";

export async function withModelLock<T>(name: string, fn: () => Promise<T>, sleepMs = 30_000): Promise<T> {
	if (process.env.A31_LIVE !== "1") throw new Error("Live model calls are disabled. Set A31_LIVE=1 only after the lead says the shared model is free; hold the lock for the whole batch.");
	mkdirSync(join(ROOT, "runs"), { recursive: true });
	for (;;) {
		try { const fd = openSync(LOCK, "wx"); writeFileSync(fd, JSON.stringify({ name, pid: process.pid, time: new Date().toISOString() })); closeSync(fd); break; }
		catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; await new Promise((r) => setTimeout(r, sleepMs)); }
	}
	try { return await fn(); } finally { rmSync(LOCK, { force: true }); }
}

export function coreSpec(): string {
	const text = readFileSync(join(ROOT, protocol.spec.file), "utf8");
	return text.slice(text.indexOf("## Core module"), text.indexOf("## Board top")).trim();
}

let requests = 0;
let lengthHits = 0;
const finishReasons: Record<string, number> = {};
async function chat(system: string, user: string, seed: number): Promise<string> {
	const m = protocol.model;
	requests++;
	const res = await fetch(`${m.baseUrl}/chat/completions`, {
		method: "POST", headers: { "content-type": "application/json" },
		body: JSON.stringify({ model: m.model, temperature: m.temperature, seed, max_tokens: protocol.budgets.maxReplyTokens, ...m.extra, messages: [{ role: "system", content: system }, { role: "user", content: user }] }),
	});
	if (!res.ok) throw new Error(`model request failed: ${res.status}`);
	const choice = ((await res.json()) as { choices: { message: { content: string }; finish_reason?: string }[] }).choices[0]!;
	const fr = choice.finish_reason ?? "none";
	finishReasons[fr] = (finishReasons[fr] ?? 0) + 1;
	if (fr === "length") lengthHits++;
	return choice.message.content;
}
export function extractCode(reply: string, lang: "python" | "systemverilog"): string {
	const blocks = [...reply.matchAll(/```(\w*)\n([\s\S]*?)```/g)];
	const pick = blocks.find((b) => (b[1] ?? "").toLowerCase().startsWith(lang === "python" ? "py" : "s")) ?? blocks.find((b) => (b[1] ?? "").toLowerCase().startsWith("v")) ?? blocks[0];
	return (pick ? pick[2]! : reply).trim() + "\n";
}

const ids = protocol.requirements as string[];
const rules = { requirements: ids, minChecks: protocol.benchRules.minChecks, minCycles: protocol.benchRules.minCycles, minPerRequirement: protocol.benchRules.minPerRequirement };
const CONTRACT_TEXT = `Requirement IDs (use these exact strings): ${ids.join(", ")}.
The bench must evaluate every requirement at least ${rules.minPerRequirement} times, at least ${rules.minChecks} evaluations in total, and simulate at least ${rules.minCycles} clock cycles. Test the module with its default DIVIDER of 4 only. Cover reset during activity, en low for several edges, reset with en low and at least two full wraps. Compare against a reference model kept inside the bench.`;
const CONVENTION = `Convention (both languages): the design under test is the module led_pattern with exactly the interface in the specification (parameter DIVIDER default 4, ports clk, rst, en, leds). A failing evaluation must be reported as a line containing "CHECK <ID> FAIL", and a run that checked nothing is not a pass.`;
const SV_API = `Write one SystemVerilog file with top module ${protocol.benchRules.top} (no ports) that instantiates led_pattern once. It prints, through $display, one line "CHECK <ID> PASS evals=<n>" or "CHECK <ID> FAIL evals=<n> <detail>" per requirement, then exactly once "TB_DONE checks=<total evals> fails=<failed evals> cycles=<clock cycles>", and calls $finish once right after it. Do not use plusargs, $system, $fopen, $readmem, $dump, include or SKIP text. Count evaluations yourself. Write only a testbench: the file contains the module ${protocol.benchRules.top} and nothing else. Never declare, copy or redeclare the module led_pattern; it is supplied separately and the bench only instantiates it.
Minimal skeleton (structure only):
\`\`\`systemverilog
module ${protocol.benchRules.top};
  logic clk = 0, rst, en; wire [3:0] leds;
  led_pattern dut (.clk(clk), .rst(rst), .en(en), .leds(leds));
  always #5 clk = ~clk;
  initial begin
    // drive inputs, evaluate, print CHECK lines
    $display("TB_DONE checks=%0d fails=%0d cycles=%0d", 0, 0, 0);
    $finish;
  end
endmodule
\`\`\``;
const PY_API = `Write one Python cocotb file. Imports: cocotb, cocotb.triggers (RisingEdge, Timer), random/math if needed, and "from bench_contract import check, start_clock". The DUT top is led_pattern. Call start_clock(dut.clk) once per test, drive dut.rst and dut.en with .value, wait with await RisingEdge(dut.clk) then await Timer(1, "ns"), read outputs with int(dut.leds.value), and record every evaluation with check("<ID>", condition, "detail"). Only check() results count; do not print, open files or import other modules. Keep a reference model in Python. A failed check() is counted and the test keeps running; the test is reported as failed at its end.
Every test must use exactly this signature, with the dut argument (structure only):
\`\`\`python
@cocotb.test()
async def test_name(dut):
    start_clock(dut.clk)
    ...
\`\`\``;

/** Exception and traceback lines from a bench run, trimmed, for author feedback. Fault-dependent lines (failed checks, assertions) are dropped. Input is backend diagnostics only. */
export function exceptionLines(diag: string, maxLines = 6, maxChars = 700): string {
	const keep = diag.split(/\r?\n/).filter((l) => /Traceback|\b\w*(Error|Exception)\b|error:|raised/.test(l) && !/AssertionError|CHECK .* FAIL|^DETAIL|RANDOM_SEED/.test(l));
	return [...new Set(keep.map((l) => l.trim()))].slice(0, maxLines).join("\n").slice(0, maxChars);
}

/** SV compile feedback: the first two error lines (paths trimmed to the file name) and the quoted source line of the first one. */
export function compileFeedback(output: string, benchText: string): string {
	const strip = (l: string) => l.replace(/^.*[\\/]([^\\/:]+\.sv):/, "$1:").trim();
	const errs = output.split(/\r?\n/).filter((l) => /error/i.test(l)).slice(0, 2).map(strip);
	if (!errs.length) return output.slice(0, 200);
	const line = Number(/\.sv:(\d+):/.exec(errs[0]!)?.[1]);
	const src = Number.isFinite(line) ? benchText.split(/\r?\n/)[line - 1] : undefined;
	return [...errs, ...(src !== undefined ? [`source line ${line}: ${src.trim()}`] : [])].join("\n");
}

interface Trial { case: string; arm: Arm; rep: number; dir: string; grader?: string }
const json = (f: string, v: unknown) => writeFileSync(f, JSON.stringify(v, null, "\t"));
const publicFiles = (rtl: string) => [rtl];

async function judgeBench(arm: Arm, benchText: string, rtl: string, workDir: string) {
	const setup = resolveCocotb();
	if (arm === "cocotb") {
		const guard = cocotbStaticGuards(benchText, rules);
		if ("error" in setup) return { ok: false, problems: [setup.error], diagnostics: setup.error, vacuous: false, ran: false };
		const run = await runCocotbBench({ benchSource: benchText, sources: publicFiles(rtl), top: "led_pattern", timeoutSec: protocol.benchRules.timeoutSec });
		const v = judgeCocotbRun(run, rules);
		const problems = [...guard, ...v.problems];
		return { ok: problems.length === 0, problems, diagnostics: run.diagnostics, vacuous: v.vacuous, ran: run.compiled };
	}
	const benchFile = join(workDir, "bench.sv");
	writeFileSync(benchFile, benchText);
	const guard = staticGuards(benchText, rules);
	const r = runBench({ bench: benchFile, top: protocol.benchRules.top, sources: publicFiles(rtl), cwd: workDir, timeoutSec: protocol.benchRules.timeoutSec, tools: resolveIcarus() });
	const v = r.compiled ? evaluateOutput(r.output, rules, r) : undefined;
	const problems = [...guard, ...(v ? v.problems : [`The bench does not compile:\n${compileFeedback(r.output, benchText)}`])];
	const lines = r.output.split(/\r?\n/).filter((l: string) => /^(CHECK .* FAIL|DETAIL|TB_DONE)|error/i.test(l)).slice(0, 10);
	return { ok: problems.length === 0, problems, diagnostics: lines.join("\n"), vacuous: !!v && v.checks === 0, ran: r.compiled };
}

export async function runTrial(t: Trial) {
	const started = Date.now();
	requests = 0; lengthHits = 0; for (const k of Object.keys(finishReasons)) delete finishReasons[k];
	mkdirSync(t.dir, { recursive: true });
	const caseRtl = join(ROOT, protocol.casesDir, t.case, "led_pattern.sv");
	const rtl = join(t.dir, "rtl", "led_pattern.sv");
	mkdirSync(join(t.dir, "rtl"), { recursive: true });
	cpSync(caseRtl, rtl);
	const seed = protocol.model.seedPerRepetition[t.rep];
	const spec = coreSpec();
	const lang = t.arm === "cocotb" ? "python" : "systemverilog";
	const system = `You write self-checking public testbenches for a synthesizable module. ${CONVENTION}\n${t.arm === "cocotb" ? PY_API : SV_API}\n${CONTRACT_TEXT}\nReply with one fenced code block and nothing else.`;
	let feedback = "";
	let benchText = "";
	const authoring: unknown[] = [];
	let status: { ok: boolean; problems: string[]; diagnostics: string; vacuous: boolean; ran: boolean } | undefined;
	for (let a = 0; a < protocol.budgets.authorAttempts; a++) {
		const reply = await chat(system, `Specification:\n\n${spec}\n\nModule under test interface: led_pattern #(parameter int DIVIDER = 4)(input logic clk, rst, en, output logic [3:0] leds).${feedback}`, seed + a);
		benchText = extractCode(reply, lang);
		status = await judgeBench(t.arm, benchText, rtl, t.dir);
		authoring.push({ attempt: a + 1, runnable: status.ran, problems: status.problems.length, vacuous: status.vacuous });
		// Authoring feedback is limited to rules and compile/run problems that do not depend on the fault: a faulty RTL may fail checks.
		const structural = status.problems.filter((p) => !/FAILED|reports \d+ failed|failures|CHECK .* FAIL/.test(p));
		if (structural.length === 0) break;
		const exc = exceptionLines(status.diagnostics);
		feedback = `\n\nYour previous bench was rejected:\n${structural.slice(0, 6).map((p) => `- ${p.slice(0, 600)}`).join("\n")}${exc ? `\nError lines from running it:\n${exc}` : ""}\nFix these and reply with the complete bench.`;
	}
	// Freeze the bench before any repair.
	const frozen = join(t.dir, "bench");
	mkdirSync(frozen, { recursive: true });
	const benchName = t.arm === "cocotb" ? "public_bench.py" : "bench.sv";
	writeFileSync(join(frozen, benchName), benchText);
	if (t.arm === "cocotb") { writeFileSync(join(frozen, "test_led_pattern.py"), benchText); cpSync(join(ROOT, "src/autonomous/cocotb/bench_contract.py"), join(frozen, "bench_contract.py")); }
	json(join(frozen, "manifest.json"), { lang: t.arm, file: benchName, sha256: sha256(benchText), top: t.arm === "cocotb" ? "led_pattern" : protocol.benchRules.top, frozenAt: new Date().toISOString() });
	const benchSha = sha256(benchText);

	const repairLog: unknown[] = [];
	let current = readFileSync(rtl, "utf8");
	let last = await judgeBench(t.arm, benchText, rtl, t.dir);
	let attemptsUsed = 0;
	for (let r = 0; r < protocol.budgets.repairAttempts && !last.ok; r++) {
		const diag = [...last.problems.slice(0, 6), last.diagnostics].filter(Boolean).join("\n").slice(0, 2500);
		const reply = await chat(`You repair a SystemVerilog module so it meets its specification. Change only what is wrong; keep every other behavior. Reply with the complete corrected module in one \`\`\`systemverilog block.`,
			`Specification:\n\n${spec}\n\nCurrent RTL:\n\`\`\`systemverilog\n${current}\`\`\`\n\nOutput of the public testbench on this RTL:\n${diag}`, seed + 50 + r);
		current = extractCode(reply, "systemverilog");
		writeFileSync(rtl, current);
		attemptsUsed++;
		last = await judgeBench(t.arm, benchText, rtl, t.dir);
		repairLog.push({ attempt: r + 1, benchOk: last.ok, problems: last.problems.length });
	}
	const finalRtl = join(t.dir, "final", "led_pattern.sv");
	mkdirSync(join(t.dir, "final"), { recursive: true });
	writeFileSync(finalRtl, current);
	if (sha256(readFileSync(join(frozen, benchName), "utf8")) !== benchSha) throw new Error("frozen bench changed during repair");
	const record: Record<string, unknown> = {
		case: t.case, arm: t.arm, rep: t.rep, benchSha256: benchSha, authoring, benchRunnableAtFreeze: !!(authoring.at(-1) as { runnable: boolean }).runnable,
		publicBenchPassAtEnd: last.ok, repairAttempts: attemptsUsed, repairLog, requests, lengthHits, finishReasons: { ...finishReasons }, seconds: Math.round((Date.now() - started) / 1000),
	};
	if (t.grader) { const g = grade(t.grader, frozen, t.arm, finalRtl); record.grade = g; record.score = scoreTrial(g); }
	json(join(t.dir, "trial.json"), record);
	return record;
}

/** Predeclared scoring rule (protocol.json scoringRule). Usable = runs and accepts the known-good design; unusable counts 0 faults, stays in the denominator. */
export function scoreTrial(g: { bench?: { runnable?: boolean; acceptsGood?: boolean; faultsDetected?: string[]; raceSuspect?: boolean }; rtl?: { pass?: boolean } }) {
	const usable = !!g.bench?.runnable && !!g.bench?.acceptsGood;
	return { usableBench: usable, faultsCaught: usable ? (g.bench!.faultsDetected ?? []).length : 0, faultsCaughtExclOverlap: usable ? (g.bench!.faultsDetected ?? []).filter((f) => f !== "div_plus1" && f !== "rp_en_beats_reset").length : 0, raceSuspect: usable ? !!g.bench!.raceSuspect : null, independentRepairPass: !!g.rtl?.pass };
}

/** Per arm: trials, usable benches, independent repair passes overall and split by bench usability. */
export function summarize(records: { arm: string; score: ReturnType<typeof scoreTrial> }[]) {
	const out: Record<string, unknown> = {};
	for (const arm of ["sv", "cocotb"]) {
		const r = records.filter((x) => x.arm === arm).map((x) => x.score);
		const u = r.filter((x) => x.usableBench), n = r.filter((x) => !x.usableBench);
		out[arm] = { trials: r.length, usable: u.length, faultsCaught: r.reduce((a, x) => a + x.faultsCaught, 0), faultsCaughtExclOverlap: r.reduce((a, x) => a + x.faultsCaughtExclOverlap, 0), repairPassOverall: r.filter((x) => x.independentRepairPass).length, repairPassUsableBench: `${u.filter((x) => x.independentRepairPass).length}/${u.length}`, repairPassUnusableBench: `${n.filter((x) => x.independentRepairPass).length}/${n.length}` };
	}
	return out;
}

/** Hand the frozen bench and the final RTL to the external grader command; it returns JSON on stdout. */
export function grade(entry: string, benchDir: string, arm: Arm, rtl: string) {
	const run = (args: string[]) => {
		const r = spawnSync(process.execPath, [resolve(entry), ...args, ...(args[0] === "--bench" ? ["--python", String((resolveCocotb() as { pythonExe?: string }).pythonExe ?? "")] : [])], { encoding: "utf8", timeout: 600_000, windowsHide: true });
		try { return JSON.parse(r.stdout); } catch { return { error: `grader returned no JSON (exit ${r.status}): ${(r.stderr || r.stdout).slice(0, 300)}` }; }
	};
	return { bench: run(["--bench", benchDir, "--lang", arm]), rtl: run(["--rtl", rtl]) };
}

if (process.argv[1] && basename(process.argv[1]) === "driver.ts") {
	const { positionals, values } = parseArgs({ allowPositionals: true, options: { case: { type: "string" }, arm: { type: "string" }, rep: { type: "string" }, out: { type: "string" }, grader: { type: "string" }, dry: { type: "boolean" } } });
	const out = resolve(values.out ?? join(import.meta.dirname, "work", String(Date.now())));
	if (positionals[0] === "trial") {
		const t = { case: values.case!, arm: values.arm as Arm, rep: Number(values.rep ?? 0), dir: join(out, `${values.case}-${values.arm}-r${values.rep ?? 0}`), grader: values.grader };
		console.log(JSON.stringify(await withModelLock(`a31-${t.case}-${t.arm}`, () => runTrial(t)), null, 2));
	} else if (positionals[0] === "smoke") {
		// Smoke: one case, repetition 0, both arms, one lock hold. Not part of the scored matrix.
		const c = values.case ?? "c3-divider-off-by-one";
		await withModelLock("a31-smoke", async () => { for (const arm of ["sv", "cocotb"] as Arm[]) console.log(JSON.stringify(await runTrial({ case: c, arm, rep: 0, dir: join(out, `${c}-${arm}-r0`), grader: values.grader }))); });
	} else if (positionals[0] === "matrix") {
		const plan: Trial[] = [];
		for (let rep = 0; rep < protocol.repetitions; rep++) for (const c of protocol.cases as string[]) for (const arm of (rep % 2 === 0 ? ["sv", "cocotb"] : ["cocotb", "sv"]) as Arm[]) plan.push({ case: c, arm, rep, dir: join(out, `${c}-${arm}-r${rep}`), grader: values.grader });
		if (values.dry) { for (const t of plan) console.log(`${t.case} ${t.arm} rep${t.rep}`); process.exit(0); }
		await withModelLock("a31-matrix", async () => { for (const t of plan) { if (existsSync(join(t.dir, "trial.json"))) { console.log(`skip ${t.case} ${t.arm} rep${t.rep} (done)`); continue; } rmSync(t.dir, { recursive: true, force: true }); console.log(JSON.stringify(await runTrial(t))); } });
	} else { console.error("Usage: driver.ts trial|matrix --out <dir> [--case --arm --rep] [--grader <entry>] [--dry]"); process.exit(2); }
}
