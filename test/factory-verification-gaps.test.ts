// REL3-A6 V1/V2: replays of the matched GPT-OSS runs l-oss6 (invalid reproducer accepted) and l-oss3 (wrong repair
// accepted), through the real runner with scripted workers, real Icarus and an instrumented fake Vivado.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { withIcarusOnPath } from "../desktop/icarus-path.mjs";
import { existingEvidenceOnly, prepareAutoFactory, reportsUnknowns, stageScopeOf } from "../src/factory/auto.ts";
import { AUTO_DRIVER_SOURCE } from "../src/factory/auto-driver.ts";
import { benchHeaders, clockEdgeSource, renderReproducerBench } from "../src/tbgen.ts";
import { planTbChecks } from "../src/tools/tb_checks.ts";
import type { ToolContext } from "../src/types.ts";
import { factoryCandidateChanges, factoryToolSelection, prepareFactoryCandidate } from "../src/factory/candidate.ts";
import { realExec } from "../src/tools/exec.ts";
import { createWorkflowRun } from "../src/workflow.ts";
import { makeLibraryContext } from "../src/error-library/match.ts";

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

/** A scripted bench writer's tb_checks section, rather than a whole bench. */
const CHECKS = "@@checks\n";
/** Checks that show the early full flag and, after the pointers wrap, a full flag with partial occupancy. */
const wrapChecks = `${CHECKS}wr_en = 1;
for (i = 0; i < 15; i = i + 1) begin
	wr_data = i;
	tick;
end
check_full(0);
wr_data = 15; tick; wr_en = 0;
check_full(1);
rd_en = 1;
for (i = 0; i < 16; i = i + 1) tick;
rd_en = 0;
check_empty(1);
wr_en = 1;
for (i = 0; i < 16; i = i + 1) begin
	wr_data = i;
	tick;
end
wr_en = 0;
check_full(1);
rd_en = 1; tick; rd_en = 0;
check_full(0);`;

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
async function runReplay(root: string, request: string, workers: { testbench: string[]; implement: string[]; hints?: boolean }, build: { touch?: "reports" | "source"; freeForm?: boolean } = {}, options: Parameters<typeof prepareAutoFactory>[2] = {}): Promise<Replay> {
	const before = await treeHash(root);
	const result = await prepareAutoFactory(root, request, options);
	if (!result.ok) throw new Error(result.text);
	// The recorded whole benches replay on the free-form route, which S2 keeps for designs the harness cannot scaffold:
	// no harness bench, and the writer's whole-file tools.
	if (build.freeForm) {
		delete result.files["factory/tests/acceptance_tb.sv"];
		result.workflow = { ...result.workflow, steps: result.workflow.steps.map((step) => step.id === "testbench" && step.type === "agent" ? { ...step, tools: ["read_file", "write_file", "replace_lines", "calc_numbers"] } : step) };
	}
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
		errorLibrary: makeLibraryContext({ hints: workers.hints, runId: "a6" }),
		runAgent: async (step, task) => {
			called.push(step.id);
			tasks.push(task);
			if (step.id === "testbench") {
				const bench = workers.testbench[Math.min(used.testbench++, workers.testbench.length - 1)]!;
				await mkdir(path.join(candidate.workspace, "factory", "tests"), { recursive: true });
				// REL3-A6 S2: a checks-only entry goes through tb_checks, the one write the scaffold route allows.
				if (bench.startsWith(CHECKS)) {
					const plan = await planTbChecks({ path: "factory/tests/acceptance_tb.sv", content: bench.slice(CHECKS.length) }, { workspace: candidate.workspace } as unknown as ToolContext);
					if (!plan.ok) return { ok: false, text: plan.text, server: step.server, model: "scripted" };
					await writeFile(plan.abs, plan.after);
				} else await writeFile(path.join(candidate.workspace, "factory", "tests", "acceptance_tb.sv"), bench);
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
		const r = await runReplay(root, request, { testbench: [bench], implement: [await fixtureFifo()] }, { freeForm: true });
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
		const r = await runReplay(root, requests[0][1], { testbench: [noTransfer], implement: [await fixtureFifo()] }, { freeForm: true });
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
		const r = await runReplay(root, requests[0][1], { testbench: [earlyFullReproducer], implement: [await fixtureFifo()] }, { touch, freeForm: true });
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
		const r = await runReplay(root, request, { testbench: [earlyFullReproducer], implement: [wrong] }, { freeForm: true });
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
		const r = await runReplay(root, request, { testbench: [earlyFullReproducer], implement: [await fixtureFifo()] }, { freeForm: true });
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
		const r = await runReplay(root, request, { testbench: [earlyFullReproducer], implement: [await fixtureFifo()] }, { freeForm: true });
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
		expect(r.stepText("baseline")).toMatch(/reuse: tb_sync_fifo_scoreboard \(record sha256 [0-9a-f]{64}\) shows the reported problem: fill cycle 15: full expected 0 observed 1/);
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


// REL3-A6 S2: with no project bench showing the problem, the harness writes the reproducer bench and the writer fills only
// its CHECKS section through tb_checks. The A6 project without the scoreboard takes this route.
describe.skipIf(!hasSimulator)("REL3-A6 S2 · the harness writes the bench and the writer supplies only checks", () => {
	it.each(requests)("reproduces the defect from checks alone; the correct repair passes and synthesizes once (%s)", async (_locale, request) => {
		const root = await a6Project(false);
		const prepared = await prepareAutoFactory(root, request);
		if (!prepared.ok) throw new Error(prepared.text);
		const step = prepared.workflow.steps.find((s) => s.id === "testbench");
		expect(step?.type === "agent" && step.tools).toEqual(["read_file", "tb_checks"]);
		const scaffold = prepared.files["factory/tests/acceptance_tb.sv"]!;
		expect(scaffold).toContain("sync_fifo #(.WIDTH(8), .DEPTH(16)) dut (");
		expect(scaffold).toContain("// harness subset: drive wr_en wr_data rd_en; check rd_data full empty; counters i j k; harness clk rst; limit 4096");
		const r = await runReplay(root, request, { testbench: [wrapChecks], implement: [await fixtureFifo()] });
		expect(r.status, r.log).toBe("done");
		expect(r.called).toEqual(["testbench", "implement", "review"]);
		expect(r.tasks[0]).toContain("Fill its CHECKS section with tb_checks");
		expect(r.stepText("reproduce")).toMatch(/reproduced: the bench fails on the unmodified design \(first failure: full cycle \d+: full expected 0 observed 1\)/);
		expect(r.stepText("acceptance")).toMatch(/control: the bench fails on the unmodified design/);
		expect(r.buildCalls).toHaveLength(1);
		expect(r.verified).toBe(true);
		// The harness bench is a generated file: never part of the reviewed or applied changes.
		expect(r.changes).toEqual(["hw/rtl/sync_fifo.sv"]);
		expect(r.original.after).toBe(r.original.before);
	}, 300000);

	it("keeps l-oss3's wrong wrap repair blocked before synthesis with the same checks", async () => {
		const root = await a6Project(false);
		const r = await runReplay(root, requests[0][1], { testbench: [wrapChecks], implement: [await readFile(path.join(replay, "l-oss3-sync_fifo.sv"), "utf8")] });
		expect(r.status, r.log).toBe("failed");
		expect(r.called).toEqual(["testbench", "implement", "implement", "implement"]);
		expect(r.stepText("acceptance")).toMatch(/full expected 0 observed 1/);
		expect(r.buildCalls).toEqual([]);
		expect(r.verified).toBe(false);
	}, 300000);

	// Reconstructed l-oss5/l-oss8 class: a submission the compiler rejects goes back to the writer with the compiler's own
	// message before any repair call.
	it("returns a submission that does not compile to the writer, then reproduces with the corrected one", async () => {
		const root = await a6Project(false);
		const r = await runReplay(root, requests[0][1], { testbench: [`${CHECKS}wr_en = ;\ncheck_full(0);`, wrapChecks], implement: [await fixtureFifo()] });
		expect(r.status, r.log).toBe("done");
		expect(r.called).toEqual(["testbench", "testbench", "implement", "review"]);
		expect(r.tasks[1]).toMatch(/compilation failed/);
		expect(r.tasks[1]).toMatch(/acceptance_tb\.sv:\d+: syntax error/);
	}, 300000);

	// Reconstructed l-oss6 class: reading the empty FIFO's unwritten memory gives x; V1 still rejects it.
	it("still rejects checks whose first failure reads only unknown values", async () => {
		const root = await a6Project(false);
		const r = await runReplay(root, requests[0][1], { testbench: [`${CHECKS}check_rd_data(0);`], implement: [await fixtureFifo()] });
		expect(r.status, r.log).toBe("failed");
		expect(r.called).toEqual(["testbench", "testbench"]);
		expect(r.stepText("reproduce")).toMatch(/unknown \(x\/z\)/);
		expect(r.buildCalls).toEqual([]);
	}, 300000);

	// A separate public control: a parameterized counter with an active-low reset and a one-early wrap flag.
	it("generates a correct bench for a second, non-FIFO module and the driver judges it", async () => {
		const counter = (bug: boolean) => `module up_counter #(parameter int WIDTH = 8) (
	input logic clk,
	input logic rst_n,
	input logic en,
	output logic [WIDTH-1:0] count,
	output logic wrap
);
	always_ff @(posedge clk or negedge rst_n)
		if (!rst_n) count <= '0;
		else if (en) count <= count + 1'b1;
	assign wrap = count == ${bug ? "{WIDTH{1'b1}} - 1'b1" : "{WIDTH{1'b1}}"};
endmodule
`;
		const header = benchHeaders(counter(true))!.find((h) => h.name === "up_counter")!;
		const bench = renderReproducerBench(header, counter(true), { WIDTH: "4" });
		if (!bench.ok) throw new Error(bench.reason);
		expect(bench.text).toContain("up_counter #(.WIDTH(4)) dut (");
		expect(bench.text).toMatch(/localparam int WIDTH\s*=\s*4;/);
		expect(bench.text).toContain("\t\tinput [WIDTH-1:0] expected;");
		expect(bench.text).toContain("\t\trst_n = 0;\n\t\trepeat (3) tick;\n\t\trst_n = 1;");
		expect(bench.text).toContain("\t\t\t@(negedge clk);");
		expect(bench.subset).toMatchObject({ drive: ["en"], outputs: ["count", "wrap"], harness: ["clk", "rst_n"] });
		const dir = await mkdtemp(path.join(tmpdir(), "a6-counter-"));
		dirs.push(dir);
		await writeFile(path.join(dir, "tb.sv"), bench.text);
		const plan = await planTbChecks({ path: "tb.sv", content: "en = 1;\nrepeat (14) tick;\ncheck_count(14);\ncheck_wrap(0);\ntick;\ncheck_count(15);\ncheck_wrap(1);" }, { workspace: dir } as unknown as ToolContext);
		if (!plan.ok) throw new Error(plan.text);
		await mkdir(path.join(dir, "checks"), { recursive: true });
		await writeFile(path.join(dir, "driver.mjs"), AUTO_DRIVER_SOURCE);
		const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path")!;
		vi.stubEnv(pathKey, env[pathKey]);
		const judge = async (bug: boolean) => {
			await writeFile(path.join(dir, "up_counter.sv"), counter(bug));
			await writeFile(path.join(dir, "tb.sv"), plan.after);
			await writeFile(path.join(dir, "checks", "bench-auto.json"), JSON.stringify({ simulator: "icarus", design: ["up_counter.sv"], include: [], original: {},
				checks: { reproduce: { files: ["tb.sv"], seconds: 60, reproduce: true, target: "up_counter", inputs: ["rst_n", "en"], ports: ["clk", "rst_n", "en", "count", "wrap"], reset: { name: "rst_n", activeLow: true }, reported: ["wrap"], unknowns: false } } }));
			const out = await realExec(process.execPath, ["driver.mjs", "reproduce"], { cwd: dir, timeoutMs: 60000 });
			return out.stdout + out.stderr;
		};
		const shown = await judge(true);
		expect(shown).toMatch(/reproduced: the bench fails on the unmodified design \(first failure: wrap cycle \d+: wrap expected 0 observed 1\)/);
		// Repair feedback: the validated first failure on its own line, verbatim, for the first repair (non-FIFO control).
		expect(shown).toMatch(/^first failure \(ab_reproducer_tb\): wrap cycle \d+: wrap expected 0 observed 1$/m);
		expect(await judge(false)).toMatch(/the reproducer passes on the unmodified design/);
	}, 120000);

	it.each([
		["a falling-edge design", "module m(input clk, input d, output reg q); always @(negedge clk) q <= d; endmodule", /uses the falling edge of clk/],
		["two clocks", "module m(input clk_a, input clk_b, input d, output reg q); always @(posedge clk_a) q <= d; endmodule", /several clock inputs \(clk_a, clk_b\)/],
		["no clock", "module m(input a, output y); assign y = a; endmodule", /no clock input/],
		["an inout port", "module m(input clk, inout d, output reg q); always @(posedge clk) q <= d; endmodule", /inout ports/],
		["an unresolved width", "module m(input clk, input [W-1:0] d, output reg q); always @(posedge clk) q <= d[0]; endmodule", /widths use W, which its header does not define/],
	])("reports why it cannot generate a bench for %s", (_name, source, reason) => {
		const header = benchHeaders(source)!.find((h) => h.name === "m")!;
		const result = renderReproducerBench(header, source);
		expect(result.ok).toBe(false);
		expect(!result.ok && result.reason).toMatch(reason);
	});
});


// REL3-A6 s2-1: a wrapper top has no clocked process of its own; its clock reaches the design's processes through named
// connections. The harness follows them (project modules only) instead of handing the whole bench to a worker.
describe("clock edges through a wrapper (REL3-A6 s2-1)", () => {
	const wrapper = (port = "clk") => `module top(input logic clk, input logic rst, input logic d, output logic q);\n\tchild #(.N(2)) u_c (.${port}(clk), .rst(rst), .d(d), .q(q));\nendmodule\n`;
	const child = (edge: string, port = "clk") => `module child #(parameter int N = 1) (input logic ${port}, input logic rst, input logic d, output logic q);\n\talways_ff @(${edge} ${port}) q <= d;\nendmodule\n`;
	const lookup = (sources: string[]) => (name: string) => sources.find((text) => new RegExp(`\\bmodule\\s+${name}\\b`).test(text));
	const render = (sources: string[], port = "clk") => {
		const header = benchHeaders(wrapper(port))!.find((h) => h.name === "top")!;
		return renderReproducerBench(header, clockEdgeSource(wrapper(port), "clk", lookup(sources)));
	};
	it("generates the bench when a child runs on the rising edge, under any port name", () => {
		expect(render([child("posedge")]).ok).toBe(true);
		expect(render([child("posedge", "ck")], "ck").ok).toBe(true);
	});
	it("keeps the falling-edge refusal, and the no-process reason when the child is unknown", () => {
		const falling = render([child("negedge")]);
		expect(!falling.ok && falling.reason).toMatch(/falling edge of clk/);
		const unknown = render([]);
		expect(!unknown.ok && unknown.reason).toMatch(/no process runs on the rising edge of clk/);
	});
	it("generates the reproducer bench for the fixture's stream_top, which wraps sync_fifo", async () => {
		const root = await a6Project(true);
		for (const request of [
			"The FIFO in stream_top holds only 15 words instead of 16. Fix it, then run synthesis only. Do not generate a bitstream.",
			"stream_top の FIFO が 16 ワードではなく 15 ワードしか保持しません。修正して、合成のみ実行してください。ビットストリームは生成しないでください。",
		]) {
			// REL3-A6 A: the request names the wrapper and describes its FIFO, so the user chose the wrapper here.
			const result = await prepareAutoFactory(root, request, { target: "stream_top" });
			if (!result.ok) throw new Error(result.text);
			expect(result.plan.limitations.join(" ")).not.toMatch(/cannot generate the reproducer bench/);
			expect(result.files["factory/tests/acceptance_tb.sv"]).toMatch(/stream_top\b[\s\S]*\.clk\(clk\)/);
		}
	});
});

// REL3-A6 s2-2: the S2 checks writer was told to fill the bench "with tb_checks", but the Factory's tool selection
// dropped tb_checks, so the worker ran with read_file only and saved nothing in both rounds. Every tool a prepared step
// names must reach its worker.
it("keeps every tool a prepared Factory step names, in English and Japanese", async () => {
	const root = await a6Project(true);
	for (const request of [
		"The FIFO in stream_top holds only 15 words instead of 16. Fix it, then run synthesis only. Do not generate a bitstream.",
		"stream_top の FIFO が 16 ワードではなく 15 ワードしか保持しません。修正して、合成のみ実行してください。ビットストリームは生成しないでください。",
	]) {
		const result = await prepareAutoFactory(root, request, { target: "stream_top" });
		if (!result.ok) throw new Error(result.text);
		const writer = result.workflow.steps.find((step) => step.id === "testbench");
		expect(writer && "tools" in writer ? writer.tools : []).toContain("tb_checks");
		for (const step of result.workflow.steps) {
			if (step.type !== "agent" || !step.tools) continue;
			const profile = JSON.parse(await readFile(path.join(import.meta.dirname, "..", "agents", step.agent, "agent.json"), "utf8")) as { tools: string[] };
			expect(factoryToolSelection(profile.tools, step.tools), `${step.id} (${step.agent})`).toEqual(step.tools);
		}
	}
});

// REL3-A6 R2/R3: the request's own policy and the reported signal decide the route; preview and launches agree.
describe.skipIf(!hasSimulator)("REL3-A6 R2/R3 · preference, prohibition and port-free reports", () => {
	const prefer = { English: " Use existing tests if possible.", Japanese: "できれば既存のテストを使って。" } as const;
	const fallback = { English: " Use existing tests, otherwise add a reproducer.", Japanese: "既存のテストで足りなければ再現テストを追加して。" } as const;
	const noTests = { English: " Do not run any tests.", Japanese: "テストは実行しないで。" } as const;
	const portFree = {
		English: "sync_fifo accepts only 15 words: the 16th write is refused. Fix it, then run synthesis only. Do not generate a bitstream.",
		Japanese: "sync_fifo が 15 ワードしか受け付けず、16 番目の書き込みが拒否されます。修正して、合成のみ実行してください。ビットストリームは生成しないでください。",
	} as const;

	it.each(requests)("a preference with no qualifying bench keeps the approved writer route (%s)", async (locale, request) => {
		const root = await a6Project(false);
		const prepared = await prepareAutoFactory(root, request + prefer[locale]);
		expect(prepared.ok && prepared.workflow.steps.map((step) => step.id)).toContain("testbench");
		const r = await runReplay(root, request + prefer[locale], { testbench: [wrapChecks], implement: [await fixtureFifo()] });
		expect(r.status, r.log).toBe("done");
		expect(r.called).toEqual(["testbench", "implement", "review"]);
	}, 300000);

	it.each(requests)("a fallback with a qualifying bench still skips both steps (%s)", async (locale, request) => {
		const root = await a6Project(true);
		const r = await runReplay(root, request + fallback[locale], { testbench: [wrapChecks], implement: [await fixtureFifo()] });
		expect(r.status, r.log).toBe("done");
		expect(r.called).toEqual(["implement", "review"]);
	}, 300000);

	it.each(requests)("a request that forbids running tests starts nothing (%s)", async (locale, request) => {
		const root = await a6Project(true);
		const before = await treeHash(root);
		const prepared = await prepareAutoFactory(root, request + noTests[locale]);
		expect(prepared.ok).toBe(false);
		expect(!prepared.ok && prepared.text).toMatch(/rules out simulation, so nothing was started and nothing was edited/);
		expect(await treeHash(root)).toBe(before);
	});

	// R3 kept S2 here: no port is named, so the scoreboard's failure on full was not linked to the report. REL3-A6 C: the
	// queue contract (capacity 16 from the instance) links it: the harness monitor sees full refuse the 16th word with 15
	// stored, so the scoreboard is reused without a writer call. No synonym table is involved.
	it.each(requests)("a report that names no port reuses the scoreboard when the contract links its failure (%s)", async (locale) => {
		const root = await a6Project(true);
		const r = await runReplay(root, portFree[locale], { testbench: [wrapChecks], implement: [await fixtureFifo()] });
		expect(r.status, r.log).toBe("done");
		expect(r.stepText("baseline")).toMatch(/reuse: tb_sync_fifo_scoreboard/);
		expect(r.stepText("baseline")).toMatch(/with 15 stored \(capacity 16\)/);
		expect(r.called).toEqual(["implement", "review"]);
		expect(r.verified).toBe(true);
	}, 300000);
});

// R2: "do not run any tests" rules out simulation, which every debug repair needs, so nothing starts.
describe("REL3-A6 R2 · a request that forbids running tests", () => {
	it.each([
		["English", "Do not run any tests."],
		["Japanese", "テストは実行しないで。"],
	])("rules out simulation (%s)", (_locale, text) => {
		expect(stageScopeOf(text).excluded).toContain("simulation");
	});
	it.each([
		["Run the tests after the fix.", []],
		["Do not write a reproducer test.", []],
		["再現テストは追加しないで", []],
	] as const)("does not read %s as ruling out simulation", (text, excluded) => {
		expect(stageScopeOf(text).excluded).toEqual(excluded);
	});
});

describe("REL3-A6 S1 · existing evidence only", () => {
	it.each([
		// R2: a preference or an explicit fallback permits the approved writer; only exclusivity forbids it.
		["Use existing tests if possible.", false],
		["Use the existing tests, otherwise add a reproducer.", false],
		["できれば既存のテストを使って", false],
		["既存のテストで足りなければ再現テストを追加して", false],
		["Use existing tests only.", true],
		// Questions and quoted text do not set the policy.
		["Should I use existing evidence only?", false],
		['The log said "use existing evidence only". Fix the early full flag.', false],
		["既存のテストのみで確認しますか？", false],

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

// REL3-A6 repair feedback: what each repair request of the recorded l-oss9 sequence carries, through the real runner,
// real Icarus and the public scoreboard. Offline replays measure delivery only, not the model's reasoning.
describe.skipIf(!hasSimulator)("REL3-A6 repair feedback · the l-oss9 repairs, replayed", () => {
	const round = (n: number) => readFile(path.join(replay, `l-oss9-round${n}-sync_fifo.sv`), "utf8");
	const count = (text: string, part: string) => text.split(part).length - 1;
	const measure = (tasks: string[]) => {
		if (process.env.A6_MEASURE) console.log("A6_MEASURE " + JSON.stringify(tasks.map((task) => ({ chars: task.length,
			fill15: count(task, "fill cycle 15: full expected 0 observed 1 with 15 stored"), cycle301: count(task, "random cycle 301: full expected 1 observed 0 with 16 stored"),
			timeout: count(task, "did not reach $finish"), absolutePaths: (task.match(/[A-Za-z]:\\[^\s]*candidate/g) ?? []).length }))));
	};

	// One replay per locale, shared by the extraction and history checks below.
	const replays = new Map<string, Promise<Replay>>();
	const l9 = (request: string) => {
		if (!replays.has(request)) replays.set(request, (async () => {
			const r = await runReplay(await a6Project(true), request, { testbench: [wrapChecks], implement: [await round(1), await round(2), await round(3)] });
			measure(r.tasks);
			return r;
		})());
		return replays.get(request)!;
	};

	it.each(requests)("grounds a width hint only in the rejected candidate's measured mismatch (%s)", async (_locale, request) => {
		const [first, second] = (await runReplay(await a6Project(true), request, { testbench: [wrapChecks], implement: [await round(1), await fixtureFifo()], hints: true })).tasks;
		expect(first).not.toContain("Hint: full compares");
		expect(second).toContain("Hint: full compares unsigned wr_ptr - rd_ptr (both [AW:0])");
		expect(second).toContain("at least 32 bits");
		expect(second).not.toContain("every result is 0");
	}, 600000);

	it.each(requests)("delivers each candidate's own first failure once, without the candidate's path (%s)", async (_locale, request) => {
		const r = await l9(request);
		expect(r.status, r.log).toBe("failed");
		expect(r.called).toEqual(["implement", "implement", "implement"]);
		expect(r.buildCalls).toEqual([]);
		expect(r.original.after).toBe(r.original.before);
		const [first, second, third] = r.tasks as [string, string, string];
		// The first repair: the reused bench's recorded first failure, which l-oss9's worker never opened.
		expect(count(first, "fill cycle 15: full expected 0 observed 1 with 15 stored")).toBe(1);
		expect(first).not.toMatch(/cycle 301|did not reach/);
		// Round 2: round 1's candidate failed at random cycle 301, shown once, without the candidate's absolute path.
		expect(count(second, "random cycle 301: full expected 1 observed 0 with 16 stored")).toBe(1);
		expect(second).toContain("hw/tb/tb_sync_fifo_scoreboard.sv:24");
		expect(second).not.toMatch(/[A-Za-z]:\\[^\s]*candidate/);
		expect(second).toContain("The original symptom: fill cycle 15: full expected 0 observed 1 with 15 stored");
		expect(second).not.toContain("Hint: full compares");
		expect(third).toMatch(/did not reach \$finish within 30 s/);
		expect(count(third, "did not reach $finish")).toBe(1);
		expect(third).not.toMatch(/timeout[^\n]*expected \d/);
	}, 600000);

	it.each(requests)("pairs each rejected edit with its own result, and shows the latest diff once (%s)", async (_locale, request) => {
		const [, , third] = (await l9(request)).tasks as [string, string, string];
		// Round 3: round 2's diff appears once, and round 1's own result stays paired with its edit after the rollback.
		expect(count(third, "+ \tassign full = ($signed(wr_ptr) - $signed(rd_ptr)) == DEPTH;")).toBe(1);
		expect(third).toMatch(/- round 1: hw\/rtl\/sync_fifo\.sv: - \tassign full = \(wr_ptr - rd_ptr\) >= DEPTH - 1; \+ [^\n]*assign full = \(wr_ptr - rd_ptr\) == DEPTH;[^\n]* -> Check the requested change failed: random cycle 301: full expected 1 observed 0 with 16 stored/);
		expect(third).not.toMatch(/- round 2: .*-> /);
		expect(third).not.toContain("The FIFO full flag was incorrectly asserted");
	}, 600000);

	it.each(requests)("delivers the reproducer's recorded first failure to the first repair on the harness-bench route (%s)", async (_locale, request) => {
		const root = await a6Project(false);
		const r = await runReplay(root, request, { testbench: [wrapChecks], implement: [await fixtureFifo()] });
		expect(r.status, r.log + "\n" + r.stepText("acceptance")).toBe("done");
		const repair = r.tasks[1]!;
		expect(count(repair, "full expected 0 observed 1")).toBe(1);
		expect(repair).toMatch(/first failure \(ab_reproducer_tb\): full cycle \d+: full expected 0 observed 1/);
	}, 300000);
});

// REL3-A6 repeatability: l-oss12's round 2 reindented the whole file, so its diff showed only whitespace and the next
// repair never saw the signed comparison that timed out.
describe.skipIf(!hasSimulator)("REL3-A6 repair feedback · a reindented edit, replayed from l-oss12", () => {
	it.each(requests)("shows the edit's real change, not its whitespace (%s)", async (_locale, request) => {
		const round = (n: number) => readFile(path.join(replay, `l-oss12-round${n}-sync_fifo.sv`), "utf8");
		// The third entry is only a stand-in: the third request is built before that worker runs.
		const r = await runReplay(await a6Project(true), request, { testbench: [wrapChecks], implement: [await round(1), await round(2), await round(2)] });
		expect(r.status, r.log).toBe("failed");
		expect(r.buildCalls).toEqual([]);
		expect(r.original.after).toBe(r.original.before);
		const third = r.tasks[2]!;
		expect(third).toMatch(/did not reach \$finish/);
		const edit = third.slice(third.indexOf("Your previous edit"), third.indexOf("The original symptom"));
		expect(edit).toContain("logic signed [AW:0] diff;");
		expect(edit).toContain("assign full = (diff == DEPTH);");
		expect(edit).not.toContain("input  logic             clk,");
		expect(edit).toMatch(/whitespace/);
	}, 600000);
});

// REL3-A6 harness 2: why a swap of two nonblocking updates must stay visible in retry feedback. With both enables high
// the later update wins, so the two orders give different counts (an independent simulation, not the harness).
describe.skipIf(!hasSimulator)("REL3-A6 harness 2 · statement order decides simultaneous updates", () => {
	it("gives different counts for the two orders when both enables are high", async () => {
		const dir = await mkdtemp(path.join(tmpdir(), "a6-order-"));
		dirs.push(dir);
		const counter = (name: string, first: string, second: string) => `module ${name} (input logic clk, wr, rd, output logic [3:0] count);
	initial count = 4'd5;
	always_ff @(posedge clk) begin
		${first}
		${second}
	end
endmodule
`;
		await writeFile(path.join(dir, "counters.sv"), counter("inc_last", "if (rd) count <= count - 1;", "if (wr) count <= count + 1;") + counter("dec_last", "if (wr) count <= count + 1;", "if (rd) count <= count - 1;"));
		await writeFile(path.join(dir, "tb.sv"), `module tb;
	logic clk = 0, wr = 1, rd = 1;
	logic [3:0] a, b;
	inc_last u_a (.clk, .wr, .rd, .count(a));
	dec_last u_b (.clk, .wr, .rd, .count(b));
	initial begin #1 clk = 1; #1 $display("ORDER %0d %0d", a, b); $finish; end
endmodule
`);
		const compiled = spawnSync("iverilog", ["-g2012", "-o", "sim.vvp", "counters.sv", "tb.sv"], { cwd: dir, env, encoding: "utf8" });
		expect(compiled.status, compiled.stderr).toBe(0);
		const ran = spawnSync("vvp", ["sim.vvp"], { cwd: dir, env, encoding: "utf8" });
		expect(ran.stdout).toContain("ORDER 6 4");
	});
});

// REL3-A6 A/B/C (s2-3, s2-4-ja): the request names the wrapper stream_top, but the defect is in its child definition
// sync_fifo. Wrapper-only scope made every repair fail; a draining reproducer that also fails the correct FIFO was
// accepted by V1. The child scope is a choice the user makes, the contract says what a reproducer must show, and the
// harness monitor judges the bench's stimulus independently of the bench's own labels.
const nested = [
	["English", "The FIFO in stream_top holds only 15 words instead of 16. Fix it and run synthesis only."],
	["Japanese", "stream_top の FIFO が 16 ワードではなく 15 ワードしか保持しません。修正して、合成のみ実行してください。"],
] as const;
/** The overnight reproducer shape: the sink stays ready while "filling", so the FIFO drains and never fills. */
const drainingChecks = `${CHECKS}rd_en = 1;
wr_en = 1;
for (i = 0; i < 16; i = i + 1) begin
	wr_data = i;
	tick;
end
check_full(1);`;

describe("REL3-A6 A · the child definition is an explicit choice", () => {
	it.each(nested)("asks which definition to change, showing the hierarchy (%s)", async (_locale, request) => {
		const root = await a6Project(false);
		const before = await treeHash(root);
		const result = await prepareAutoFactory(root, request);
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.reason).toBe("ambiguous-target");
		expect(result.candidates).toEqual(["stream_top", "stream_top.u_fifo"]);
		expect(result.text).toContain("stream_top → u_fifo → sync_fifo (hw/rtl/sync_fifo.sv)");
		expect(await treeHash(root)).toBe(before);
	});
	it.each(nested)("an approved child path makes only the child definition editable; the wrapper stays the build top (%s)", async (_locale, request) => {
		const root = await a6Project(false);
		const result = await prepareAutoFactory(root, request, { target: "stream_top.u_fifo" });
		if (!result.ok) throw new Error(result.text);
		expect(result.plan.target.module).toBe("sync_fifo");
		expect(result.plan.editable).toEqual(["hw/rtl/sync_fifo.sv"]);
		expect(result.plan.target.instances.map((i) => `${i.parent}.${i.name}`)).toEqual(["stream_top.u_fifo"]);
		expect(result.workflow.vars.target).toBe("stream_top.u_fifo");
		expect(result.files["factory/tests/acceptance_tb.sv"]).toContain("sync_fifo #(.WIDTH(8), .DEPTH(16)) dut (");
		const config = JSON.parse(result.files["checks/bench-auto.json"]!);
		expect(config.checks.reproduce.contract).toMatchObject({ kind: "sync-queue", module: "sync_fifo", capacity: 16, requirement: { id: "capacity" } });
		expect(config.checks.acceptance.contract).toMatchObject({ capacity: 16 });
	});
	it("keeps the wrapper-only route when the user chooses the wrapper, and rejects an unknown path", async () => {
		const root = await a6Project(false);
		const wrapper = await prepareAutoFactory(root, nested[0][1], { target: "stream_top" });
		if (!wrapper.ok) throw new Error(wrapper.text);
		expect(wrapper.plan.editable).toEqual(["hw/rtl/stream_top.sv"]);
		const unknown = await prepareAutoFactory(root, nested[0][1], { target: "stream_top.u_missing" });
		expect(unknown.ok).toBe(false);
	});
	it("keeps a parent-only parameter change without a question", async () => {
		const root = await a6Project(false);
		const result = await prepareAutoFactory(root, "Change the FIFO depth in stream_top from 16 to 32.");
		if (!result.ok) throw new Error(result.text);
		expect(result.plan.editable).toEqual(["hw/rtl/stream_top.sv"]);
	});
});

describe.skipIf(!hasSimulator)("REL3-A6 B/C · the contract decides whether a bench shows the reported defect", () => {
	it.each(nested)("a draining reproducer goes back to the writer; a sound one leads to a verified child repair (%s)", async (_locale, request) => {
		const root = await a6Project(false);
		const r = await runReplay(root, request, { testbench: [drainingChecks, wrapChecks], implement: [await fixtureFifo()] }, {}, { target: "stream_top.u_fifo" });
		expect(r.status, r.log).toBe("done");
		expect(r.called).toEqual(["testbench", "testbench", "implement", "review"]);
		expect(r.verified).toBe(true);
		expect(r.changes).toEqual(["hw/rtl/sync_fifo.sv"]);
		expect(r.buildCalls).toHaveLength(1);
		expect(r.original.after).toBe(r.original.before);
	}, 300000);
	it("a writer that only drains triggers no RTL or build call", async () => {
		const root = await a6Project(false);
		const r = await runReplay(root, nested[0][1], { testbench: [drainingChecks], implement: [await fixtureFifo()] }, {}, { target: "stream_top.u_fifo" });
		expect(r.status).not.toBe("done");
		expect(r.called.filter((id) => id === "implement")).toEqual([]);
		expect(r.buildCalls).toEqual([]);
		expect(r.stepText("reproduce")).toMatch(/contract|never held 15 words/i);
	}, 300000);
	it.each(nested)("the protected scoreboard is reused when the contract links its failure to the capacity requirement (%s)", async (_locale, request) => {
		const root = await a6Project(true);
		const r = await runReplay(root, request, { testbench: [wrapChecks], implement: [await readFile(path.join(replay, "l-oss3-sync_fifo.sv"), "utf8"), await fixtureFifo()] }, {}, { target: "stream_top.u_fifo" });
		expect(r.status, r.log).toBe("done");
		expect(r.stepText("baseline")).toMatch(/reuse: tb_sync_fifo_scoreboard/);
		// The wrong-wrap repair is rejected before the build; the correct one passes and only then synthesizes.
		expect(r.called).toEqual(["implement", "implement", "review"]);
		expect(r.buildCalls).toHaveLength(1);
		expect(r.verified).toBe(true);
	}, 300000);
	it("a request with no resolvable contract does not reuse unrelated evidence", async () => {
		const root = await a6Project(true);
		const r = await runReplay(root, "sync_fifo sometimes misbehaves. Fix it, then run synthesis only.", { testbench: [wrapChecks], implement: [await fixtureFifo()] });
		expect(r.stepText("baseline")).not.toMatch(/reuse: /);
	}, 300000);
});

// REL3-A6 D2: live d-1's third candidate kept a separate occupancy counter whose two nonblocking updates race, so a
// simultaneous read and write at partial occupancy loses the increment. The driver's independent verdict carries one
// AB_OVERLAP line when such an overlap preceded its first mismatch; the retry on that rejected revision gets the hint.
// Offline: this measures fault localization in the request, not the model's next decision.
const overlapCounterFifo = `module sync_fifo #(
	parameter int WIDTH = 8,
	parameter int DEPTH = 16
) (
	input  logic             clk,
	input  logic             rst,
	input  logic             wr_en,
	input  logic [WIDTH-1:0] wr_data,
	input  logic             rd_en,
	output logic [WIDTH-1:0] rd_data,
	output logic             full,
	output logic             empty
);
	localparam int AW = $clog2(DEPTH);
	logic [WIDTH-1:0] mem [DEPTH];
	logic [AW-1:0] wr_ptr, rd_ptr;
	logic [AW:0] count;
	assign empty = (count == 0);
	assign full = (count == DEPTH);
	assign rd_data = mem[rd_ptr];
	always_ff @(posedge clk) begin
		if (rst) begin
			wr_ptr <= '0;
			rd_ptr <= '0;
			count <= '0;
		end else begin
			if (wr_en && !full) begin
				mem[wr_ptr] <= wr_data;
				wr_ptr <= wr_ptr + 1'b1;
				count <= count + 1'b1;
			end
			if (rd_en && !empty) begin
				rd_ptr <= rd_ptr + 1'b1;
				count <= count - 1'b1;
			end
		end
	end
endmodule
`;
describe.skipIf(!hasSimulator)("REL3-A6 D2 · a simultaneous-transfer counter repair, replayed", () => {
	const marker = /^AB_OVERLAP cycle=\d+ occupancy=\d+ clock=clk write=wr_en:1,full:0 read=rd_en:1,empty:0$/m;
	const overlapHint = /^Hint:.*\bcount\b/gm;
	const counterHints = (task: string) => (task.match(overlapHint) ?? []).length;
	const measure = (label: string, tasks: string[]) => {
		if (process.env.A6_MEASURE) console.log("D2_MEASURE " + label + " " + JSON.stringify(tasks.map((task) => ({ marker: marker.test(task), counterHints: counterHints(task) }))));
	};
	const counter = (variant: string) => overlapCounterFifo.replace("count <= '0;", variant);
	it.each(nested)("explains the lost update only to the retry after the rejected counter, then the correct repair builds (%s)", async (_locale, request) => {
		const on = await runReplay(await a6Project(true), request, { testbench: [wrapChecks], implement: [overlapCounterFifo, await fixtureFifo()], hints: true }, {}, { target: "stream_top.u_fifo" });
		measure("on", on.tasks);
		expect(on.status, on.log).toBe("done");
		expect(on.called).toEqual(["implement", "implement", "review"]);
		const [first, second] = on.tasks as [string, string];
		// The first repair sees the original defect only: no overlap evidence, no counter hint.
		expect(first).not.toMatch(marker);
		expect(counterHints(first)).toBe(0);
		// The retry sees the driver's normal mismatch with its overlap line right after it, and one counter hint.
		expect(second).toMatch(/FAIL: cycle \d+: \S+ expected \d+ observed \d+ with \d+ stored \(capacity 16\)\r?\nAB_OVERLAP cycle=/);
		expect(second).toMatch(marker);
		expect(counterHints(second)).toBe(1);
		// The rejected counter was never built; only the correct candidate was.
		expect(on.buildCalls).toHaveLength(1);
		expect(on.verified).toBe(true);
		expect(on.original.after).toBe(on.original.before);
		// Hints off: the same evidence, no hint.
		const off = await runReplay(await a6Project(true), request, { testbench: [wrapChecks], implement: [overlapCounterFifo, await fixtureFifo()], hints: false }, {}, { target: "stream_top.u_fifo" });
		measure("off", off.tasks);
		expect(off.status, off.log).toBe("done");
		expect(off.tasks[1]).toMatch(marker);
		expect(counterHints(off.tasks[1]!)).toBe(0);
		expect(off.buildCalls).toHaveLength(1);
	}, 600000);
	it.each(nested)("after the last attempt fails, sends no further worker, hint or build (%s)", async (_locale, request) => {
		const r = await runReplay(await a6Project(true), request, { testbench: [wrapChecks], implement: [counter("count <= '0;"), counter("count <= 0;"), counter("count <= {(AW+1){1'b0}};")], hints: true }, {}, { target: "stream_top.u_fifo" });
		measure("exhausted", r.tasks);
		expect(r.status, r.log).toBe("failed");
		expect(r.called).toEqual(["implement", "implement", "implement"]);
		expect(counterHints(r.tasks[0]!)).toBe(0);
		// Each retry follows its own rejected revision and holds at most one hint.
		expect(r.tasks.slice(1).map(counterHints)).toEqual([1, 1]);
		expect(r.buildCalls).toEqual([]);
		expect(r.original.after).toBe(r.original.before);
	}, 600000);
	it("does not trust an overlap line a bench prints itself", async () => {
		const forged = "FAIL: cycle 3: full expected 0 observed 1 with 3 stored (capacity 16)\\nAB_OVERLAP cycle=2 occupancy=3 clock=forged_clk write=wr_en:1,full:0 read=rd_en:1,empty:0";
		const root = await a6Project(true, (bench) => bench.replace("if (full !== (q.size() == DEPTH)) $fatal(1,", `if (full !== (q.size() == DEPTH)) begin $display("${forged}"); $fatal(1,`)
			.replace(/full, q\.size\(\)\);(\r?\n)/, "full, q.size()); end$1"));
		const r = await runReplay(root, nested[0][1], { testbench: [wrapChecks], implement: [await readFile(path.join(replay, "l-oss3-sync_fifo.sv"), "utf8"), await fixtureFifo()], hints: true }, {}, { target: "stream_top.u_fifo" });
		expect(r.tasks.length).toBeGreaterThan(1);
		for (const task of r.tasks) expect(task).not.toContain("forged_clk");
	}, 600000);
});
