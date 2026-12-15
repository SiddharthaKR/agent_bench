import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { changedSince, planFileChanges, snapshotFiles } from "../src/tools/file_changes.ts";
import { tbSkeleton } from "../src/tools/tb_skeleton.ts";

let ws: string;
const ctx = () => ({ workspace: ws, exec: async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false }), commands: { compile: ["iverilog"], simulate: ["vvp"] } });
beforeEach(async () => {
	ws = await fs.mkdtemp(path.join(os.tmpdir(), "file-changes-"));
	await fs.writeFile(path.join(ws, "dut.sv"), "module dut(input clk, output y); endmodule\n");
});
afterEach(() => fs.rm(ws, { recursive: true, force: true }));

describe("planned and actual file changes", () => {
	it("tb_skeleton plans the bench and its helper, never the design input", async () => {
		const plan = await planFileChanges("tb_skeleton", { design: "dut.sv", path: "tb.sv" }, ctx());
		expect(plan?.map((f) => f.path)).toEqual(["tb.sv", "dump_vcd.tcl"]);
		expect(await fs.readdir(ws)).toEqual(["dut.sv"]);
	});

	it("a plan that would fail is null and writes nothing", async () => {
		expect(await planFileChanges("tb_skeleton", { design: "dut.sv", path: "dut.sv" }, ctx())).toBeNull();
		expect(await planFileChanges("tb_checks", { path: "missing.sv", content: "check(1,1,\"x\");" }, ctx())).toBeNull();
	});

	it("changedSince reports only the files the tool really wrote", async () => {
		const before = await snapshotFiles(ctx(), ["tb.sv", "dump_vcd.tcl", "dut.sv"]);
		const out = await tbSkeleton.run({ design: "dut.sv", path: "tb.sv" }, ctx());
		expect(out.ok).toBe(true);
		expect((await changedSince(ctx(), before)).sort()).toEqual(["dump_vcd.tcl", "tb.sv"]);
		const again = await snapshotFiles(ctx(), ["tb.sv"]);
		expect(await changedSince(ctx(), again)).toEqual([]);
	});
});
