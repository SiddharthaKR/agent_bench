import { afterEach, beforeEach, expect, it } from "vitest";
import { mkdtemp, readFile, rm, writeFile as put } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { writeFile } from "../src/tools/write_file.ts";
import { planFileChanges } from "../src/tools/file_changes.ts";
import type { ToolContext } from "../src/types.ts";

// RFSoC board t08: a whole-file rewrite that added a method silently dropped the file's import (NameError on load);
// t05: a rewrite kept only the always block of a module.
const driver = "# Copyright\nfrom pynq import DefaultIP\n\n\nclass PacketGenerator(DefaultIP):\n    def __init__(self, description):\n        super().__init__(description=description)\n";
const rtl = "`timescale 1ns/1ps\nmodule counter(input clk, output reg [3:0] q);\nalways @(posedge clk) q <= q + 1;\nendmodule\n";
let root: string;
let ctx: ToolContext;
beforeEach(async () => {
	root = await mkdtemp(path.join(os.tmpdir(), "rewrite-"));
	ctx = { workspace: root, commands: { compile: [], simulate: [] }, exec: async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false }) };
	await put(path.join(root, "receiver.py"), driver);
	await put(path.join(root, "counter.v"), rtl);
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

it("refuses a rewrite that drops an import, naming it, and leaves the file alone", async () => {
	const content = "class PacketGenerator(DefaultIP):\n    def __init__(self, description):\n        super().__init__(description=description)\n\n    def send(self, n):\n        self.packetsize = n\n";
	const result = await writeFile.run({ path: "receiver.py", content }, ctx);
	expect(result.ok).toBe(false);
	expect(result.text).toContain("from pynq import DefaultIP");
	expect(result.text).toMatch(/edit_text/);
	expect(await readFile(path.join(root, "receiver.py"), "utf8")).toBe(driver);
	expect(await planFileChanges("write_file", { path: "receiver.py", content }, ctx)).toBeNull();
});

it("refuses a rewrite that drops a module or def declaration", async () => {
	expect((await writeFile.run({ path: "counter.v", content: "always @(posedge clk) q <= q + 1;\nendmodule\n" }, ctx)).text).toContain("module counter");
	expect((await writeFile.run({ path: "receiver.py", content: "from pynq import DefaultIP\nclass PacketGenerator(DefaultIP):\n    pass\n" }, ctx)).text).toContain("def __init__");
	expect(await readFile(path.join(root, "counter.v"), "utf8")).toBe(rtl);
});

it("writes a rewrite that keeps every import and declaration, even when their lines change", async () => {
	const next = "`timescale 1ns/1ps\nmodule counter(input clk, input clear, output reg [3:0] q);\nalways @(posedge clk) q <= clear ? 0 : q + 1;\nendmodule\n";
	expect((await writeFile.run({ path: "counter.v", content: next }, ctx)).ok).toBe(true);
	const py = driver + "\n    def send(self, n):\n        self.packetsize = n\n";
	expect((await writeFile.run({ path: "receiver.py", content: py }, ctx)).ok).toBe(true);
	expect((await writeFile.run({ path: "new.py", content: "print(1)\n" }, ctx)).ok).toBe(true);
	await put(path.join(root, "notes.md"), "from the bench, import nothing\n");
	expect((await writeFile.run({ path: "notes.md", content: "rewritten\n" }, ctx)).ok).toBe(true);
});

// RFSoC board t03: run_sim said dff_en_reset_vector.v was not at the root; the model wrote a simplified module of the same
// name there and tested the copy instead of the project's design.
it("refuses a new design file that redefines a module the project already has", async () => {
	const { mkdir } = await import("node:fs/promises");
	await mkdir(path.join(root, "ip", "dff"), { recursive: true });
	await put(path.join(root, "ip", "dff", "dff.v"), "// the real one\nmodule dff #(parameter SIZE = 4)(input clk, input [SIZE-1:0] d, output reg [SIZE-1:0] q);\nalways @(posedge clk) q <= d;\nendmodule\n");
	const copy = "module dff(input clk, input d, output reg q);\nalways @(posedge clk) q <= d;\nendmodule\n";
	const result = await writeFile.run({ path: "dff.v", content: copy }, ctx);
	expect(result.ok).toBe(false);
	expect(result.text).toContain("ip/dff/dff.v");
	expect(await planFileChanges("write_file", { path: "dff.v", content: copy }, ctx)).toBeNull();
	// A bench, a new module and the file that holds the module itself are all fine.
	expect((await writeFile.run({ path: "tb_dff.sv", content: "module tb;\ndff u(.clk(1'b0), .d(4'd0), .q());\nendmodule\n" }, ctx)).ok).toBe(true);
	expect((await writeFile.run({ path: "tb2.sv", content: "module tb;\nendmodule\n" }, ctx)).ok).toBe(true);
	expect((await writeFile.run({ path: "dff2.v", content: "module dff2(input clk);\nendmodule\n" }, ctx)).ok).toBe(true);
	expect((await writeFile.run({ path: "ip/dff/dff.v", content: copy.replace("module dff(", "module dff #(parameter SIZE = 4)(") }, ctx)).ok).toBe(true);
});

// A deliberate rewrite or a second copy is the model's call after one warning: the same write sent again in the same
// turn goes through (still shown for approval); a different write is checked afresh.
it.each([
	["drops a declaration", "counter.v", "always @(posedge clk) q <= q + 1;\nendmodule\n"],
	["redefines a module", "copy.v", "module counter(input clk, output reg [3:0] q);\nendmodule\n"],
])("refuses once, then writes the same text sent again when it %s", async (_what, file, content) => {
	ctx.warningScope = {};
	const first = await writeFile.run({ path: file, content }, ctx);
	expect(first.ok).toBe(false);
	expect(first.text).toMatch(/send the same write_file again unchanged/);
	expect(await planFileChanges("write_file", { path: file, content }, ctx)).not.toBeNull();
	expect((await writeFile.run({ path: file, content }, ctx)).ok).toBe(true);
	expect(await readFile(path.join(root, file), "utf8")).toBe(content);
	// Changed text is a new write; a new turn forgets the warning.
	ctx.warningScope = {};
	expect((await writeFile.run({ path: "receiver.py", content: "print(1)\n" }, ctx)).ok).toBe(false);
});

// Daily c6d8-s1 t08: the accepted rewrite kept the code but dropped the file's Copyright and SPDX header lines.
it("refuses a rewrite that drops a license header line, and writes one that keeps it", async () => {
	const licensed = "#   Copyright (c) 2021, Xilinx, Inc.\n#   SPDX-License-Identifier: BSD-3-Clause\n" + driver.replace("# Copyright\n", "");
	await put(path.join(root, "receiver.py"), licensed);
	const body = driver.replace("# Copyright\n", "") + "\n    def send(self, n):\n        self.packetsize = n\n";
	const refused = await writeFile.run({ path: "receiver.py", content: body }, ctx);
	expect(refused.ok).toBe(false);
	expect(refused.text).toContain('"# Copyright (c) 2021, Xilinx, Inc."');
	expect(refused.text).toContain('"# SPDX-License-Identifier: BSD-3-Clause"');
	expect(await readFile(path.join(root, "receiver.py"), "utf8")).toBe(licensed);
	expect((await writeFile.run({ path: "receiver.py", content: "# Copyright (c) 2021, Xilinx, Inc.\n# SPDX-License-Identifier: BSD-3-Clause\n" + body }, ctx)).ok).toBe(true);
});
