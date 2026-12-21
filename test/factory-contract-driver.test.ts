// REL3-A6 C: the generated Factory driver judges a check's runs by the independent queue evaluator on the harness's own
// per-cycle observations when the check carries a queue contract. Scripted benches, real Icarus, no model.
import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { withIcarusOnPath } from "../desktop/icarus-path.mjs";
import { AUTO_DRIVER_SOURCE } from "../src/factory/auto-driver.ts";
import type { QueueContract } from "../src/factory/queue-contract.ts";
import { realExec } from "../src/tools/exec.ts";

const base = path.resolve(import.meta.dirname, "fixtures", "projects", "fifo-active-srcset", "hw", "rtl", "sync_fifo.sv");
const replay = path.resolve(import.meta.dirname, "fixtures", "a6-replay");
const env = withIcarusOnPath();
const hasSimulator = spawnSync("iverilog", ["-V"], { env }).status === 0;
const dirs: string[] = [];
afterEach(async () => {
	vi.unstubAllEnvs();
	await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const good = "assign full = wr_ptr[AW-1:0] == rd_ptr[AW-1:0] && wr_ptr[AW] != rd_ptr[AW];";
const early = "assign full = (wr_ptr - rd_ptr) >= DEPTH - 1;";
const contract: QueueContract = {
	kind: "sync-queue", module: "sync_fifo", params: { WIDTH: "8", DEPTH: "16" }, capacity: 16, capacitySource: "request",
	requirement: { id: "capacity", text: "sync_fifo accepts only 15 words: full asserts one entry early" },
	roles: { clock: "clk", reset: { name: "rst", activeLow: false }, inValid: "wr_en", inReady: { name: "full", inverted: true }, inData: "wr_data", outValid: { name: "empty", inverted: true }, outReady: "rd_en", outData: "rd_data" },
	sampling: "before-rising-edge", transfer: "valid-and-ready", simultaneousAtFull: "blocked", sources: {},
};
const ports = ["clk", "rst", "wr_en", "wr_data", "rd_en", "rd_data", "full", "empty"];
const inputs = ["rst", "wr_en", "wr_data", "rd_en"];
const target = { target: "sync_fifo", inputs, ports, reset: { name: "rst", activeLow: false } };

/** A disposable directory with the FIFO design, the given bench files and a sealed check config. */
async function project(rtl: string, files: Record<string, string>, checks: Record<string, unknown>, original?: string): Promise<string> {
	const dir = await mkdtemp(path.join(tmpdir(), "contract-driver-"));
	dirs.push(dir);
	await mkdir(path.join(dir, "checks"), { recursive: true });
	await writeFile(path.join(dir, "sync_fifo.sv"), rtl);
	if (original !== undefined) { await mkdir(path.join(dir, "orig")); await writeFile(path.join(dir, "orig", "sync_fifo.sv"), original); }
	for (const [file, text] of Object.entries(files)) await writeFile(path.join(dir, file), text);
	await writeFile(path.join(dir, "checks", "bench-auto.json"), JSON.stringify({ simulator: "icarus", design: ["sync_fifo.sv"], include: [], original: original !== undefined ? { "sync_fifo.sv": "orig/sync_fifo.sv" } : {}, checks }));
	await writeFile(path.join(dir, "driver.mjs"), AUTO_DRIVER_SOURCE);
	return dir;
}
async function drive(dir: string, check: string): Promise<{ code: number | null; text: string }> {
	const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path")!;
	vi.stubEnv(pathKey, env[pathKey]);
	const out = await realExec(process.execPath, ["driver.mjs", check], { cwd: dir, timeoutMs: 120000 });
	return { code: out.code, text: out.stdout + out.stderr };
}

const fifo = async () => readFile(base, "utf8");
const defective = async () => (await fifo()).replace(good, early);
const scoreboard = () => readFile(path.join(replay, "tb_sync_fifo_scoreboard.sv"), "utf8");
const baselineCheck = (extra: Record<string, unknown> = {}) => ({ files: ["tb_sync_fifo_scoreboard.sv"], top: "tb_sync_fifo_scoreboard", seconds: 120, baseline: true, ...target, reported: [], unknowns: false, ...extra });

/** A reproducer around the FIFO: reset, `writes` words with `rd_en` held at `reads`, then a check of `full`. */
const bench = (writes: number, reads: 0 | 1, expectFull: 0 | 1) => `module repro_tb;
	logic clk = 0, rst = 1, wr_en = 0, rd_en = 0;
	logic [7:0] wr_data = 0;
	wire [7:0] rd_data;
	wire full, empty;
	sync_fifo #(.WIDTH(8), .DEPTH(16)) dut (.*);
	always #5 clk = ~clk;
	initial begin
		repeat (2) @(posedge clk);
		@(negedge clk) rst = 0;
		for (int i = 0; i < ${writes}; i++) begin @(negedge clk); wr_en = 1; rd_en = ${reads}; wr_data = i[7:0]; end
		@(negedge clk) wr_en = 0;
		#1;
		if (full !== ${expectFull}) $fatal(1, "FAIL: full cycle ${writes + 1}: full expected ${expectFull} observed %b", full);
		$display("PASS: repro");
		$finish;
	end
endmodule
`;
const reproduceCheck = (extra: Record<string, unknown> = {}) => ({ files: ["tb.sv"], seconds: 60, reproduce: true, ...target, reported: ["full"], unknowns: false, ...extra });

describe.skipIf(!hasSimulator)("REL3-A6 C S1 · a failing project bench qualifies through the contract, with no port typed", () => {
	it("reuses the protected scoreboard when the evaluator shows a capacity discrepancy at the contract's instance", async () => {
		const dir = await project(await defective(), { "tb_sync_fifo_scoreboard.sv": await scoreboard() }, { baseline: baselineCheck({ contract }) });
		const out = await drive(dir, "baseline");
		expect(out.code ?? 0).toBe(0);
		expect(out.text).toMatch(/^reuse: tb_sync_fifo_scoreboard \(record sha256 [0-9a-f]{64}\) shows the reported problem/m);
		expect(out.text).toMatch(/^reuse: independent check: cycle \d+: full expected 0 observed 1 with 15 stored \(capacity 16\)/m);
		expect(out.text).toMatch(/^first failure \(tb_sync_fifo_scoreboard\): .*full expected 0 observed 1/m);
		expect(out.text).not.toMatch(/AB_OBS/);
		for (const line of out.text.split("\n")) expect(line.length).toBeLessThan(400);
		const record = JSON.parse(await readFile(path.join(dir, "factory", "evidence", "reproduction.json"), "utf8"));
		expect(record).toMatchObject({ source: "baseline", top: "tb_sync_fifo_scoreboard", contract: { requirement: "capacity" } });
	});

	it("keeps today's refusal without a contract", async () => {
		const dir = await project(await defective(), { "tb_sync_fifo_scoreboard.sv": await scoreboard() }, { baseline: baselineCheck() });
		const out = await drive(dir, "baseline");
		expect(out.code ?? 0).toBe(0);
		expect(out.text).toMatch(/is not reused as the reproduction \(inconclusive: the request names no port of sync_fifo for it to show\)/);
		expect(out.text).not.toMatch(/^reuse:/m);
	});

	it("does not reuse it when the contract's instance is not unique", async () => {
		const twice = (await scoreboard()).replace("always #5 clk = ~clk;", "always #5 clk = ~clk;\n\tsync_fifo #(.WIDTH(WIDTH), .DEPTH(DEPTH)) spare (.clk(clk), .rst(rst), .wr_en(1'b0), .wr_data('0), .rd_en(1'b0), .rd_data(), .full(), .empty());");
		const dir = await project(await defective(), { "tb_sync_fifo_scoreboard.sv": twice }, { baseline: baselineCheck({ contract }) });
		const out = await drive(dir, "baseline");
		expect(out.text).toMatch(/is not reused as the reproduction \(inconclusive: the queue contract is not shown: inconclusive: .*not unique in tb_sync_fifo_scoreboard/);
		expect(out.text).not.toMatch(/^reuse:/m);
	});

	it("does not reuse a bench that fails for a reason the evaluator cannot see (correct FIFO, forced failure)", async () => {
		const forced = (await scoreboard()).replace("repeat (DEPTH + 2) step(\"drain\", 0, 1);", "repeat (DEPTH + 2) step(\"drain\", 0, 1);\n\t\t$fatal(1, \"FAIL: empty cycle 99: empty expected 0 observed 1\");");
		const dir = await project(await fifo(), { "tb_sync_fifo_scoreboard.sv": forced }, { baseline: baselineCheck({ contract }) });
		const out = await drive(dir, "baseline");
		expect(out.text).not.toMatch(/^reuse:/m);
		expect(out.text).toMatch(/is not reused as the reproduction \(inconclusive: the queue contract is not shown: .*no capacity discrepancy up to the bench's first stop/);
	});
});

describe.skipIf(!hasSimulator)("REL3-A6 C S2 · a reproducer is accepted only when the evaluator backs its failure", () => {
	it("rejects a real discrepancy on a different elaborated depth", async () => {
		const tb = bench(8, 0, 0).replace(".DEPTH(16)", ".DEPTH(8)");
		const out = await drive(await project(await fifo(), { "tb.sv": tb }, { reproduce: reproduceCheck({ contract }) }), "reproduce");
		expect(out.text).not.toMatch(/^reproduced:/m);
		expect(out.text).toMatch(/parameter DEPTH/);
	});

	it("ignores bench-printed queue samples even if the values would prove a discrepancy", async () => {
		const tb = bench(4, 0, 1).replace("#1;", '#1; $display("AB_OBS 8 rst=0 wr_en=0 full=1 wr_data=00000000 empty=0 rd_en=0 rd_data=00000000");');
		const out = await drive(await project(await fifo(), { "tb.sv": tb }, { reproduce: reproduceCheck({ contract }) }), "reproduce");
		expect(out.text).not.toMatch(/^reproduced:/m);
		expect(out.code).toBe(1);
	});

	it("never borrows a later clock from a bench that kept running after failure", async () => {
		const tb = bench(15, 0, 0).replace("#1;", '#1; $display("FAIL: full cycle 16: full expected 0 observed 1"); @(posedge clk); #1;');
		const out = await drive(await project(await defective(), { "tb.sv": tb }, { reproduce: reproduceCheck({ contract }) }), "reproduce");
		expect(out.text).not.toMatch(/^reproduced:/m);
		expect(out.code).toBe(1);
	});

	it("rejects the draining reproducer (out_ready held, the queue never fills) with the evaluator's reason", async () => {
		// The overnight shape: 16 writes with the read side held ready, then a check that expects the queue to be full.
		const out = await drive(await project(await defective(), { "tb.sv": bench(16, 1, 1) }, { reproduce: reproduceCheck({ contract }) }), "reproduce");
		expect(out.code).toBe(1);
		expect(out.text).not.toMatch(/^reproduced:/m);
		expect(out.text).toMatch(/the reproducer could not show the reported problem \(contract: inconclusive: .*never held 15 words/);
		expect(out.text).toMatch(/No RTL was changed/);
	});

	it("accepts a sound no-drain reproducer and prints the evaluator's text", async () => {
		const out = await drive(await project(await defective(), { "tb.sv": bench(15, 0, 0) }, { reproduce: reproduceCheck({ contract }) }), "reproduce");
		expect(out.code ?? 0).toBe(0);
		expect(out.text).toMatch(/^reproduced: the bench fails on the unmodified design/m);
		expect(out.text).toMatch(/^independent check: cycle \d+: full expected 0 observed 1 with 15 stored/m);
		expect(out.text).toMatch(/^first failure \(repro_tb\): full cycle 16: full expected 0 observed 1/m);
	});

	it("without a contract, the same two benches behave exactly as before", async () => {
		const drain = await drive(await project(await defective(), { "tb.sv": bench(16, 1, 1) }, { reproduce: reproduceCheck() }), "reproduce");
		expect(drain.code ?? 0).toBe(0);
		expect(drain.text).toMatch(/^reproduced: the bench fails on the unmodified design \(first failure: full cycle 17: full expected 1 observed 0\)$/m);
		expect(drain.text).not.toMatch(/independent check|contract:/);
		const sound = await drive(await project(await defective(), { "tb.sv": bench(15, 0, 0) }, { reproduce: reproduceCheck() }), "reproduce");
		expect(sound.text).toMatch(/^reproduced: the bench fails on the unmodified design \(first failure: full cycle 16: full expected 0 observed 1\)$/m);
		expect(sound.text).not.toMatch(/independent check|AB_OBS/);
	});
});

describe.skipIf(!hasSimulator)("REL3-A6 C · acceptance with the contract", () => {
	/** Baseline on the defective design records the reuse; then the candidate replaces the design and acceptance runs. */
	async function accept(candidate: string): Promise<{ code: number | null; text: string }> {
		const checks = { baseline: baselineCheck({ contract }), acceptance: { files: ["factory/tests/acceptance_tb.sv"], seconds: 120, control: true, contract } };
		const dir = await project(await defective(), { "tb_sync_fifo_scoreboard.sv": await scoreboard() }, checks);
		expect((await drive(dir, "baseline")).text).toMatch(/^reuse:/m);
		await writeFile(path.join(dir, "sync_fifo.sv"), candidate);
		return drive(dir, "acceptance");
	}

	it("passes the correct design: the bench passes and the evaluator finds no discrepancy", async () => {
		const out = await accept(await fifo());
		expect(out.code ?? 0).toBe(0);
		expect(out.text).toMatch(/BENCH_AUTO acceptance PASS \(tb_sync_fifo_scoreboard, .*the independent capacity check finds no discrepancy\)/);
	});

	it("fails the wrong-wrap control with the first failure the repair worker needs", async () => {
		const out = await accept(await readFile(path.join(replay, "l-oss3-sync_fifo.sv"), "utf8"));
		expect(out.code).toBe(1);
		expect(out.text).toMatch(/^FAIL: cycle \d+: (?:full|empty) expected/m);
		expect(out.text).not.toMatch(/INCONCLUSIVE/);
	});

	it("fails the still-defective design with the evaluator's one-line text", async () => {
		const out = await accept(await defective());
		expect(out.code).toBe(1);
		expect(out.text).toMatch(/^FAIL: cycle \d+: full expected 0 observed 1 with 15 stored \(capacity 16\)$/m);
	});

	it("is INCONCLUSIVE, not a design failure, when the bench passes without ever filling the queue", async () => {
		const checks = { acceptance: { files: ["tb.sv"], seconds: 60, control: true, contract } };
		const light = bench(4, 0, 0);
		const dir = await project(await fifo(), { "tb.sv": light }, checks, await defective());
		const out = await drive(dir, "acceptance");
		expect(out.code).toBe(1);
		expect(out.text).toMatch(/^FAIL: INCONCLUSIVE: the capacity requirement is not judged \(inconclusive: /m);
	});

	// REL3-A6 D2: the saved d-1 shape. The occupancy counter is written by two separate nonblocking statements, so a
	// simultaneous accepted read and write loses its increment. Only candidate acceptance appends the overlap evidence.
	const lostIncrement = async () => (await fifo())
		.replace("logic [AW:0] wr_ptr, rd_ptr;", "logic [AW:0] wr_ptr, rd_ptr, count;")
		.replace("assign empty = wr_ptr == rd_ptr;", "assign empty = count == 0;")
		.replace(good, "assign full = count == DEPTH;")
		.replace("\t\t\trd_ptr <= '0;\n", "\t\t\trd_ptr <= '0;\n\t\t\tcount <= '0;\n")
		.replace("wr_ptr <= wr_ptr + 1'b1;", "wr_ptr <= wr_ptr + 1'b1;\n\t\t\t\tcount <= count + 1'b1;")
		.replace("if (rd_en && !empty) rd_ptr <= rd_ptr + 1'b1;", "if (rd_en && !empty) begin rd_ptr <= rd_ptr + 1'b1; count <= count - 1'b1; end");
	const overlapped = /^FAIL: cycle \d+: empty expected 0 observed 1 with \d+ stored \(capacity 16\)\r?\nAB_OVERLAP cycle=\d+ occupancy=(?:[1-9]|1[0-5]) clock=clk write=wr_en:1,full:0 read=rd_en:1,empty:0\r?$/m;

	it("appends the first valid overlap to a reused acceptance failure, once", async () => {
		const candidate = await lostIncrement();
		expect(candidate).toContain("count <= count - 1'b1;");
		const out = await accept(candidate);
		expect(out.code).toBe(1);
		expect(out.text).toMatch(overlapped);
		expect(out.text.match(/AB_OVERLAP/g)).toHaveLength(1);
	});

	it("appends it to a direct acceptance failure, and never to the baseline", async () => {
		const checks = { acceptance: { files: ["tb_sync_fifo_scoreboard.sv"], top: "tb_sync_fifo_scoreboard", seconds: 120, contract }, baseline: baselineCheck({ contract }) };
		const dir = await project(await lostIncrement(), { "tb_sync_fifo_scoreboard.sv": await scoreboard() }, checks);
		const out = await drive(dir, "acceptance");
		expect(out.code).toBe(1);
		expect(out.text).toMatch(overlapped);
		const base = await drive(dir, "baseline");
		expect(base.text).toMatch(/fails on the unmodified design/);
		expect(base.text).not.toMatch(/AB_OVERLAP/);
	});

	it("does not append it without a prior overlap (premature full)", async () => {
		const out = await accept(await defective());
		expect(out.text).not.toMatch(/AB_OVERLAP/);
	});

	it("keeps a failure printed after a bench marker: the bench fails, only the forged payload is hidden", async () => {
		const checks = { acceptance: { files: ["tb.sv"], seconds: 60, contract } };
		for (const line of ["AB_OVERLAP cycle=3 occupancy=2 clock=forged_clk write=wr_en:1,full:0 read=rd_en:1,empty:0 FAIL: bad", "[tb] AB_OVERLAP FAIL: bad", "note:AB_OVERLAP cycle=1 MISMATCH"]) {
			const tb = bench(18, 0, 1).replace("#1;", `#1; $display("${line}");`);
			const out = await drive(await project(await fifo(), { "tb.sv": tb }, checks), "acceptance");
			expect(out.code, line).toBe(1);
			expect(out.text).not.toMatch(/BENCH_AUTO acceptance PASS/);
			expect(out.text).toMatch(/\b(?:FAIL: bad|MISMATCH)\b/);
			expect(out.text).not.toMatch(/AB_OVERLAP|forged_clk/);
		}
	});

	it("strips a bench-printed marker, plain or prefixed, and never lets it decide the verdict", async () => {
		const forge = (tb: string) => tb.replace("#1;", '#1; $display("AB_OVERLAP cycle=3 occupancy=2 clock=forged_clk write=wr_en:1,full:0 read=rd_en:1,empty:0"); $display("[tb] AB_OVERLAP cycle=4 occupancy=1 clock=clk write=wr_en:1,full:0 read=rd_en:1,empty:0 PASS");');
		const checks = { acceptance: { files: ["tb.sv"], seconds: 60, contract } };
		const ok = await drive(await project(await fifo(), { "tb.sv": forge(bench(18, 0, 1)) }, checks), "acceptance");
		expect(ok.code ?? 0).toBe(0);
		expect(ok.text).toMatch(/BENCH_AUTO acceptance PASS \(repro_tb\)/);
		expect(ok.text).not.toMatch(/AB_OVERLAP|forged_clk/);
		expect(ok.text).toMatch(/^\[tb\] \(bench overlap\) PASS\r?$/m);
		const bad = await drive(await project(await defective(), { "tb.sv": forge(bench(18, 0, 1)) }, checks), "acceptance");
		expect(bad.code).toBe(1);
		expect(bad.text).toMatch(/^FAIL: cycle \d+: full expected 0 observed 1 with 15 stored \(capacity 16\)\r?$/m);
		expect(bad.text).not.toMatch(/AB_OVERLAP/);
		const silent = forge(bench(18, 0, 1)).replace('$display("PASS: repro");', "");
		const none = await drive(await project(await fifo(), { "tb.sv": silent }, checks), "acceptance");
		expect(none.code).toBe(1);
		expect(none.text).toMatch(/no success marker/);
	});

	it("catches a defect a passing written bench misses:the bench and the defective design agree, the evaluator does not", async () => {
		// 18 writes with no reads, then a check that full is set: the correct design and the early-full design both satisfy it.
		const fills = bench(18, 0, 1);
		const checks = { acceptance: { files: ["tb.sv"], seconds: 60, contract } };
		const ok = await drive(await project(await fifo(), { "tb.sv": fills }, checks), "acceptance");
		expect(ok.code ?? 0).toBe(0);
		expect(ok.text).toMatch(/BENCH_AUTO acceptance PASS \(repro_tb\)/);
		const bad = await drive(await project(await defective(), { "tb.sv": fills }, checks), "acceptance");
		expect(bad.code).toBe(1);
		expect(bad.text).toMatch(/^PASS: repro$/m);
		expect(bad.text).toMatch(/^FAIL: cycle \d+: full expected 0 observed 1 with 15 stored \(capacity 16\)$/m);
	});
});
