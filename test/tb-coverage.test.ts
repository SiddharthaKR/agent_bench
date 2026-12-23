import { spawnSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { benchCoverage } from "../src/tools/tb_coverage.ts";
import { runSim } from "../src/tools/run_sim.ts";
import { tbChecks } from "../src/tools/tb_checks.ts";
import { tbSkeleton } from "../src/tools/tb_skeleton.ts";
import type { Exec, ToolContext } from "../src/types.ts";

// P5 (t03 cd49f011-s2): a bench with one check, after enable, passed its own run and caught one of three faulty
// designs. The faulty designs below live only in this test (negative controls, never in solver context).
const bench = (head: string, section: string) => ["module tb;", "\treg clk;", "\treg reset;", "\treg en;", "\treg [3:0] d;", "\twire [3:0] q;", "\tdff dut (.clk(clk), .reset(reset), .en(en), .d(d), .q(q));", "\tinitial begin", ...head.split("\n").map((l) => `\t\t${l}`), "\t\t// ---- CHECKS BEGIN ----", ...section.split("\n").map((l) => `\t\t${l}`), "\t\t// ---- CHECKS END ----", "\tend", "endmodule", ""].join("\n");
const HEAD = "reset = 1;\nen = 0;\nd = 0;\nrepeat (3) tick;\nreset = 0;";

describe("benchCoverage", () => {
	it("names the drive cases no check runs in (the cd49f011-s2 shape, with its #10 delays), EN and JA", () => {
		const s2 = bench(HEAD, "d = 4'b1010;\nclk = 0;\nen = 0;\nreset = 1;\n#10 reset = 0;\n#10 en = 1;\n#10 clk = 1;\n#10 clk = 0;\ncheck(\"q should be 4'b1010\", q, 4'b1010);");
		expect(benchCoverage([{ rel: "tb.v", text: s2 }])).toBe("Coverage (separate from the pass): no check runs with reset = 1; no check runs with en = 0; d is checked at one value only. The run shows only the cases it checks; add checks for these cases, with the values the request expects, using tb_checks.");
		expect(benchCoverage([{ rel: "tb.v", text: s2 }], true)).toBe("カバレッジ (合格とは別): reset = 1 のときのチェックがありません、en = 0 のときのチェックがありません、d はチェック時に 1 つの値しか取っていません。この実行で確認できたのはチェックした場合だけです。これらの場合を、依頼で期待される値とともに tb_checks で追加してください。");
	});
	it("says nothing for full coverage, loops, no checks, or a bench without markers", () => {
		const full = "d = 5; en = 1; tick;\ncheck_hex(\"q\", q, 5);\nd = 9; en = 0; tick;\ncheck_hex(\"q\", q, 5);\nreset = 1; tick;\ncheck_hex(\"q\", q, 0);";
		expect(benchCoverage([{ rel: "tb.v", text: bench(HEAD, full) }])).toBeUndefined();
		expect(benchCoverage([{ rel: "tb.v", text: bench(HEAD, "repeat (2) begin en = 1; tick; check(\"q\", q, 1); end") }])).toBeUndefined();
		expect(benchCoverage([{ rel: "tb.v", text: bench(HEAD, "en = 1; tick;") }])).toBeUndefined();
		expect(benchCoverage([{ rel: "tb.v", text: "module tb; reg en; dut u(.en(en)); initial begin en = 1; end endmodule\n" }])).toBeUndefined();
	});
});

const hasIcarus = spawnSync("iverilog", ["-V"], { windowsHide: true }).status === 0;
const DESIGNS = [
	{
		name: "register with enable and reset",
		module: (body: string) => `module dut(input clk, input reset, input en, input [3:0] d, output reg [3:0] q);\nalways @(posedge clk) ${body}\nendmodule\n`,
		right: "if (reset) q <= 0; else if (en) q <= d;",
		faults: { "enable ignored": "if (reset) q <= 0; else q <= d;", "reset ignored": "if (en) q <= d;", "data inverted": "if (reset) q <= 0; else if (en) q <= ~d;" },
		weak: "d = 4'b1010; en = 1; tick;\ncheck_hex(\"q\", q, 4'b1010);",
		strong: "d = 5; en = 1; tick;\ncheck_hex(\"q\", q, 5);\nd = 9; en = 0; tick;\ncheck_hex(\"q\", q, 5);\nen = 1; tick;\ncheck_hex(\"q\", q, 9);\nreset = 1; tick;\ncheck_hex(\"q\", q, 0);\nreset = 0; en = 0; tick;\ncheck_hex(\"q\", q, 0);",
	},
	{
		name: "counter with enable and reset",
		module: (body: string) => `module dut(input clk, input reset, input en, output reg [3:0] q);\nalways @(posedge clk) ${body}\nendmodule\n`,
		right: "if (reset) q <= 0; else if (en) q <= q + 1;",
		faults: { "enable ignored": "if (reset) q <= 0; else q <= q + 1;", "reset ignored": "if (en) q <= q + 1;", "counts by two": "if (reset) q <= 0; else if (en) q <= q + 2;" },
		weak: "en = 1; tick;\ncheck_hex(\"q\", q, 1);",
		strong: "en = 0; tick;\ncheck_hex(\"q\", q, 0);\nen = 1; tick;\ncheck_hex(\"q\", q, 1);\ntick;\ncheck_hex(\"q\", q, 2);\nen = 0; tick;\ncheck_hex(\"q\", q, 2);\nreset = 1; tick;\ncheck_hex(\"q\", q, 0);\nreset = 0; en = 1; tick;\ncheck_hex(\"q\", q, 1);",
	},
	{
		name: "loadable shift register",
		module: (body: string) => `module dut(input clk, input reset, input load, input [3:0] din, output reg [3:0] q);\nalways @(posedge clk) ${body}\nendmodule\n`,
		right: "if (reset) q <= 0; else if (load) q <= din; else q <= {q[2:0], 1'b0};",
		faults: { "load ignored": "if (reset) q <= 0; else q <= {q[2:0], 1'b0};", "reset ignored": "if (load) q <= din; else q <= {q[2:0], 1'b0};", "shifts the wrong way": "if (reset) q <= 0; else if (load) q <= din; else q <= {1'b0, q[3:1]};" },
		weak: "din = 4'b0011; load = 1; tick;\ncheck_hex(\"q\", q, 3);",
		strong: "din = 4'b0011; load = 1; tick;\ncheck_hex(\"q\", q, 3);\nload = 0; tick;\ncheck_hex(\"q\", q, 6);\ndin = 4'b1001; tick;\ncheck_hex(\"q\", q, 'hc);\nreset = 1; tick;\ncheck_hex(\"q\", q, 0);\nreset = 0; load = 1; tick;\ncheck_hex(\"q\", q, 9);",
	},
] as const;

describe.skipIf(!hasIcarus)("coverage against correct and independently faulty designs (real Icarus)", { timeout: 120_000 }, () => {
	for (const design of DESIGNS) {
		it(design.name, async () => {
			const root = await fs.mkdtemp(path.join(os.tmpdir(), "tb-cov-"));
			try {
				const exec: Exec = async (program, args, opts) => {
					const r = spawnSync(program, args, { cwd: opts?.cwd, encoding: "utf8", windowsHide: true, timeout: 30_000 });
					return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "", timedOut: false, notFound: false };
				};
				const ctx = { workspace: root, commands: { compile: ["iverilog", "-g2012", "-o", "{out}", "{files}"], simulate: ["vvp", "{out}"] }, exec } as unknown as ToolContext;
				const sim = async (body: string) => { await fs.writeFile(path.join(root, "dut.v"), design.module(body)); return runSim.run({ files: "dut.v tb_dut.v" }, ctx); };
				await fs.writeFile(path.join(root, "dut.v"), design.module(design.right));
				expect((await tbSkeleton.run({ design: "dut.v", path: "tb_dut.v" }, ctx)).ok).toBe(true);
				for (const [kind, section] of [["weak", design.weak], ["strong", design.strong]] as const) {
					expect((await tbChecks.run({ path: "tb_dut.v", content: section }, ctx)).ok).toBe(true);
					const right = await sim(design.right);
					expect(right.ok, `${kind} bench on the correct design`).toBe(true);
					const caught = [];
					for (const [fault, body] of Object.entries(design.faults)) if (!(await sim(body)).ok) caught.push(fault);
					if (kind === "weak") {
						// The weak bench lets at least one faulty design pass, and its passing run says what it never checked.
						expect(caught.length, `faults caught by the weak bench: ${caught.join(", ")}`).toBeLessThan(3);
						expect(right.text).toContain("Coverage (separate from the pass):");
					} else {
						expect(caught).toEqual(Object.keys(design.faults));
						expect(right.text).not.toContain("Coverage");
					}
				}
			} finally { await fs.rm(root, { recursive: true, force: true }); }
		});
	}
});
