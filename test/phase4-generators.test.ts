import { beforeEach, afterEach, it, expect } from "vitest";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { spawnSync, execFileSync } from "node:child_process";
import path from "node:path";
import { tmpdir } from "node:os";
import { pickTools, realExec } from "../src/tools/index.ts";
import { projectTemplateJson } from "../src/project.ts";
import { createAppServer } from "../src/server/http.ts";
import type { Engine } from "../src/shared/engine.ts";

let dir: string;
beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), "gen-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });
const read = (file: string) => readFile(path.join(dir, file), "utf8");
const write = (file: string, data: string) => writeFile(path.join(dir, file), data);
function run(name: string, args: Record<string, string>) {
	return pickTools([name])[0]!.run(args, { workspace: dir, exec: realExec, commands: { compile: [], simulate: [] } });
}
const yaml = [
	"name: conv_ctrl", "data_width: 32", "base: 0x80000000", "registers:", "  - name: ctrl", "    offset: 0", "    access: rw", "    fields:",
	'      - { name: start, bits: "0", reset: 0, doc: "Start one frame" }', '      - { name: mode, bits: "3:1", reset: 0 }',
	"  - name: status", "    offset: 4", "    access: ro", "    fields:", '      - { name: busy, bits: "0" }',
].join("\n");
async function generate(spec = yaml) { await write("regs.yaml", spec); return run("regmap_generate", { spec: "regs.yaml" }); }
it.each([["offset: 4", "offset: 1", "status"], ["offset: 4", "offset: 0", "status"], ['"3:1"', '"3:0"', "ctrl.mode"], ['"3:1"', '"32:1"', "ctrl.mode"], ["name: mode", "name: 4mode", "ctrl.4mode"], ["access: ro", "access: bad", "status"], ['"3:1", reset: 0', '"3:1", reset: 8', "ctrl.mode"]])("rejects %s replaced by %s", async (old, next, where) => {
	const out = await generate(yaml.replace(old, next)); expect(out.ok).toBe(false); expect(out.text).toContain(where);
});
it("generates all four example register map snapshots", async () => {
	expect((await generate()).ok).toBe(true);
	for (const ext of ["sv", "h", "py", "md"]) expect(await read("regmap_out/conv_ctrl_regs." + ext)).toMatchSnapshot(ext);
});
it("shares port parsing with the repository map for non-ANSI module headers", async () => {
	await write("top.v", "module top(clk,data,result); input clk; input [7:0] data; output [7:0] result; assign result=data; endmodule");
	const out = await run("tb_skeleton", { file: "top.v", module: "top" });
	expect(out.ok).toBe(true);
	expect(await read("tb_top.sv")).toContain("wire [7:0] result");
});
const missing = !!spawnSync("iverilog", ["-V"]).error;
if (missing) console.info("Skipping HDL compilation and simulation: iverilog is missing.");
it.skipIf(missing)("simulates independent AXI write channels and reads ctrl and status", async () => {
	expect((await generate()).ok).toBe(true);
	await write("check.sv", [
		"module check; reg aclk=0, aresetn=0; always #5 aclk=!aclk;",
		"reg [31:0] s_axi_awaddr=32'h80000000,s_axi_wdata=11,s_axi_araddr=32'h80000000; reg [3:0] s_axi_wstrb=15;",
		"reg s_axi_awvalid=0,s_axi_wvalid=0,s_axi_bready=0,s_axi_arvalid=0,s_axi_rready=0;",
		"wire s_axi_awready,s_axi_wready,s_axi_bvalid,s_axi_arready,s_axi_rvalid; wire [1:0] s_axi_bresp,s_axi_rresp; wire [31:0] s_axi_rdata;",
		"reg status_busy=1; wire ctrl_start; wire [2:0] ctrl_mode; conv_ctrl_regs dut(.*);",
		"task tick; @(negedge aclk); endtask",
		"task rd(input [31:0] addr,expected); begin s_axi_araddr=addr; s_axi_arvalid=1; tick; s_axi_arvalid=0; wait(s_axi_rvalid); tick; if(s_axi_rdata!==expected || s_axi_rresp!==0) $fatal; s_axi_rready=1; tick; s_axi_rready=0; end endtask",
		"initial begin tick; aresetn=1; s_axi_wvalid=1; tick; s_axi_wvalid=0; tick; s_axi_awvalid=1; tick; s_axi_awvalid=0; wait(s_axi_bvalid); tick; if(s_axi_bresp!==0) $fatal; s_axi_bready=1; tick; rd('h80000000,11); rd('h80000004,1); $display(\"DONE\"); $finish; end",
		"initial #500 $fatal; endmodule",
	].join("\n"));
	execFileSync("iverilog", ["-g2012", "-o", "sim", "regmap_out/conv_ctrl_regs.sv", "check.sv"], { cwd: dir });
	expect(execFileSync("vvp", ["sim"], { cwd: dir, encoding: "utf8" })).toContain("DONE");
});
it.each([["clock", "rst", "1", "0"], ["aclk", "aresetn", "0", "1"], ["clk", "rst_n", "0", "1"]])("generates a named bench for %s and %s", async (clk, rst, on, off) => {
	await write("top.sv", "module top(input " + clk + ", " + rst + ", input [3:0] data, output [3:0] result); assign result=data; endmodule");
	const out = await run("tb_skeleton", { file: "top.sv", module: "top" });
	expect(out.ok).toBe(true); const tb = await read("tb_top.sv");
	for (const part of ["module tb_top", "always #5 " + clk, rst + " = " + on, rst + " = " + off, "reg [3:0] data", "wire [3:0] result", '$dumpfile("dump.vcd")', "$dumpvars(0, tb_top)"]) expect(tb).toContain(part);
	expect(await read("dump_vcd.tcl")).toContain("log_vcd [get_objects -r /*]");
	if (!missing) execFileSync("iverilog", ["-g2012", "-o", "sim", "top.sv", "tb_top.sv"], { cwd: dir });
});
async function serverTest(fn: (base: string) => Promise<void>) {
	const server = createAppServer({} as Engine);
	await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
	try { const address = server.address(); if (!address || typeof address === "string") throw Error("No address"); await fn("http://127.0.0.1:" + address.port); }
	finally { await new Promise<void>(resolve => server.close(() => resolve())); }
}
it("lists the optional templates and installs each script only once", async () => serverTest(async base => {
	const presets = JSON.parse(projectTemplateJson()).templates;
	for (const name of ["bd_image", "bd_tcl", "bd_info", "bd_apply", "validate_bd", "report_util", "report_timing", "xsa", "hls_csim", "hls_csynth"]) {
		const preset = presets.find((p: { name: string }) => p.name === name);
		expect(preset.run).toContain("scripts/agentbench/" + name + ".tcl");
		const add = () => fetch(base + "/api/project-commands", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ folder: dir, action: "add", name, run: preset.run, preset: name }) });
		expect((await add()).ok).toBe(true);
		const file = "scripts/agentbench/" + name + ".tcl";
		expect(await read(file)).toMatch(/^#.+\n[\s\S]*\n[^#\s]/);
		await write(file, "custom"); expect((await add()).ok).toBe(true); expect(await read(file)).toBe("custom");
	}
}));
it("generates into the output folder selected from the tree", async () => serverTest(async base => {
	await write("regs.yaml", yaml);
	const res = await fetch(base + "/api/regmap", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ folder: dir, path: "regs.yaml", out_dir: "rtl/generated" }) });
	expect(res.ok).toBe(true); expect(await read("rtl/generated/conv_ctrl_regs.sv")).toContain("module conv_ctrl_regs");
}));
it("caps wave responses and rejects outside paths", async () => serverTest(async base => {
	await write("big.vcd", "$var wire 1 ! clk $end\n$enddefinitions $end\n" + Array.from({ length: 20002 }, (_, i) => "#" + i + "\n" + i % 2 + "!").join("\n"));
	const get = (file: string) => fetch(base + "/api/wave?" + new URLSearchParams({ folder: dir, path: file, signals: "clk" }));
	const response = await get("big.vcd"); expect(response.status).toBe(200);
	const body = await response.json() as { changes: unknown[]; truncated: boolean }; expect(body.changes).toHaveLength(20000); expect(body.truncated).toBe(true);
	expect((await get("../big.vcd")).status).toBe(400);
}));

