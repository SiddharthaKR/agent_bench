import { afterEach, beforeEach, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile as put } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { writeFile } from "../src/tools/write_file.ts";
import { replaceLines } from "../src/tools/replace_lines.ts";
import { editText } from "../src/tools/edit_text.ts";
import { tbChecks } from "../src/tools/tb_checks.ts";
import { updateNotes, NOTES_PATH } from "../src/tools/update_notes.ts";
import { planFileChanges } from "../src/tools/file_changes.ts";
import { trimContext } from "../src/context.ts";
import { spawnSync } from "node:child_process";
import { runSim } from "../src/tools/run_sim.ts";
import { realExec } from "../src/tools/index.ts";
import type { ToolContext } from "../src/types.ts";

const marker = "(file text omitted; the current file is on disk)";
const bench = 'module tb;\ninitial begin\n// CHECKS BEGIN\ncheck("original", led, 1);\n// CHECKS END\nend\nendmodule\n';
const tools = [writeFile, replaceLines, tbChecks, updateNotes];
const cases = tools.flatMap(tool => [marker, ` \r\n\t${marker}\r\n `, `check("valid", led, 1);\n${marker}\n`].map(content => ({tool,content,name:tool.name})));
let root: string;
let ctx: ToolContext;
beforeEach(async () => {
 root = await mkdtemp(path.join(os.tmpdir(), "omitted-content-"));
 ctx = {workspace:root,commands:{compile:[],simulate:[]},exec:async()=>({code:0,stdout:"",stderr:"",timedOut:false,notFound:false})};
 await put(path.join(root,"tb.sv"),bench);
 await mkdir(path.join(root,".agentbench"));
 await put(path.join(root,NOTES_PATH),"Original project decisions.\n");
});
afterEach(async () => { await rm(root,{recursive:true,force:true}); });
const args = (content: string) => ({path:"tb.sv",from:4,to:4,content});

it.each(cases)("$name rejects omitted content without changing existing bytes ($content)", async ({tool,content}) => {
 const target=tool.name === "update_notes" ? NOTES_PATH : "tb.sv";
 const original=await readFile(path.join(root,target));
 const result=await tool.run(args(content),ctx);
 expect(result.ok).toBe(false);
 expect(result.text).toMatch(/placeholder/i);
 expect(result.text).toContain(target);
 expect(await readFile(path.join(root,target))).toEqual(original);
});
it.each(cases)("$name never offers an approval preview for omitted content ($content)", async ({tool,content}) => {
 expect(await planFileChanges(tool.name,args(content),ctx)).toBeNull();
 expect(await readFile(path.join(root,"tb.sv"),"utf8")).toBe(bench);
 expect(await readFile(path.join(root,NOTES_PATH),"utf8")).toBe("Original project decisions.\n");
});
it.each(tools)("$name recovers immediately with real replacement content", async tool => {
 await tool.run(args(marker),ctx);
 const replacement=tool.name === "write_file" ? 'module tb; endmodule\n' : tool.name === "update_notes" ? 'Keep the supplied bench unchanged.\n' : 'check("recovered", led, 0);';
 const result=await tool.run(args(replacement),ctx);
 expect(result.ok).toBe(true);
 const target=tool.name === "update_notes" ? NOTES_PATH : "tb.sv";
 expect(await readFile(path.join(root,target),"utf8")).toContain(replacement.trim());
});
it("still permits an empty replacement for intentional line deletion", async () => {
 expect((await replaceLines.run(args(""),ctx)).ok).toBe(true);
 expect(await readFile(path.join(root,"tb.sv"),"utf8")).not.toContain('check("original"');
});
it("permits quoted marker examples and normal stimulus-only bench updates", async () => {
 expect((await tbChecks.run(args(`$display("${marker}");`),ctx)).ok).toBe(true);
 expect((await tbChecks.run(args("rst = 0; tick;"),ctx)).ok).toBe(true);
 expect(await readFile(path.join(root,"tb.sv"),"utf8")).toContain("rst = 0; tick;");
});
it("rejects the actual marker produced by history trimming, not the original history", async () => {
 const original = {role:"assistant",content:[{type:"toolCall",id:"old",name:"tb_checks",arguments:args('check("original", led, 1);\n'.repeat(30))}],usage:{input:0,output:0,totalTokens:0,cost:{input:0,output:0,total:0,cacheRead:0,cacheWrite:0},cacheRead:0,cacheWrite:0},api:"openai-completions",provider:"openai",model:"fixture",stopReason:"toolUse",timestamp:0} as any;
 const trimmed=trimContext([original],{keepRecent:0});
 const content=(trimmed[0] as any).content[0].arguments.content;
 expect(content).toBe(marker);
 expect(original.content[0].arguments.content).toContain('check("original"');
 expect((await tbChecks.run(args(content),ctx)).ok).toBe(false);
 expect(await readFile(path.join(root,"tb.sv"),"utf8")).toBe(bench);
});

const hasIcarus = spawnSync("iverilog",["-V"],{windowsHide:true}).status === 0;
it.skipIf(!hasIcarus)("keeps real LED simulation checks executable after rejecting a copied placeholder", async () => {
 await put(path.join(root,"led.sv"), `module led_blinker #(parameter CLK_FREQ=10)(input logic clk,rst,output logic led);
 localparam N=CLK_FREQ/2;
 logic [$clog2(N)-1:0] count;
 always_ff @(posedge clk) if(rst) begin count<='0;led<=0;end
 else if(count==N-1) begin count<='0;led<=~led;end else count<=count+1'b1;
endmodule\n`);
 const original=`module tb;
 reg clk=0,rst=1; wire led;
 always #5 clk=~clk;
 led_blinker #(.CLK_FREQ(10)) dut(clk,rst,led);
 initial begin
 repeat(3) @(negedge clk); rst=0;
 // CHECKS BEGIN
 repeat(5) @(negedge clk); if(led!==1) $fatal(1,"FAIL first"); else $display("PASS first");
 repeat(5) @(negedge clk); if(led!==0) $fatal(1,"FAIL second"); else $display("PASS second");
 repeat(5) @(negedge clk); if(led!==1) $fatal(1,"FAIL third"); else $display("PASS third");
 // CHECKS END
 $finish;
 end
endmodule\n`;
 await put(path.join(root,"tb.sv"),original);
 const actual={...ctx,exec:realExec,commands:{compile:["iverilog","-g2012","-o","{out}","{files}"],simulate:["vvp","{out}"]}};
 const check = () => runSim.run({files:"led.sv tb.sv"},actual);
 expect((await check()).simOutcome).toMatchObject({status:"passed",checks:3});
 expect((await tbChecks.run(args(marker),actual)).ok).toBe(false);
 expect(await readFile(path.join(root,"tb.sv"),"utf8")).toBe(original);
 expect((await check()).simOutcome).toMatchObject({status:"passed",checks:3});
},10000);

// RFSoC board t05: a write_file whose lines kept read_file's " 50| " numbers replaced a 66-line module with a 17-line fragment.
// RV4a: a strict copy (every non-blank line numbered, at least two, numbers rising by one) is written without the
// numbers, and the preview shows exactly that; anything less strict is refused as before.
const gutter = " 50| always @(posedge clk)\n 51| begin\n 52|     if (!resetn) q <= 0;\n 53| end\n 54| endmodule\n";
const strict = (tool: string) => tool === "write_file" ? { path: "m.sv", content: " 1| module m(input a, output y);\n 2|   assign y = a;\n 3| endmodule\n" } : args(tool === "tb_checks" ? ' 4| check("x", led, 1);\n 5| tick;\n' : '  9| check("x", led, 1);\n 10|   tick;\n');
it.each(tools.filter(tool => tool.name !== "update_notes"))("$name writes a strict read_file copy without its line numbers, as previewed (RV4a)", async tool => {
 for (const ja of [false, true]) {
  await put(path.join(root,"tb.sv"),bench);
  await rm(path.join(root,"m.sv"),{force:true});
  const call=strict(tool.name);
  const preview=await planFileChanges(tool.name,call,{...ctx,ja});
  expect(preview).not.toBeNull();
  const result=await tool.run(call,{...ctx,ja});
  expect(result.ok).toBe(true);
  expect(result.text).toContain(ja ? "read_file の行番号" : "removed read_file's line numbers");
  const written=await readFile(path.join(root,String(call.path)),"utf8");
  expect(written).not.toMatch(/^\s*\d+\| /m);
  expect(written).toBe(preview![0]!.after);
  if (tool.name === "write_file") expect(written).toBe("module m(input a, output y);\n  assign y = a;\nendmodule\n");
  if (tool.name === "replace_lines") expect(written).toContain('check("x", led, 1);\n  tick;\n');
 }
});
it.each(tools.filter(tool => tool.name !== "update_notes"))("$name still refuses text whose line numbers are not a strict copy", async tool => {
 const loose = [" 50| always @(posedge clk)\n 52| begin\n 53| end\n", " 50| always @(posedge clk)\nbegin\n 52| end\n 53| endmodule\n"];
 for (const content of loose) {
  const before=await readFile(path.join(root,"tb.sv"),"utf8");
  const result=await tool.run(args(content),ctx);
  expect(result.ok).toBe(false);
  expect(result.text).toMatch(/line numbers/);
  expect(result.text).toContain("50| ");
  expect(await readFile(path.join(root,"tb.sv"),"utf8")).toBe(before);
  expect(await planFileChanges(tool.name,args(content),ctx)).toBeNull();
 }
});
it("never strips numbered lines in Markdown, text or data files (RV4a)", async () => {
 for (const file of ["notes.md","list.txt","table.csv"]) {
  const result=await writeFile.run({path:file,content:" 1| first\n 2| second\n"},ctx);
  expect(result.ok).toBe(false);
  expect(result.text).toMatch(/line numbers/);
 }
});
it("keeps text whose lines only contain a bar, such as tables and bit-or expressions", async () => {
 expect((await writeFile.run({path:"notes.md",content:"| reg | offset |\n| --- | --- |\n| 0 | 0x00 |\n"},ctx)).ok).toBe(true);
 expect((await writeFile.run({path:"or.sv",content:"module m(input a, b, output y);\nassign y = a | b;\nendmodule\n"},ctx)).ok).toBe(true);
});
it("edit_text refuses replacement text that still carries read_file line numbers", async () => {
 const result=await editText.run({path:"tb.sv",content:'check("original", led, 1);\n=======\n 4| check("original", led, 0);\n 5| tick;\n'},ctx);
 expect(result.ok).toBe(false);
 expect(result.text).toMatch(/line numbers/);
 expect(await readFile(path.join(root,"tb.sv"),"utf8")).toBe(bench);
});
