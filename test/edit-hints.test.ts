import { mkdtemp, readFile, rm, writeFile as put } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { editHints } from "../src/tools/edit_hints.ts";
import { writeFile } from "../src/tools/write_file.ts";
import { editText } from "../src/tools/edit_text.ts";
import { replaceLines } from "../src/tools/replace_lines.ts";
import type { ToolContext } from "../src/types.ts";

// Daily H3.2, b711-s2 t04: adding a clear input rewrote the module without its SIZE and DELAY parameters, and the
// answer then said the change met the requirements. The edit result now says what the interface lost; additions are fine.
const dff = "module dff #(parameter SIZE = 4, parameter DELAY = 1) (\n  input clk,\n  input reset,\n  input en,\n  input [SIZE-1:0] d,\n  output reg [SIZE-1:0] q\n);\nalways @(posedge clk) if (reset) q <= 0; else if (en) q <= d;\nendmodule\n";
const noParams = "module dff (\n  input clk,\n  input reset,\n  input en,\n  input clear,\n  input [3:0] d,\n  output reg [3:0] q\n);\nalways @(posedge clk) if (reset) q <= 0; else if (clear) q <= 0; else if (en) q <= d;\nendmodule\n";
const withClear = dff.replace("  input en,\n", "  input en,\n  input clear,\n").replace("else if (en)", "else if (clear) q <= 0; else if (en)");

it("names removed parameters and changed ports, not added ones", () => {
	expect(editHints("rtl/dff.v", dff, noParams)).toEqual(["Interface: this edit removed parameter SIZE, parameter DELAY and changed port d width [SIZE-1:0] -> [3:0], port q width [SIZE-1:0] -> [3:0] of module dff. Keep them unless the request asks to change them."]);
	expect(editHints("rtl/dff.v", dff, withClear)).toEqual([]);
	expect(editHints("rtl/dff.v", undefined, noParams)).toEqual([]);
	expect(editHints("notes.txt", dff, noParams)).toEqual([]);
});

let root: string;
let ctx: ToolContext;
beforeEach(async () => {
	root = await mkdtemp(path.join(os.tmpdir(), "edithints-"));
	ctx = { workspace: root, commands: { compile: [], simulate: [] }, exec: async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false }) };
	await put(path.join(root, "dff.v"), dff);
});
afterEach(() => rm(root, { recursive: true, force: true }));

it("adds the note to write_file, edit_text and replace_lines results and keeps the edit", async () => {
	const written = await writeFile.run({ path: "dff.v", content: noParams }, ctx);
	expect(written.ok).toBe(true);
	expect(written.text).toContain("removed parameter SIZE, parameter DELAY");
	expect(await readFile(path.join(root, "dff.v"), "utf8")).toBe(noParams);
	await put(path.join(root, "dff.v"), dff);
	const edited = await editText.run({ path: "dff.v", old_text: "module dff #(parameter SIZE = 4, parameter DELAY = 1) (", new_text: "module dff #(parameter SIZE = 4) (" }, ctx);
	expect(edited.text).toContain("removed parameter DELAY of module dff");
	await put(path.join(root, "dff.v"), dff);
	expect((await replaceLines.run({ path: "dff.v", from: 4, to: 4, content: "  input en,\n  input clear," }, ctx)).text).not.toContain("Interface:");
});

it("names a grouped port narrowed by a rewrite (Codex CR-11)", () => {
	const body = "\nalways @(posedge clk) q <= a ^ b;\nendmodule\n";
	expect(editHints("g.v", "module g(input clk, input [7:0] a, b, output reg [7:0] q);" + body, "module g(input clk, input [7:0] a, input b, output reg [7:0] q);" + body)).toEqual(["Interface: this edit changed port b width [7:0] -> 1 of module g. Keep them unless the request asks to change them."]);
});
