import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadAgent } from "../src/agent.ts";
import { factoryToolSelection } from "../src/factory/candidate.ts";
import { parseRtlDrivers, traceRtlDrivers } from "../src/rtl/trace-drivers.ts";
import type { Workflow } from "../src/shared/api.ts";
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

	it("lets the KCU116 core repair worker trace an output back through an extra register", async () => {
		const dir = await workspace();
		const workflow: Workflow = JSON.parse(await readFile("examples/factory/kcu116-press-counter-dev/workflow.json", "utf8"));
		const develop = workflow.steps.find(step => step.id === "develop");
		if (develop?.type !== "agent" || !develop.tools) throw new Error("KCU116 develop step must select its tools.");
		const agentDir = path.resolve("agents", develop.agent);
		const profile = await loadAgent(agentDir);
		const { specs } = await loadAgent(agentDir, { overrides: { tools: factoryToolSelection(profile.agentFile.tools, develop.tools) } });
		const tool = specs.find(tool => tool.name === "trace_drivers")!;
		await writeFile(path.join(dir, "press_counter.sv"), [
			"module press_counter(input logic clk, input logic [3:0] count_next, output logic [3:0] count);",
			"  logic [3:0] count_reg;",
			"  always_ff @(posedge clk) begin",
			"    count_reg <= count_next;",
			"    count <= count_reg;",
			"  end",
			"endmodule",
		].join("\n"));
		const result = await tool.run({ signal: "count", depth: 1 }, {
			workspace: dir,
			commands: { compile: [], simulate: [] },
			exec: async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false }),
		});
		expect(result.ok).toBe(true);
		expect(result.text).toContain("press_counter.sv:5 (press_counter) [nonblocking] count <= count_reg;");
		expect(result.text).toContain("press_counter.sv:4 (press_counter) [nonblocking] count_reg <= count_next;");
	});
});
