import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { toAgentTool } from "../src/agent.ts";
import { runSim } from "../src/tools/run_sim.ts";
import { writeFile } from "../src/tools/write_file.ts";
import type { Exec, ExecResult, ToolContext } from "../src/types.ts";

// RV1b (cd49f011-s2 t03 #4): the agent's own bench had wrong expected values, and "each result equals an earlier test's
// expected value, so the output is late" blamed the design. A bench the agent wrote or edited in this session can be
// the wrong side, so that inference is left out for it; a bench the user supplied keeps it. firstMismatch stays in both.
const DUT = "module shifter(input clk, input [3:0] d, output reg [3:0] q);\n\talways @(posedge clk) q <= d;\nendmodule\n";
const BENCH = [
	"module tb_shifter;",
	"\treg clk = 0; reg [3:0] d; wire [3:0] q;",
	"\tshifter dut(.clk(clk), .d(d), .q(q));",
	"\tinitial begin",
	"\t\t// ---- CHECKS BEGIN ----",
	"\t\td = 1; tick;",
	"\t\tcheck_hex(\"q\", q, 1);",
	"\t\td = 2; tick;",
	"\t\tcheck_hex(\"q\", q, 2);",
	"\t\td = 3; tick;",
	"\t\tcheck_hex(\"q\", q, 3);",
	"\t\t// ---- CHECKS END ----",
	"\tend",
	"endmodule",
	"",
].join("\n");
// Each observed value is the previous check's expected value: the pattern the late-output hint keys on.
const LATE = "FAIL q got 0 wanted 1\nFAIL q got 1 wanted 2\nFAIL q got 2 wanted 3\n3 TESTS FAILED\n";

let ws: string;
beforeEach(async () => {
	ws = await fs.mkdtemp(path.join(os.tmpdir(), "late-hint-"));
	await fs.writeFile(path.join(ws, "shifter.v"), DUT);
});
afterEach(() => fs.rm(ws, { recursive: true, force: true }));

const res = (p: Partial<ExecResult> = {}): ExecResult => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false, ...p });
function session(): ToolContext {
	// compile succeeds, then the simulation prints the late pattern.
	const exec: Exec = async (program) => program === "vvp" ? res({ stdout: LATE }) : res();
	return { workspace: ws, exec, commands: { compile: ["iverilog", "-o", "{out}", "{files}"], simulate: ["vvp", "{out}"] } };
}
const call = async (ctx: ToolContext, spec: typeof runSim, params: Record<string, string>) => {
	const out = await toAgentTool(spec, ctx).execute("id", params as never, undefined as never);
	return (out.content[0] as { text: string }).text;
};

describe("RV1b late-output hint and the bench's origin", () => {
	it("leaves out the late-output inference for a bench the agent wrote in this session", async () => {
		const ctx = session();
		expect(await call(ctx, writeFile, { path: "tb_shifter.v", content: BENCH })).toMatch(/^Created tb_shifter\.v/);
		const text = await call(ctx, runSim, { files: "shifter.v tb_shifter.v" });
		expect(text).toContain("First mismatch: tb_shifter.v:7");
		expect(text).not.toContain("output is late");
	});
	it("keeps it for a bench the user supplied, even when the agent edited the design", async () => {
		const ctx = session();
		await fs.writeFile(path.join(ws, "tb_shifter.v"), BENCH);
		expect(await call(ctx, writeFile, { path: "shifter.v", content: DUT.replace("q <= d;", "q <= d; // registered") })).toMatch(/^Wrote shifter\.v/);
		const text = await call(ctx, runSim, { files: "shifter.v tb_shifter.v" });
		expect(text).toContain("First mismatch: tb_shifter.v:7");
		expect(text).toContain("output is late");
	});
	it("does not carry the record to another session", async () => {
		const first = session();
		await call(first, writeFile, { path: "tb_shifter.v", content: BENCH });
		expect(await call(session(), runSim, { files: "shifter.v tb_shifter.v" })).toContain("output is late");
	});
});
