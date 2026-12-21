// D3 bench verdicts: a printed PASS is not enough; the simulator must also exit cleanly. Real Icarus benches are skipped when it is unavailable.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { withIcarusOnPath } from "../desktop/icarus-path.mjs";
import { benchVerdict, parseVerdict, simulate, type SimResult } from "../evals/d3/cases.ts";

const hasSimulator = spawnSync("iverilog", ["-V"], { env: withIcarusOnPath() }).status === 0;
const scratch = mkdtempSync(path.join(tmpdir(), "d3-verdict-test-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const sim = (over: Partial<SimResult>): SimResult => ({ kind: "ok", output: "", ms: 1, ...over });

describe("D3 verdict parsing", () => {
	for (const [lang, pass, fatal, error] of [
		["en", "PASS: all checks", "FATAL: tb.sv:9: late failure", "ERROR: tb.sv:8: bad state"],
		["ja", "PASS: すべて合格", "FATAL: tb.sv:9: 遅延した失敗", "ERROR: tb.sv:8: 不正な状態"],
	] as const) {
		it(`${lang}: Icarus FATAL: and ERROR: lines fail even after PASS`, () => {
			expect(parseVerdict(`${pass}\n${fatal}\n`)).toEqual({ pass: false, firstFailure: fatal });
			expect(parseVerdict(`${pass}\n${error}\n`)).toEqual({ pass: false, firstFailure: error });
			expect(parseVerdict(`${pass}\n`)).toEqual({ pass: true });
		});
	}

	it("keeps the first stdout FAIL line as the failure detail", () => {
		expect(parseVerdict("PASS: a\nFAIL: q got 1 wanted 2\nFATAL: tb.sv:3: stop\n")).toEqual({ pass: false, firstFailure: "FAIL: q got 1 wanted 2" });
		expect(benchVerdict(sim({ kind: "abnormal", code: 1, output: "FAIL: q got 1 wanted 2\n" }))).toEqual({ pass: false, firstFailure: "FAIL: q got 1 wanted 2" });
	});

	it("rejects a nonzero exit, a signal or truncated output after PASS", () => {
		expect(benchVerdict(sim({ kind: "abnormal", code: 3, output: "PASS: ok\n" }))).toEqual({ pass: false, firstFailure: "simulation exited with code 3" });
		expect(benchVerdict(sim({ kind: "abnormal", code: null, signal: "SIGKILL", output: "PASS: ok\n" }))).toEqual({ pass: false, firstFailure: "simulation killed by signal SIGKILL" });
		expect(benchVerdict(sim({ kind: "abnormal", code: null, truncated: true, output: "PASS: ok\n" }))).toEqual({ pass: false, firstFailure: "simulation output truncated" });
		expect(benchVerdict(sim({ kind: "timeout", output: "PASS: ok\n" }))).toEqual({ pass: false, firstFailure: "timeout" });
	});

	it("marks simulator unavailability as infrastructure, not a candidate failure", () => {
		expect(benchVerdict(sim({ kind: "infra", output: "iverilog not found" }))).toEqual({ pass: false, infra: true, firstFailure: "simulator unavailable" });
		expect(benchVerdict(sim({ kind: "ok", output: "PASS: ok\n" }))).toEqual({ pass: true });
	});
});

describe.skipIf(!hasSimulator)("D3 verdicts on real Icarus benches", () => {
	const bench = (name: string, body: string): string => {
		const dir = mkdtempSync(path.join(scratch, `${name}-`));
		const file = path.join(dir, "tb.sv");
		writeFileSync(file, `module tb;\n${body}\nendmodule\n`, "utf8");
		return file;
	};
	const verdictOf = async (name: string, body: string, timeoutMs?: number) => {
		const file = bench(name, body);
		const result = await simulate([file], "tb", path.dirname(file), timeoutMs);
		return { result, verdict: benchVerdict(result) };
	};

	for (const [lang, pass, late] of [["en", "PASS: all checks", "late failure"], ["ja", "PASS: すべて合格", "遅延した失敗"]] as const) {
		it(`${lang}: PASS followed by $fatal is a failure`, async () => {
			const { result, verdict } = await verdictOf(`fatal-${lang}`, `initial begin $display("${pass}"); $fatal(1, "${late}"); end`);
			expect(result.output).toContain(pass);
			expect(verdict.pass).toBe(false);
			expect(verdict.infra).toBeUndefined();
			expect(verdict.firstFailure).toMatch(/^FATAL:|^simulation exited/);
		}, 60_000);

		it(`${lang}: PASS followed by $error is a failure`, async () => {
			const { verdict } = await verdictOf(`error-${lang}`, `initial begin $display("${pass}"); $error("${late}"); $finish; end`);
			expect(verdict.pass).toBe(false);
			expect(verdict.firstFailure).toMatch(/^ERROR:/);
			expect(verdict.firstFailure).toContain(late);
		}, 60_000);

		it(`${lang}: a clean PASS still passes`, async () => {
			const { verdict } = await verdictOf(`ok-${lang}`, `initial begin $display("${pass}"); $finish; end`);
			expect(verdict).toEqual({ pass: true });
		}, 60_000);
	}

	it("output flooding after PASS is truncated and rejected", async () => {
		const { result, verdict } = await verdictOf("flood", `initial begin $display("PASS: ok"); forever begin $display("spam spam spam spam spam spam spam spam"); #1; end end`, 30_000);
		expect(result.truncated).toBe(true);
		expect(verdict).toEqual({ pass: false, firstFailure: "simulation output truncated" });
	}, 60_000);

	it("a hang after PASS is a timeout, not a pass", async () => {
		const { verdict } = await verdictOf("hang", `reg c = 0; initial $display("PASS: ok"); always #1 c = ~c;`, 4_000);
		expect(verdict).toEqual({ pass: false, firstFailure: "timeout" });
	}, 60_000);

	it("a compile timeout is tool infrastructure", async () => {
		const { result, verdict } = await verdictOf("compile-timeout", `initial $display("PASS: ok");`, 1);
		expect(result.kind).toBe("infra");
		expect(verdict.infra).toBe(true);
	}, 60_000);
});
