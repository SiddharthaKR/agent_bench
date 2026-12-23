import { spawnSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { firstMismatch } from "../src/tools/tb_mismatch.ts";
import { runSim } from "../src/tools/run_sim.ts";
import { tbChecks } from "../src/tools/tb_checks.ts";
import { tbSkeleton } from "../src/tools/tb_skeleton.ts";
import type { Exec, ToolContext } from "../src/types.ts";

// TB-R3 (t03 c7880aa4-s1 and 493466b-s1): "FAIL q got 0 wanted 5" alone did not say which check failed, what the
// inputs were or what q was one sample earlier; the model changed scaffold lines and expected values instead.
const bench = (section: string) => ["module tb;", "\tinitial begin", "\t\ttick;", "\t\t// ---- CHECKS BEGIN ----", ...section.split("\n").map((l) => `\t\t${l}`), "\t\t// ---- CHECKS END ----", "\tend", "endmodule", ""].join("\n");
const SECTION = [
	"d = 5; en = 1; reset = 0; tick;",
	"check_hex(\"q\", q, 5);",
	"d = 9; en = 0; tick;",
	"check_hex(\"q\", q, 5);",
].join("\n");

describe("firstMismatch", () => {
	it("names the failing call, its inputs, the sample, and the previous passing sample of the same signal", () => {
		const text = firstMismatch([{ rel: "tb.v", text: bench(SECTION) }], ["PASS q", "FAIL q got 9 wanted 5", "1 TESTS FAILED"])!;
		expect(text).toContain("tb.v:8 `check_hex(\"q\", q, 5)` (signal q, label \"q\"), the 2nd check that ran, after section tick 2 (tick as the bench defines it)");
		expect(text).toContain("expected 5, observed 9");
		expect(text).toContain("Inputs set in the section by then: d = 9, en = 0, reset = 0.");
		expect(text).toContain("Previous sample of q (tb.v:6, after section tick 1): 5, as expected.");
		expect(text).toContain("never copy the observed value into the check");
	});
	it("omits what it cannot know: loops, a name that does not match, a first check with no earlier sample", () => {
		const loop = firstMismatch([{ rel: "tb.v", text: bench("repeat (3) begin tick; check_hex(\"q\", q, 1); end") }], ["PASS q", "FAIL q got 0 wanted 1"])!;
		expect(loop).toBe("First mismatch: label \"q\", the 2nd check that ran: expected 1, observed 0. (The section has loops or conditions, so the failing call's line is not named.) Before changing an expected value, check it against the request and the design; never copy the observed value into the check.");
		expect(firstMismatch([{ rel: "tb.v", text: bench(SECTION) }], ["FAIL other got 1 wanted 2"])).not.toContain("tb.v:");
		const first = firstMismatch([{ rel: "tb.v", text: bench(SECTION) }], ["FAIL q got 0 wanted 5"])!;
		expect(first).toContain("tb.v:6");
		expect(first).not.toContain("Previous sample");
		// Summary lines are not checks, and a passing run has no mismatch.
		expect(firstMismatch([{ rel: "tb.v", text: bench(SECTION) }], ["PASS q", "PASS q", "ALL TESTS PASSED"])).toBeUndefined();
		expect(firstMismatch([{ rel: "tb.v", text: bench(SECTION) }], ["FAIL no checks ran"])).toBeUndefined();
	});
	it("takes the previous sample from the same expression, not the same label, and only from a stated value", () => {
		const two = bench(["a = 1; tick;", "check(\"q\", q1, 1);", "check(\"q\", q2, 2);"].join("\n"));
		const text = firstMismatch([{ rel: "tb.v", text: two }], ["PASS q", "FAIL q got 0 wanted 2"])!;
		expect(text).toContain("(signal q2, label \"q\")");
		expect(text).not.toContain("Previous sample");
		const computed = bench(["a = 1; tick;", "check(\"q\", q, a + 1);", "tick;", "check(\"q\", q, 2);"].join("\n"));
		expect(firstMismatch([{ rel: "tb.v", text: computed }], ["PASS q", "FAIL q got 0 wanted 2"])).not.toContain("Previous sample");
	});
	it("does not call a tick a clock, and bounds long calls and many inputs", () => {
		// A clockless tb_skeleton bench defines tick as #10.
		const clockless = bench(["a = 1; tick;", "check(\"y\", y, 1);"].join("\n"));
		const text = firstMismatch([{ rel: "tb.v", text: clockless }], ["FAIL y got 0 wanted 1"])!;
		expect(text).toContain("after section tick 1 (tick as the bench defines it)");
		expect(text).not.toMatch(/clock/i);
		const name = "x".repeat(300);
		const many = Array.from({ length: 12 }, (_, i) => `in${i} = ${i};`).join(" ");
		const long = bench([`${many} tick;`, `check("${name}", ${"(a & b) | ".repeat(30)}c, 1);`].join("\n"));
		const bounded = firstMismatch([{ rel: "tb.v", text: long }], [`FAIL ${name} got 0 wanted 1`])!;
		expect(bounded.length).toBeLessThan(900);
		expect(bounded).toContain("(and 4 more)");
		expect(bounded).toContain("...");
	});
});

const hasIcarus = spawnSync("iverilog", ["-V"], { windowsHide: true }).status === 0;
describe.skipIf(!hasIcarus)("on a real simulation of a wrong design", { timeout: 60_000 }, () => {
	it("explains the hold mismatch of an enable that is ignored, and nothing for the correct design", async () => {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), "tb-r3-"));
		try {
			const dff = (wrong: boolean) => `module dff(input clk, input reset, input en, input [3:0] d, output reg [3:0] q);\nalways @(posedge clk) if (reset) q <= 0; else if (${wrong ? "1'b1" : "en"}) q <= d;\nendmodule\n`;
			const exec: Exec = async (program, args, opts) => {
				const r = spawnSync(program, args, { cwd: opts?.cwd, encoding: "utf8", windowsHide: true, timeout: 30_000 });
				return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "", timedOut: false, notFound: false };
			};
			const ctx = { workspace: root, commands: { compile: ["iverilog", "-g2012", "-o", "{out}", "{files}"], simulate: ["vvp", "{out}"] }, exec } as unknown as ToolContext;
			const run = async (wrong: boolean) => {
				await fs.writeFile(path.join(root, "dff.v"), dff(wrong));
				return runSim.run({ files: "dff.v tb_dff.v" }, ctx);
			};
			await fs.writeFile(path.join(root, "dff.v"), dff(false));
			expect((await tbSkeleton.run({ design: "dff.v", path: "tb_dff.v" }, ctx)).ok).toBe(true);
			expect((await tbChecks.run({ path: "tb_dff.v", content: "d = 5; en = 1; tick;\ncheck_hex(\"q\", q, 5);\nd = 9; en = 0; tick;\ncheck_hex(\"q\", q, 5);" }, ctx)).ok).toBe(true);
			const right = await run(false);
			expect(right.ok).toBe(true);
			const wrong = await run(true);
			expect(wrong.ok).toBe(false);
			expect(wrong.text).toMatch(/First mismatch: tb_dff\.v:\d+ `check_hex\("q", q, 5\)` \(signal q, label "q"\), the 2nd check that ran, after section tick 2 \(tick as the bench defines it\): expected 5, observed 9\./);
			expect(wrong.text).toContain("Inputs set in the section by then: d = 9, en = 0.");
			expect(wrong.text).toContain("as expected.");
		} finally { await fs.rm(root, { recursive: true, force: true }); }
	});
});

it("says nothing for a bench without CHECKS markers (its output format is its own)", () => {
	expect(firstMismatch([{ rel: "tb.v", text: "module tb; endmodule\n" }], ["FAIL q got 0 wanted 5"])).toBeUndefined();
});
