import { afterEach, beforeEach, expect, it } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { execFileSync, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { pickTools, realExec } from "../src/tools/index.ts";
import { waveformFailureContext } from "../src/wave/failure.ts";
import { factoryToolSelection } from "../src/factory/candidate.ts";

let dir: string;
beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), "wave-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });
const header = "$timescale\n10 ps\n$end\n$scope module top $end\n$var wire 1 ! clk $end\n$scope module sub $end\n$var wire 8 @ bus [7:0] $end\n$upscope $end\n$upscope $end\n$enddefinitions $end\n";
async function vcd(body: string, file = "sim.vcd") { await writeFile(path.join(dir, file), header + body); }
function run(name: string, args: Record<string, string> = {}) {
	return pickTools([name])[0]!.run({ file: "sim.vcd", ...args }, { workspace: dir, exec: realExec, commands: { compile: [], simulate: [] } });
}
it("indexes nested scopes and widths and filters names", async () => {
	await vcd(""); const out = await run("wave_signals", { match: "sub" });
	expect(out.text).toMatch(/top.sub.bus.*8/); expect(out.text).not.toContain("clk");
});
it("converts physical times and preserves unknown vector values", async () => {
	await vcd("#0\n0!\nbx @\n#100\n1!\nbz @\n#101\nb10101010 @");
	const out = await run("wave_window", { signals: "clk,bus", from: "1ns", to: "1010ps" });
	expect(out.text).toMatch(/100\s+1\s+z/i); expect(out.text).toMatch(/101\s+1\s+(?:0x)?aa/i);
});
it("limits windows to sixty rows with an omitted count", async () => {
	await vcd(Array.from({ length: 75 }, (_, i) => "#" + i + "\n" + i % 2 + "!").join("\n"));
	const out = await run("wave_window", { signals: "clk", from: "0", to: "74" });
	expect(out.text).toMatch(/15.*cut/i); expect(out.text).not.toMatch(/^60\s/m);
});
it.each([["clk && !isx(bus)", 2], ["rose(clk)", 2], ["fell(clk)", 4], ["(bus == 'hA || clk) && bus >= 0xa", 2], ["bus != 10 && bus < 'b1010 && bus <= 1", 4], ["bus > 1", 2], ["isx(bus)", 0]])("finds %s", async (expr, time) => {
	await vcd("#0\n0!\nbx @\n#2\n1!\nb1010 @\n#4\n0!\nb1 @");
	expect((await run("wave_find", { expr: String(expr) })).text).toContain("#t=" + time);
});
it("reports the expression error position", async () => {
	await vcd(""); expect((await run("wave_find", { expr: "clk && )" })).text).toMatch(/position 8/i);
});
it("locates first divergence with surrounding changes", async () => {
	await vcd("#0\n0!\n#2\n1!\n#3\n0!"); await vcd("#0\n0!\n#3\n1!", "bad.vcd");
	const out = await run("wave_diff", { bad: "bad.vcd" }); expect(out.text).toMatch(/time 2.*clk/i); expect(out.text).toMatch(/^3\s/m);
});
it("compares sampled golden CSV values between transitions", async () => {
	await vcd("#0\nb1010 @\n#8\nb0 @"); await writeFile(path.join(dir, "ref.csv"), "time,top.sub.bus\n4,0xa\n9,1\n");
	expect((await run("wave_diff", { golden: "ref.csv" })).text).toMatch(/time 9.*bus/i);
});
it("refuses a waveform outside the project", async () => {
	expect((await run("wave_signals", { file: "../sim.vcd" })).text).toMatch(/outside/i);
});
it("finds a level already true at the requested start without repeating an earlier edge", async () => {
	await vcd("#0\n0!\n#2\n1!\n#8\n0!");
	expect((await run("wave_find", { expr: "clk", after: "5" })).text).toContain("#t=5");
	expect((await run("wave_find", { expr: "rose(clk)", after: "5" })).text).toBe("No match.");
});
it("reads multiline enddefinitions and preserves real values", async () => {
	await writeFile(path.join(dir, "sim.vcd"), "$var real 64 ! volt $end\n$enddefinitions\n$end\n#3\nr1.25 !");
	expect((await run("wave_window", { signals: "volt", from: "0", to: "4" })).text).toMatch(/3\s+1\.25/);
});
it("shows common signals against a golden CSV with sample context", async () => {
	await vcd("#0\n0!\n#8\n1!");
	await writeFile(path.join(dir, "ref.csv"), "time,clk\n0,0\n4,1\n8,1");
	const text = (await run("wave_diff", { golden: "ref.csv" })).text;
	expect(text).toMatch(/^0\s+0\/0/m); expect(text).toMatch(/^8\s+1\/1/m);
});
const hasIcarus = !spawnSync("iverilog", ["-V"]).error;
if (!hasIcarus) console.info("Skipping Icarus waveform test: iverilog is missing.");
it.skipIf(!hasIcarus)("reads an Icarus dump", async () => {
	await writeFile(path.join(dir, "dut.v"), 'module dut; reg clk; initial begin $dumpfile("sim.vcd"); $dumpvars; clk=0; #1 clk=1; end endmodule');
	execFileSync("iverilog", ["-o", "sim", "dut.v"], { cwd: dir }); execFileSync("vvp", ["sim"], { cwd: dir });
	expect((await run("wave_find", { expr: "rose(clk)" })).text).toContain("#t=1");
});

it("says the file's time unit in window and find results, so ticks are not mistaken for ns", async () => {
	await vcd("#0\n0!\nb0 @\n#3\n1!");
	expect((await run("wave_window", { signals: "clk", from: "0", to: "5" })).text.split("\n")[0]).toContain("x 10 ps");
	expect((await run("wave_find", { expr: "rose(clk)" })).text).toMatch(/#t=3.*30 ps/);
});

it("keeps the failed edge and neighboring cycles even when initialization is noisy", async () => {
	const startup = Array.from({ length: 40 }, (_, i) => `$var reg 1 n${i} unused_${i} $end`).join("\n");
	const initial = Array.from({ length: 40 }, (_, i) => `0n${i}`).join("\n");
	await writeFile(path.join(dir, "sim.vcd"), header.replace("! clk", "! s_axi_aclk").replace("$enddefinitions", startup + "\n$enddefinitions")
		+ `#0\n0!\nb0 @\n${initial}\n#6500\n1!\n#7000\n0!\n#7500\n1!\nb1 @\n#8000\n0!\n#8500\n1!\nb10 @\n#8600\nb11 @\n`);
	const context = await waveformFailureContext(dir, "sim.vcd", "85 ns", "Expected bus to increment");
	expect(context).toContain("one tick = 10ps");
	expect(context).toContain("6500 | 1 | 0");
	expect(context).toContain("7500 | 1 | 1");
	expect(context).toContain("8000 | 0 | 1");
	expect(context).toContain("8500 (failure) | 1 | 0x2");
	expect(context).toContain("8600 | 1 | 0x3");
	expect(context).not.toMatch(/^0 \|/m);
	await expect(waveformFailureContext(dir, "sim.vcd", "100 ns", "Expected bus")).resolves.toBeUndefined();
});

it("allows read-only waveform tools in factory workers without expanding shell access", () => {
	expect(factoryToolSelection([], ["wave_signals", "wave_window", "wave_find", "wave_diff", "run_shell"]))
		.toEqual(["wave_signals", "wave_window", "wave_find", "wave_diff"]);
});
