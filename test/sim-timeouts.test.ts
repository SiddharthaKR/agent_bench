import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Exec, ExecResult, ToolContext } from "../src/types.ts";
import { runSim } from "../src/tools/run_sim.ts";

// Codex review 9-10 (CR-15): every file run_sim reads or stats, to prove the dependency scan stays in the workspace.
const touched = vi.hoisted(() => [] as string[]);
vi.mock("node:fs/promises", async (original) => {
	const real = await original<typeof import("node:fs/promises")>();
	const record = <T extends (...args: never[]) => unknown>(name: string, fn: T) => ((...args: Parameters<T>) => { touched.push(`${name} ${String(args[0])}`); return fn(...args); }) as T;
	const wrapped = { ...real, readFile: record("read", real.readFile), stat: record("stat", real.stat) };
	return { ...wrapped, default: wrapped };
});

// Codex CR-12 (c6d8-s2 t05): a bench with a forever clock and no $finish ran twice, unchanged, to the 120 s limit (240 s).
// A timeout names what can keep it running, and the same unchanged files (with every file they read) are not run again
// after a timeout. Each changed input runs normally.
let ws: string;
beforeEach(async () => { ws = await fs.mkdtemp(path.join(os.tmpdir(), "sim-timeouts-")); });
afterEach(() => fs.rm(ws, { recursive: true, force: true }));

const res = (p: Partial<ExecResult> = {}): ExecResult => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false, ...p });
function ctxWith(results: ExecResult[]): ToolContext & { calls: string[] } {
	const calls: string[] = [];
	const exec: Exec = async (program) => { calls.push(program); return results.shift() ?? res(); };
	return { workspace: ws, exec, calls, commands: { compile: ["iverilog", "-o", "{out}", "{files}"], simulate: ["vvp", "{out}"] } };
}
const write = (name: string, text: string) => fs.writeFile(path.join(ws, name), text);
const design = "module d(input clk, output reg q); always @(posedge clk) q <= 1; endmodule\n";
const waiting = "module tb; reg clk; wire q; d u(.clk(clk), .q(q));\ninitial begin clk = 0; forever #5 clk = ~clk; end\ninitial begin\n  wait (q === 1'b0);\n  $display(\"PASS\");\n  $finish;\nend\nendmodule\n";
const endless = "module tb; reg clk; wire q; d u(.clk(clk), .q(q));\ninitial begin clk = 0; forever #5 clk = ~clk; end\ninitial begin\n  #20 $display(\"PASS q=%b\", q); // $finish is missing\nend\nendmodule\n";

describe("run_sim timeouts (CR-12)", () => {
	// Codex review 8 (CR-14): a forever clock without $finish can still end (a finite fork with join_any and disable fork,
	// or a $fatal watchdog), so the sources never stop a run; they only explain a timeout.
	it("runs a bench with a forever clock and no $finish, and names the clock if it times out", async () => {
		await write("d.v", design); await write("tb.v", endless);
		const ctx = ctxWith([res(), res({ timedOut: true })]);
		const out = await runSim.run({ files: "d.v tb.v" }, ctx);
		expect(ctx.calls).toEqual(["iverilog", "vvp"]);
		expect(out.text.split("\n").slice(0, 2)).toEqual([
			"Simulation timed out after 120 s.",
			"No file calls $finish or $stop, and tb.v:2 runs a clock forever, so nothing ends the simulation before the limit.",
		]);
	});

	it("runs benches that end without $finish: disable fork after join_any, or a $fatal watchdog", async () => {
		const forked = "module tb; reg clk; wire q; d u(.clk(clk), .q(q));\ninitial begin\n  fork\n    begin clk = 0; forever #5 clk = ~clk; end\n    begin #50 $display(\"PASS q=%b\", q); end\n  join_any\n  disable fork;\nend\nendmodule\n";
		const fatal = "module tb; reg clk; wire q; d u(.clk(clk), .q(q));\ninitial begin clk = 0; forever #5 clk = ~clk; end\ninitial begin #50 $display(\"PASS\"); $fatal(0, \"done\"); end\nendmodule\n";
		for (const tb of [forked, fatal]) {
			await write("d.v", design); await write("tb.v", tb);
			const ctx = ctxWith([res(), res({ stdout: "PASS\n" })]);
			expect((await runSim.run({ files: "d.v tb.v" }, ctx)).ok).toBe(true);
			expect(ctx.calls).toEqual(["iverilog", "vvp"]);
		}
	});

	it("runs again after a timeout when only an included file or a memory file changed, or a dependency cannot be found", async () => {
		const including = "`include \"limits.vh\"\nmodule tb; reg clk; wire q; d u(.clk(clk), .q(q));\nreg [7:0] mem [0:3];\ninitial $readmemh(\"data/init.hex\", mem);\ninitial begin wait (q === 1'b0); $display(\"PASS\"); $finish; end\nendmodule\n";
		await write("d.v", design); await write("tb.v", including); await write("limits.vh", "`define LIMIT 10\n");
		await fs.mkdir(path.join(ws, "data")); await write("data/init.hex", "00\n");
		// Every simulation times out; the compiler always succeeds.
		const ctx = ctxWith([]);
		ctx.exec = (async (program: string) => { ctx.calls.push(program); return program === "vvp" ? res({ timedOut: true }) : res(); }) as Exec;
		await runSim.run({ files: "d.v tb.v" }, ctx);
		// Unchanged sources and dependencies: not run again.
		expect((await runSim.run({ files: "d.v tb.v" }, ctx)).text).toMatch(/^Not run: d\.v and tb\.v have not changed/);
		// The include alone changed: it runs.
		await write("limits.vh", "`define LIMIT 20\n");
		ctx.calls.length = 0;
		await runSim.run({ files: "d.v tb.v" }, ctx);
		expect(ctx.calls).toEqual(["iverilog", "vvp"]);
		// The memory file alone changed: it runs.
		await write("data/init.hex", "01\n");
		ctx.calls.length = 0;
		await runSim.run({ files: "d.v tb.v" }, ctx);
		expect(ctx.calls).toEqual(["iverilog", "vvp"]);
		// An include it cannot find: the inputs are unknown, so a repeat is not refused.
		await write("tb.v", including.replace("limits.vh", "missing.vh"));
		const unknown = ctxWith([]);
		unknown.exec = (async (program: string) => { unknown.calls.push(program); return program === "vvp" ? res({ timedOut: true }) : res(); }) as Exec;
		await runSim.run({ files: "d.v tb.v" }, unknown);
		await runSim.run({ files: "d.v tb.v" }, unknown);
		expect(unknown.calls).toEqual(["iverilog", "vvp", "iverilog", "vvp"]);
	});

	it("names the waits that can hold a timed-out simulation, and the design when the bench is the judge", async () => {
		await write("d.v", design); await write("tb.v", waiting);
		const out = await runSim.run({ files: "d.v tb.v" }, ctxWith([res(), res({ timedOut: true })]));
		expect(out.text.split("\n").slice(0, 3)).toEqual([
			"Simulation timed out after 120 s.",
			"It may be waiting forever at tb.v:4: wait (q === 1'b0);",
			"A given testbench waits for what the design should produce: find why the design never does. In a testbench of your own, add a time limit such as `initial #1000000 $finish;`.",
		]);
	});

	it("runs the same unchanged files once after a timeout; a changed design or bench runs again", async () => {
		await write("d.v", design); await write("tb.v", waiting);
		const ctx = ctxWith([res(), res({ timedOut: true })]);
		expect((await runSim.run({ files: "d.v tb.v" }, ctx)).text).toMatch(/^Simulation timed out after 120 s\./);
		const again = await runSim.run({ files: "tb.v d.v" }, ctx);
		expect(again.ok).toBe(false);
		expect(again.text).toMatch(/^Not run: d\.v and tb\.v have not changed since their last simulation, which timed out after 120 s/);
		expect(ctx.calls).toEqual(["iverilog", "vvp", "iverilog"]);
		// A change to either file is new input: it runs.
		await write("d.v", design.replace("q <= 1", "q <= 0"));
		ctx.calls.length = 0;
		const changed = await runSim.run({ files: "d.v tb.v" }, Object.assign(ctx, { exec: (async (program: string) => { ctx.calls.push(program); return program === "vvp" ? res({ stdout: "PASS\n" }) : res(); }) as Exec }));
		expect(ctx.calls).toEqual(["iverilog", "vvp"]);
		expect(changed.ok).toBe(true);
	});

	it("never reads an include or memory file outside the workspace, and then refuses no repeat", async () => {
		const outside = await fs.mkdtemp(path.join(os.tmpdir(), "sim-outside-"));
		try {
			await fs.writeFile(path.join(outside, "secret.vh"), "`define SECRET 1\n");
			await fs.symlink(outside, path.join(ws, "linked"), "junction");
			for (const reference of [`\`include "../${path.basename(outside)}/secret.vh"`, "`include \"linked/secret.vh\"", "initial $readmemh(\"linked/secret.vh\", mem);"]) {
				const tb = reference.startsWith("`") ? `${reference}\n${waiting}` : waiting.replace("module tb;", `module tb; reg [7:0] mem [0:3]; ${reference}`);
				await write("d.v", design); await write("tb.v", tb);
				// Under the system temp folder the parent of the workspace holds the outside folder.
				const ctx = ctxWith([]);
				ctx.exec = (async (program: string) => { ctx.calls.push(program); return program === "vvp" ? res({ timedOut: true }) : res(); }) as Exec;
				touched.length = 0;
				await runSim.run({ files: "d.v tb.v" }, ctx);
				await runSim.run({ files: "d.v tb.v" }, ctx);
				expect(ctx.calls, reference).toEqual(["iverilog", "vvp", "iverilog", "vvp"]);
				expect(touched.filter((t) => t.includes("secret")), reference).toEqual([]);
			}
		} finally {
			await fs.rm(path.join(ws, "linked"), { recursive: true, force: true });
			await fs.rm(outside, { recursive: true, force: true });
		}
	});

	it("refuses no repeat when an include could be one of two files", async () => {
		await fs.mkdir(path.join(ws, "sim"));
		await write("d.v", design); await write("limits.vh", "`define LIMIT 1\n"); await write("sim/limits.vh", "`define LIMIT 2\n");
		await write("sim/tb.v", `\`include "limits.vh"\n${waiting}`);
		const ctx = ctxWith([]);
		ctx.exec = (async (program: string) => { ctx.calls.push(program); return program === "vvp" ? res({ timedOut: true }) : res(); }) as Exec;
		await runSim.run({ files: "d.v sim/tb.v" }, ctx);
		await runSim.run({ files: "d.v sim/tb.v" }, ctx);
		expect(ctx.calls).toEqual(["iverilog", "vvp", "iverilog", "vvp"]);
	});

	it("keeps the record per session: another session runs the same files", async () => {
		await write("d.v", design); await write("tb.v", waiting);
		await runSim.run({ files: "d.v tb.v" }, ctxWith([res(), res({ timedOut: true })]));
		const other = ctxWith([res(), res({ stdout: "PASS\n" })]);
		await runSim.run({ files: "d.v tb.v" }, other);
		expect(other.calls).toEqual(["iverilog", "vvp"]);
	});
});
