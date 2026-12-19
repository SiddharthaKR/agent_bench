// REL3-A6 V1/V2: replays of the matched GPT-OSS runs l-oss6 (invalid reproducer accepted) and l-oss3 (wrong repair
// accepted), through the real runner with scripted workers, real Icarus and an instrumented fake Vivado.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { withIcarusOnPath } from "../desktop/icarus-path.mjs";
import { existingEvidenceOnly, prepareAutoFactory, reportsUnknowns } from "../src/factory/auto.ts";
import { AUTO_DRIVER_SOURCE } from "../src/factory/auto-driver.ts";
import { factoryCandidateChanges, prepareFactoryCandidate } from "../src/factory/candidate.ts";
import { realExec } from "../src/tools/exec.ts";
import { createWorkflowRun } from "../src/workflow.ts";

const base = path.resolve(import.meta.dirname, "fixtures", "projects", "fifo-active-srcset");
const replay = path.resolve(import.meta.dirname, "fixtures", "a6-replay");
const env = withIcarusOnPath();
const hasSimulator = spawnSync("iverilog", ["-V"], { env }).status === 0;
const dirs: string[] = [];
afterEach(async () => {
	vi.unstubAllEnvs();
	await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

// The matched A6 requests: the English one is the live request; the Japanese one carries the same scope.
const requests = [
	["English", "sync_fifo accepts only 15 words: full asserts one entry early, so the 16th write is refused. Fix it, then run synthesis only. Do not generate a bitstream."],
	["Japanese", "sync_fifo が 15 ワードしか受け付けません。full が 1 エントリ早く立つため、16 番目の書き込みが拒否されます。修正して、合成のみ実行してください。ビットストリームは生成しないでください。"],
] as const;
const good = "assign full = wr_ptr[AW-1:0] == rd_ptr[AW-1:0] && wr_ptr[AW] != rd_ptr[AW];";
const sha = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

/** A disposable copy of the frozen fixture with the A6 defect injected, as the live trials prepared it. */
async function a6Project(scoreboard: boolean, edit: (bench: string) => string = (bench) => bench): Promise<string> {
	const dir = await mkdtemp(path.join(tmpdir(), "a6-replay-"));
	dirs.push(dir);
	const root = path.join(dir, "my project");
	await cp(base, root, { recursive: true });
	const fifo = path.join(root, "hw", "rtl", "sync_fifo.sv");
	const text = await readFile(fifo, "utf8");
	expect(text).toContain(good);
	await writeFile(fifo, text.replace(good, "assign full = (wr_ptr - rd_ptr) >= DEPTH - 1;"));
	if (scoreboard) {
		// The project's own public reference bench, a second member of its active simulation set (no Bench setup).
		await writeFile(path.join(root, "hw", "tb", "tb_sync_fifo_scoreboard.sv"), edit(await readFile(path.join(replay, "tb_sync_fifo_scoreboard.sv"), "utf8")));
		const xpr = path.join(root, "hw", "vivado", "demo_prj", "demo_prj.xpr");
		const xml = await readFile(xpr, "utf8");
		const entry = xml.match(/( *)<File Path="\$PPRDIR\/\.\.\/\.\.\/tb\/tb_stream_top\.sv">[\s\S]*?<\/File>\r?\n/)!;
		await writeFile(xpr, xml.replace(entry[0], entry[0] + entry[0].replace("tb_stream_top.sv", "tb_sync_fifo_scoreboard.sv")));
	}
	return root;
}

async function treeHash(root: string): Promise<string> {
	const files = (await readdir(root, { recursive: true, withFileTypes: true })).filter((e) => e.isFile())
		.map((e) => path.join(e.parentPath, e.name)).sort();
	const h = createHash("sha256");
	for (const file of files) h.update(path.relative(root, file)).update(await readFile(file));
	return h.digest("hex");
}

/** A valid reproducer of the reported defect: race-free stimulus, reset first, defined values, a named failing check. */
const earlyFullReproducer = `module early_full_tb;
	logic clk = 0, rst = 1, wr_en = 0, rd_en = 0;
	logic [7:0] wr_data = 0;
	wire [7:0] rd_data;
	wire full, empty;
	int accepted = 0;
	sync_fifo #(.WIDTH(8), .DEPTH(16)) dut (.*);
	always #5 clk = ~clk;
	initial begin
		repeat (2) @(posedge clk);
		@(negedge clk) rst = 0;
		for (int i = 0; i < 16; i++) begin
			@(negedge clk);
			if (full !== 1'b0) $fatal(1, "FAIL: full check cycle %0d: full expected 0 observed %b after %0d accepted writes", i, full, accepted);
			wr_en = 1; wr_data = i[7:0];
			@(posedge clk);
			accepted++;
		end
		@(negedge clk) wr_en = 0;
		if (full !== 1'b1) $fatal(1, "FAIL: full check after 16 writes: full expected 1 observed %b", full);
		$display("PASS: full asserts after 16 accepted writes");
		$finish;
	end
endmodule
`;

interface Replay {
	status: string;
	called: string[];
	tasks: string[];
	buildCalls: string[];
	stepText: (id: string) => string;
	verified: boolean;
	changes: string[];
	original: { before: string; after: string };
	log: string;
}

/** Runs the prepared A6 debug task with scripted workers. Each worker list is consumed in order; the last entry repeats. */
async function runReplay(root: string, request: string, workers: { testbench: string[]; implement: string[] }, build: { touch?: "reports" | "source" } = {}): Promise<Replay> {
	const before = await treeHash(root);
	const result = await prepareAutoFactory(root, request);
	if (!result.ok) throw new Error(result.text);
	expect(result.plan.operation).toBe("debug");
	const runs = await mkdtemp(path.join(tmpdir(), "a6-replay-runs-"));
	dirs.push(runs);
	const tools = await mkdtemp(path.join(tmpdir(), "a6-replay-vivado-"));
	dirs.push(tools);
	const log = path.join(tools, "calls.txt");
	const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path")!;
	vi.stubEnv(pathKey, env[pathKey]);
	const candidate = (await prepareFactoryCandidate(root, runs, "a6", result.workflow, false, result.files, result.inputs))!;
	// The fake build writes what a real one would (its reports in the candidate) or, as a control, changes a source.
	const touched = build.touch === "reports" ? path.join(candidate.workspace, "factory", "reports", "post_synth_utilization.rpt")
		: build.touch === "source" ? path.join(candidate.workspace, "hw", "rtl", "stream_top.sv") : undefined;
	const fake = path.join(tools, process.platform === "win32" ? "fake-vivado.cmd" : "fake-vivado");
	await writeFile(fake, process.platform === "win32"
		? `@echo %*>>"${log}"\r\n${touched ? `@if not exist "${path.dirname(touched)}" mkdir "${path.dirname(touched)}"\r\n@echo // touched by the build>>"${touched}"\r\n` : ""}@echo AB_STAGE synth ok\r\n@echo AB_DONE\r\n@exit /b 0\r\n`
		: `#!/bin/sh\necho "$*" >> "${log}"\n${touched ? `mkdir -p "${path.dirname(touched)}"\necho "// touched by the build" >> "${touched}"\n` : ""}echo AB_STAGE synth ok\necho AB_DONE\n`, { mode: 0o755 });
	vi.stubEnv("VIVADO_BIN", fake);
	const called: string[] = [];
	const tasks: string[] = [];
	const used = { testbench: 0, implement: 0 };
	const run = createWorkflowRun("a6", result.workflow, request, {
		...candidate, exec: realExec, knownServers: ["a"], defaultServer: "a",
		runAgent: async (step, task) => {
			called.push(step.id);
			tasks.push(task);
			if (step.id === "testbench") {
				const bench = workers.testbench[Math.min(used.testbench++, workers.testbench.length - 1)]!;
				await mkdir(path.join(candidate.workspace, "factory", "tests"), { recursive: true });
				await writeFile(path.join(candidate.workspace, "factory", "tests", "acceptance_tb.sv"), bench);
			}
			if (step.id === "implement") {
				const rtl = workers.implement[Math.min(used.implement++, workers.implement.length - 1)]!;
				await writeFile(path.join(candidate.workspace, "hw", "rtl", "sync_fifo.sv"), rtl);
			}
			return { ok: true, text: "Done", server: step.server, model: "scripted" };
		},
	});
	const finished = new Promise<void>((resolveDone) => run.subscribe((event) => {
		if (event.type === "state" && ["done", "failed", "stopped"].includes(event.state.status)) resolveDone();
	}));
	run.start();
	await finished;
	return {
		status: run.state.status,
		called,
		tasks,
		buildCalls: await readFile(log, "utf8").then((t) => t.trim().split(/\r?\n/).filter(Boolean), () => []),
		stepText: (id) => run.state.steps.find((s) => s.stepId === id)?.text ?? "",
		verified: run.state.verifiedCandidate !== undefined,
		changes: (await factoryCandidateChanges(candidate.workspace)).map((c) => c.path).sort(),
		original: { before, after: await treeHash(root) },
		log: run.state.log.join("\n"),
	};
}

const fixtureFifo = () => readFile(path.join(base, "hw", "rtl", "sync_fifo.sv"), "utf8");

describe.skipIf(!hasSimulator)("REL3-A6 V1 · the reproducer must show the reported defect on the sealed original", () => {
	// l-oss6: the recorded reproducer drops wr_en in the timestep of the sampling edge. No write lands, and its first
	// failure is "read mismatch at 0 expected 00 got xx". It was accepted as reproducing an early full flag.
	it.each(requests)("rejects l-oss6's unknown-only reproducer before any RTL edit or build (%s)", async (_locale, request) => {
		const root = await a6Project(false);
		const bench = await readFile(path.join(replay, "l-oss6-reproducer.sv"), "utf8");
		const r = await runReplay(root, request, { testbench: [bench], implement: [await fixtureFifo()] });
		expect(r.status, r.log).toBe("failed");
		// Only the bench writer retries, within its bound; no repair worker, RTL edit or build.
		expect(r.called).toEqual(["testbench", "testbench"]);
		expect(r.stepText("reproduce")).toMatch(/could not show the reported problem/);
		expect(r.stepText("reproduce")).toMatch(/unknown \(x\/z\)/);
		expect(r.tasks[1]).toMatch(/unknown \(x\/z\)/);
		// l-oss7: the retry showed each line cut at 200 characters, so the advice must fit whole in the rejection line.
		expect(r.tasks[1]).toContain("drive inputs away from the sampling edge, after reset). No RTL was changed.");
		expect(r.buildCalls).toEqual([]);
		expect(r.changes).toEqual(["factory/tests/acceptance_tb.sv"]);
		expect(r.verified).toBe(false);
		expect(r.original.after).toBe(r.original.before);
	}, 180000);

	// A deterministic no-transfer control next to the race: write enable pulses only between edges, so no write is
	// ever sampled, whatever the simulator's event order.
	it("rejects a deterministic no-transfer bench that reads only unknown values", async () => {
		const root = await a6Project(false);
		const noTransfer = earlyFullReproducer
			.replace("wr_en = 1; wr_data = i[7:0];\n\t\t\t@(posedge clk);", "wr_en = 1; wr_data = i[7:0]; #1 wr_en = 0;\n\t\t\t@(posedge clk);")
			.replace(`if (full !== 1'b0) $fatal(1, "FAIL: full check cycle %0d: full expected 0 observed %b after %0d accepted writes", i, full, accepted);`, "")
			.replace(`if (full !== 1'b1) $fatal(1, "FAIL: full check after 16 writes: full expected 1 observed %b", full);`, `rd_en = 1; #1 if (rd_data !== 8'h00) $fatal(1, "FAIL: full check read: rd_data expected 00 observed %h", rd_data);`);
		const r = await runReplay(root, requests[0][1], { testbench: [noTransfer], implement: [await fixtureFifo()] });
		expect(r.status, r.log).toBe("failed");
		expect(r.called).toEqual(["testbench", "testbench"]);
		expect(r.stepText("reproduce")).toMatch(/unknown \(x\/z\)/);
		expect(r.buildCalls).toEqual([]);
	}, 180000);
});

/** The scoreboard with its full check reworded so its failure gives no expected/observed pair: it cannot stand in for a
 * reproducer, so the written-reproducer route runs and the scoreboard stays an independent regression bench. */
const unreusable = (bench: string) => bench.replace("full expected %0d observed %b with", "full flag %0d vs %b with");

describe.skipIf(!hasSimulator)("REL3-A6 V2 · an independent behavioral check decides the repair before build", () => {
	// 64e1887 through the runner: the build's own reports never invalidate the candidate; a source change still does.
	it.each([
		["its own reports", "reports", "done", true],
		["a project source", "source", "failed", false],
	] as const)("a build that writes %s (%s)", async (_name, touch, status, verified) => {
		const root = await a6Project(true, unreusable);
		const r = await runReplay(root, requests[0][1], { testbench: [earlyFullReproducer], implement: [await fixtureFifo()] }, { touch });
		expect(r.status, r.log).toBe(status);
		expect(r.buildCalls).toHaveLength(1);
		expect(r.verified).toBe(verified);
		if (!verified) expect(r.stepText("build")).toMatch(/Project inputs changed while required check build ran/);
		expect(r.original.after).toBe(r.original.before);
	}, 300000);

	// l-oss3: the project bench and the generated acceptance bench both passed (wr_ptr - rd_ptr) >= DEPTH, which
	// reports full with partial occupancy after the pointers wrap.
	it.each(requests)("rejects l-oss3's wrong wrap repair before synthesis, with no verified result (%s)", async (_locale, request) => {
		const root = await a6Project(true, unreusable);
		const wrong = await readFile(path.join(replay, "l-oss3-sync_fifo.sv"), "utf8");
		const r = await runReplay(root, request, { testbench: [earlyFullReproducer], implement: [wrong] });
		expect(r.status, r.log).toBe("failed");
		// The project's reference scoreboard fails on the unmodified copy without stopping the debug task.
		expect(r.stepText("baseline")).toMatch(/tb_sync_fifo_scoreboard fails on the unmodified design/);
		expect(r.stepText("reproduce")).toMatch(/reproduced: the bench fails on the unmodified design/);
		expect(r.stepText("regression")).toMatch(/tb_sync_fifo_scoreboard/);
		expect(r.stepText("regression")).toMatch(/full flag 0 vs 1/);
		expect(r.stepText("baseline")).toMatch(/tb_sync_fifo_scoreboard is not reused as the reproduction/);
		// The repair loop is bounded (3 rounds of the regression), and no synthesis runs for the wrong candidate.
		expect(r.called.filter((id) => id === "implement")).toHaveLength(3);
		expect(r.buildCalls).toEqual([]);
		expect(r.verified).toBe(false);
		expect(r.original.after).toBe(r.original.before);
	}, 300000);

	// A project bench that cannot reach its own coverage says nothing about the RTL. On the defective original it fails
	// on the defect first; after a correct repair it reaches its coverage check, and the run stops instead of sending the
	// repair worker back (previously 3 repair rounds).
	it.each(requests)("stops at the first incomplete-coverage result instead of retrying the repair (%s)", async (_locale, request) => {
		const root = await a6Project(true, (bench) => unreusable(bench).replace("&& wraps >= 2))", "&& wraps >= 1000))"));
		const r = await runReplay(root, request, { testbench: [earlyFullReproducer], implement: [await fixtureFifo()] });
		expect(r.status, r.log).toBe("failed");
		expect(r.called).toEqual(["testbench", "implement"]);
		expect(r.stepText("baseline")).toMatch(/tb_sync_fifo_scoreboard fails on the unmodified design/);
		expect(r.stepText("regression")).toMatch(/INCONCLUSIVE: tb_sync_fifo_scoreboard: coverage incomplete/);
		expect(r.log).toMatch(/no worker was sent back/);
		expect(r.buildCalls).toEqual([]);
		expect(r.verified).toBe(false);
	}, 300000);

	it.each(requests)("verifies a correct repair with the unchanged reproducer and the scoreboard, then synthesizes once (%s)", async (_locale, request) => {
		const root = await a6Project(true, unreusable);
		const r = await runReplay(root, request, { testbench: [earlyFullReproducer], implement: [await fixtureFifo()] });
		expect(r.status, r.log).toBe("done");
		expect(r.called).toEqual(["testbench", "implement", "review"]);
		expect(r.stepText("regression")).toMatch(/tb_sync_fifo_scoreboard/);
		expect(r.stepText("regression")).not.toMatch(/FAIL/);
		expect(r.buildCalls).toHaveLength(1);
		expect(r.buildCalls[0]).toMatch(/synth/);
		expect(r.buildCalls[0]).not.toMatch(/impl|bitstream/);
		expect(r.verified).toBe(true);
		expect(r.changes).toEqual(["factory/tests/acceptance_tb.sv", "hw/rtl/sync_fifo.sv"]);
		expect(r.original.after).toBe(r.original.before);
	}, 300000);
});


// REL3-A6 S1: the public scoreboard's own failure on the sealed original names full with expected and observed values,
// drives the design outside reset and reports full's actual value, so it is reused instead of a written reproducer.
describe.skipIf(!hasSimulator)("REL3-A6 S1 · reuse a project bench that already shows the reported problem", () => {
	const only = { English: " Use existing evidence only.", Japanese: "既存の検証結果だけを使って、再現テストは追加しないで。" } as const;

	it.each(requests)("skips the bench writer and the reproducer, and the scoreboard decides acceptance (%s)", async (_locale, request) => {
		const root = await a6Project(true);
		const r = await runReplay(root, request, { testbench: [earlyFullReproducer], implement: [await fixtureFifo()] });
		expect(r.status, r.log).toBe("done");
		expect(r.called).toEqual(["implement", "review"]);
		expect(r.stepText("baseline")).toMatch(/reuse: tb_sync_fifo_scoreboard shows the reported problem on the unmodified design \(fill cycle 15: full expected 0 observed 1 with 15 stored\); no reproducer is written/);
		expect(r.stepText("testbench")).toMatch(/^Skipped: a project bench already shows the reported problem/);
		expect(r.stepText("reproduce")).toMatch(/^Skipped:/);
		expect(r.tasks[0]).toContain("factory/evidence/reproduction.json");
		// Counted once: regression runs the other project bench, acceptance the reused one, on the candidate only.
		expect(r.stepText("regression")).toMatch(/BENCH_AUTO regression PASS \(tb_stream_top\)/);
		expect(r.stepText("acceptance")).toMatch(/BENCH_AUTO acceptance PASS \(tb_sync_fifo_scoreboard, the project bench that showed the reported problem/);
		expect(r.stepText("acceptance")).not.toMatch(/control:/);
		expect(r.buildCalls).toHaveLength(1);
		expect(r.buildCalls[0]).toMatch(/synth/);
		expect(r.verified).toBe(true);
		expect(r.changes).toEqual(["factory/evidence/reproduction.json", "hw/rtl/sync_fifo.sv"]);
		expect(r.original.after).toBe(r.original.before);
	}, 300000);

	it.each(requests)("keeps l-oss3's wrong wrap repair blocked before synthesis on the reused scoreboard (%s)", async (_locale, request) => {
		const root = await a6Project(true);
		const r = await runReplay(root, request, { testbench: [earlyFullReproducer], implement: [await readFile(path.join(replay, "l-oss3-sync_fifo.sv"), "utf8")] });
		expect(r.status, r.log).toBe("failed");
		expect(r.called).toEqual(["implement", "implement", "implement"]);
		expect(r.stepText("acceptance")).toMatch(/tb_sync_fifo_scoreboard/);
		expect(r.stepText("acceptance")).toMatch(/full expected 0 observed 1/);
		expect(r.buildCalls).toEqual([]);
		expect(r.verified).toBe(false);
		expect(r.original.after).toBe(r.original.before);
	}, 300000);

	it.each(requests)("an explicit existing-evidence-only request plans no bench writer and reuses the scoreboard (%s)", async (locale, request) => {
		const root = await a6Project(true);
		const asked = request + only[locale];
		const prepared = await prepareAutoFactory(root, asked);
		expect(prepared.ok && prepared.workflow.steps.map((step) => step.id)).toEqual(["baseline", "implement", "regression", "acceptance", "build", "review"]);
		const r = await runReplay(root, asked, { testbench: [earlyFullReproducer], implement: [await fixtureFifo()] });
		expect(r.status, r.log).toBe("done");
		expect(r.called).toEqual(["implement", "review"]);
		expect(r.verified).toBe(true);
	}, 300000);

	it.each(requests)("an explicit existing-evidence-only request stops before any edit when no project bench shows the problem (%s)", async (locale, request) => {
		const root = await a6Project(false);
		const r = await runReplay(root, request + only[locale], { testbench: [earlyFullReproducer], implement: [await fixtureFifo()] });
		expect(r.status, r.log).toBe("failed");
		expect(r.called).toEqual([]);
		expect(r.stepText("baseline")).toMatch(/INCONCLUSIVE: the request allows existing evidence only, and no project bench shows the reported problem/);
		expect(r.buildCalls).toEqual([]);
		expect(r.changes).toEqual([]);
		expect(r.original.after).toBe(r.original.before);
	}, 300000);
});

describe("REL3-A6 S1 · existing evidence only", () => {
	it.each([
		["Use existing evidence only.", true],
		["Fix it using the existing tests only; do not write a reproducer.", true],
		["Don't reproduce it, just fix it.", true],
		["既存の検証結果だけを使って、再現テストは追加しないで", true],
		["既存のテストのみで確認してください。", true],
		["Fix the early full flag.", false],
		["Add a reproducer for the early full flag.", false],
		["full が早く立ちます。修正してください。", false],
	] as const)("%s → %s", (text, expected) => expect(existingEvidenceOnly(text)).toBe(expected));
});

/** The driver's reproduce check alone, on the defective FIFO, for the evidence rules. */
async function reproduceWith(bench: string, extra: Record<string, unknown> = {}): Promise<{ code: number | null; text: string }> {
	const dir = await mkdtemp(path.join(tmpdir(), "a6-reproduce-"));
	dirs.push(dir);
	await mkdir(path.join(dir, "checks"), { recursive: true });
	const fifo = (await fixtureFifo()).replace(good, "assign full = (wr_ptr - rd_ptr) >= DEPTH - 1;");
	await writeFile(path.join(dir, "sync_fifo.sv"), fifo);
	await writeFile(path.join(dir, "tb.sv"), bench);
	const ports = [["clk", "input"], ["rst", "input"], ["wr_en", "input"], ["wr_data", "input"], ["rd_en", "input"], ["rd_data", "output"], ["full", "output"], ["empty", "output"]];
	await writeFile(path.join(dir, "checks", "bench-auto.json"), JSON.stringify({
		simulator: "icarus", design: ["sync_fifo.sv"], include: [], original: {},
		checks: { reproduce: { files: ["tb.sv"], seconds: 60, reproduce: true, target: "sync_fifo", inputs: ports.filter(([n, d]) => d === "input" && n !== "clk").map(([n]) => n), ports: ports.map(([n]) => n), reset: { name: "rst", activeLow: false }, reported: ["full"], unknowns: false, ...extra } },
	}));
	await writeFile(path.join(dir, "driver.mjs"), AUTO_DRIVER_SOURCE);
	const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path")!;
	vi.stubEnv(pathKey, env[pathKey]);
	const out = await realExec(process.execPath, ["driver.mjs", "reproduce"], { cwd: dir, timeoutMs: 60000 });
	return { code: out.code, text: out.stdout + out.stderr };
}

/** A bench around the defective FIFO that writes `writes` words race-free after reset, then runs `check`. */
const benchWith = (check: string, opts: { writes?: number; reset?: boolean; drive?: boolean } = {}) => `module rule_tb;
	logic clk = 0, rst = 1, wr_en = 0, rd_en = 0;
	logic [7:0] wr_data = 0;
	wire [7:0] rd_data;
	wire full, empty;
	sync_fifo #(.WIDTH(8), .DEPTH(16)) dut (.*);
	always #5 clk = ~clk;
	initial begin
		repeat (2) @(posedge clk);
		${opts.reset === false ? "" : "@(negedge clk) rst = 0;"}
		${opts.drive === false ? "" : `for (int i = 0; i < ${opts.writes ?? 15}; i++) begin @(negedge clk); wr_en = 1; wr_data = i[7:0]; end
		@(negedge clk) wr_en = 0;`}
		#1;
		${check}
		$finish;
	end
endmodule
`;

describe.skipIf(!hasSimulator)("REL3-A6 V1 · evidence rules for a reproducer", () => {
	it.each([
		["a bare FAIL with no expected or observed value", benchWith(`$fatal(1, "FAIL: full is wrong");`), /gives no expected and observed values/],
		["an unrelated known-value mismatch", benchWith(`$fatal(1, "FAIL: rd_data expected 05 observed %h", rd_data);`), /names none of the signals in the report \(full\)/],
		["a PASS marker printed before the failure", benchWith(`$display("PASS"); $fatal(1, "FAIL: full expected 0 observed %b", full);`), /printed a success marker before its first failure/],
		["a bench that never drives the design", benchWith(`$fatal(1, "FAIL: full expected 0 observed 1 after 15 writes");`, { reset: false, drive: false }), /never changed an input of sync_fifo/],
		// Gap review: equal values, inputs that only change while reset holds the design, and a reported value the design
		// did not have when the bench stopped (made up, or sampled before the edge updated it).
		["equal expected and observed values", benchWith(`$fatal(1, "FAIL: full after 15 writes: expected 1 observed %b", full);`), /expected and observed values are equal/],
		["writes made only while reset is held", benchWith(`$fatal(1, "FAIL: full after 16 writes: expected 1 observed %b", full);`, { reset: false, writes: 16 }), /changed no input of sync_fifo outside reset/],
		["a made-up observed value", benchWith(`$fatal(1, "FAIL: full after 15 writes: expected 1 observed 0");`), /full was 1 when the bench stopped/],
	])("rejects %s", async (_name, bench, reason) => {
		const out = await reproduceWith(bench);
		expect(out.code, out.text).toBe(1);
		expect(out.text).toMatch(/could not show the reported problem/);
		expect(out.text).toMatch(reason);
	}, 60000);

	it.each([
		["a valid early-full failure", benchWith(`if (full !== 1'b0) $fatal(1, "FAIL: full after 15 writes: expected 0 observed %b", full);`), {}],
		["known hexadecimal values that contain no unknown digit", benchWith(`$fatal(1, "FAIL: full expected 8'h0 observed 8'h%h with wr_data 0x0e", {7'd0, full});`), {}],
		["an explicit unknown-output defect with valid stimulus", benchWith(`$fatal(1, "FAIL: rd_data expected 00 observed %h", 8'hxx);`), { reported: ["rd_data"], unknowns: true }],
		["a reset-time defect with no earlier transaction", benchWith(`if (empty !== 1'b0) $fatal(1, "FAIL: empty after reset expected 0 observed %b", empty);`, { drive: false }), { reported: ["empty"] }],
	])("accepts %s", async (_name, bench, extra) => {
		const out = await reproduceWith(bench, extra);
		expect(out.text).toMatch(/reproduced: the bench fails on the unmodified design/);
		expect(out.code).toBe(0);
	}, 60000);

	// l-oss7: the recorded round-2 reproducer checks empty at the rising edge, before the write updates it. Even with
	// empty among the reported signals, the stale value it reports is not what the design held.
	it("rejects l-oss7's edge-sampled reproducer by the design's own value", async () => {
		const out = await reproduceWith(await readFile(path.join(replay, "l-oss7-reproducer.sv"), "utf8"), { reported: ["full", "empty"] });
		expect(out.code, out.text).toBe(1);
		expect(out.text).toMatch(/reports empty observed 1, but empty was 0 when the bench stopped/);
	}, 60000);

	it("reports a missing simulator as unavailable, which stops the run instead of retrying a worker", async () => {
		const dir = await mkdtemp(path.join(tmpdir(), "a6-nosim-"));
		dirs.push(dir);
		await mkdir(path.join(dir, "checks"), { recursive: true });
		await writeFile(path.join(dir, "tb.sv"), benchWith(`$fatal(1, "FAIL: full expected 0 observed 1");`));
		await writeFile(path.join(dir, "checks", "bench-auto.json"), JSON.stringify({ simulator: "icarus", design: [], include: [], original: {}, checks: { reproduce: { files: ["tb.sv"], seconds: 60, reproduce: true, target: "sync_fifo" } } }));
		await writeFile(path.join(dir, "driver.mjs"), AUTO_DRIVER_SOURCE);
		const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === "path")!;
		vi.stubEnv(pathKey, path.dirname(process.execPath));
		const out = await realExec(process.execPath, ["driver.mjs", "reproduce"], { cwd: dir, timeoutMs: 60000 });
		expect(out.code).toBe(1);
		expect(out.stdout + out.stderr).toMatch(/^FAIL: UNAVAILABLE: /m);
	}, 60000);
});

// Only a report about unknown values lets an unknown read count as the reported symptom (English and Japanese).
it.each([
	["rd_data reads X after the first write", true],
	["the output goes x when rd_en is held", true],
	["dout has uninitialized values after reset", true],
	["rd_data が不定になります", true],
	["リセット後に rd_data が X のままです", true],
	["sync_fifo accepts only 15 words: full asserts one entry early", false],
	["sync_fifo が 15 ワードしか受け付けません。full が 1 エントリ早く立ちます", false],
	["mux に入力を追加してください", false],
	["read 0x1f instead of 0x2f from the register", false],
] as const)("reportsUnknowns(%j) is %s", (request, unknowns) => {
	expect(reportsUnknowns(request)).toBe(unknowns);
});
