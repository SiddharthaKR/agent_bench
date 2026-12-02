import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseRtlDrivers, traceRtlDrivers } from "../src/rtl/trace-drivers.ts";
import { traceDrivers } from "../src/tools/trace_drivers.ts";

const dirs: string[] = [];
async function workspace(): Promise<string> {
	const dir = await mkdtemp(path.join(tmpdir(), "trace-drivers-"));
	dirs.push(dir);
	return dir;
}
afterEach(async () => { while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true }); });

describe("trace drivers", () => {
	it("finds continuous, blocking and nonblocking drivers with stable locations", () => {
		const parsed = parseRtlDrivers([
			"module top(input logic clk, input logic a, b, output logic y);",
			"  logic mid;",
			"  assign mid = a & b;",
			"  always_comb begin",
			"    y = mid;",
			"  end",
			"  always_ff @(posedge clk) y <= a;",
			"endmodule",
		].join("\n"), "rtl/top.sv");
		expect(parsed.map((d) => [d.signal, d.line, d.kind])).toEqual([
			["mid", 3, "continuous"],
			["y", 5, "blocking"],
			["y", 7, "nonblocking"],
		]);
		expect(parsed[0]!.references).toEqual(["a", "b"]);
	});

	it("recurses through dependencies and reports multiple drivers and cycles", async () => {
		const dir = await workspace();
		await mkdir(path.join(dir, "rtl"));
		await writeFile(path.join(dir, "rtl/top.sv"), [
			"module top(input logic a, b, output logic y);",
			"  logic mid;",
			"  assign mid = a & y;",
			"  assign y = mid;",
			"  always_comb y = b;",
			"endmodule",
		].join("\n"));
		const trace = await traceRtlDrivers(dir, "top.y", 3);
		expect(trace.drivers.map((d) => d.signal)).toEqual(expect.arrayContaining(["y", "mid"]));
		expect(trace.warnings.join(" ")).toContain("y has 2 recognized drivers");
		expect(trace.warnings.join(" ")).toContain("Dependency cycle");
	});

	it("distinguishes unknown signals from unsupported assignments", async () => {
		const dir = await workspace();
		await writeFile(path.join(dir, "top.sv"), "module top(output logic y); generate if (1) begin assign {y} = 1'b1; end endgenerate endmodule\n");
		expect((await traceRtlDrivers(dir, "missing", 1)).warnings.join(" ")).toContain("Unknown signal missing");
		expect((await traceRtlDrivers(dir, "y", 1)).warnings.join(" ")).toContain("no supported assignment was recognized");
	});

	it("exposes a bounded read-only tool", async () => {
		const dir = await workspace();
		await writeFile(path.join(dir, "top.v"), "module top(input a, output y); assign y = a; endmodule\n");
		const ctx = { workspace: dir, commands: { compile: [], simulate: [] }, exec: async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false }) };
		expect((await traceDrivers.run({ signal: "y", depth: 6 }, ctx)).ok).toBe(false);
		const result = await traceDrivers.run({ signal: "y", depth: 1 }, ctx);
		expect(result.ok).toBe(true);
		expect(result.text).toContain("top.v:1 (top) [continuous]");
		expect(result.text).toContain("Best-effort RTL parse");
	});
});
