// node --test test/   (needs Icarus Verilog on PATH, or IVERILOG and VVP set)
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { extractCode, refuse } from "../harness/guard.mjs";
import { hintsFor } from "../harness/hints.mjs";
import { runTrial } from "../harness/loop.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = t => { const d = mkdtempSync(path.join(os.tmpdir(), "harness-kit-")); t.after(() => rmSync(d, { recursive: true, force: true })); return d; };
const demo = id => ({ id, spec: path.join(root, "tasks", id, "spec.md"), publicTest: path.join(root, "tasks", id, "public.sv"), judge: [path.join(root, "tasks", id, "judge.sv")] });

test("extracts RTL from marked, fenced and plain replies", () => {
  const code = "module TopModule; endmodule";
  for (const reply of [code, `[BEGIN]\n${code}\n[DONE]`, "```verilog\n" + code + "\n```"]) assert.equal(extractCode(reply), code);
  assert.equal(extractCode(`[BEGIN]\n${code}`), "");
});

test("generated RTL cannot print its own verdict", () => {
  assert.match(refuse('module TopModule; initial $display("Mismatches: 0 in 9 samples"); endmodule'), /\$display/);
  assert.equal(refuse("module TopModule(input a, output b); assign b = $signed(a); endmodule"), "");
});

test("a compiler l-value error gets the library hint", () => {
  const log = "TopModule.sv:3: error: y is not a valid l-value in TopModule.\nTopModule.sv:1:      : y is declared here as wire.\n";
  assert.deepEqual(hintsFor(log, "module TopModule(output y);\nalways @*\n  y = 1;\nendmodule"), ["only a reg can be assigned in an always block; a wire needs assign."]);
});

test("the harness sends the public failure back and the revision passes the hidden judge", async t => {
  const seen = [];
  const drafts = [
    "module TopModule(input clk, input reset, input d, output reg q);\n  always @(posedge clk or posedge reset) q <= reset ? 1'b0 : d;\nendmodule",
    "module TopModule(input clk, input reset, input d, output reg q);\n  always @(posedge clk) q <= reset ? 1'b0 : d;\nendmodule",
  ];
  const request = async (messages, { draft }) => { seen.push(structuredClone(messages)); return drafts[draft - 1]; };
  const row = await runTrial({ task: demo("sync-reset"), mode: "harness", request, dir: tmp(t), seconds: 30 });
  assert.equal(row.verdict, "PASS");
  assert.equal(row.modelCalls, 2);
  assert.match(seen[1].at(-1).content, /q changed when reset rose between clock edges/);
  assert.match(seen[0][0].content, /Synchronous reset/);              // harness prompt carries the rules
  assert.doesNotMatch(JSON.stringify(seen), /63 samples|judge\.sv/);   // hidden judge never leaks
});

test("raw mode sends VerilogEval's prompt once and does not check", async t => {
  const seen = [];
  const request = async messages => { seen.push(messages); return "module TopModule(input clk, input sel, input [7:0] a, b, output [7:0] q);\n always @(posedge clk) q <= sel ? b : a;\nendmodule"; };
  const row = await runTrial({ task: demo("registered-mux"), mode: "raw", request, dir: tmp(t), seconds: 30 });
  assert.equal(row.verdict, "COMPILE_ERROR");
  assert.equal(seen.length, 1);
  assert.doesNotMatch(seen[0][0].content, /Rules/);
});

test("replay re-judges the recorded Gemma answers: raw 1/6, harness 5/6", t => {
  const out = tmp(t);
  const run = spawnSync(process.execPath, [path.join(root, "bench.mjs"), "replay", "--out", out], { encoding: "utf8", timeout: 60_000, windowsHide: true });
  assert.equal(run.status, 0, run.stderr || run.stdout);
  const summary = JSON.parse(readFileSync(path.join(out, readdirSync(out)[0], "summary.json"), "utf8"));
  const passed = mode => summary.rows.filter(r => r.mode === mode && r.verdict === "PASS").length;
  assert.equal(passed("raw"), 1);
  assert.equal(passed("harness"), 5);
  assert.match(run.stdout, /hint: only a reg can be assigned in an always block/);
});

test("--time sets the draft budget and --retries counts drafts after the first", t => {
  const out = tmp(t);
  const replay = ["replay", "--task", "Prob026_alwaysblock1", "--time", "30"];
  for (const [retries, expected] of [[0, "COMPILE_ERROR"], [1, "PASS"]]) {
    const runOut = path.join(out, String(retries));
    const run = spawnSync(process.execPath, [path.join(root, "bench.mjs"), ...replay, "--retries", String(retries), "--out", runOut], { encoding: "utf8", timeout: 30_000, windowsHide: true });
    assert.equal(run.status, 0, run.stderr || run.stdout);
    const summary = JSON.parse(readFileSync(path.join(runOut, readdirSync(runOut)[0], "summary.json"), "utf8"));
    assert.equal(summary.seconds, 30);
    assert.equal(summary.maxDrafts, retries + 1);
    assert.equal(summary.rows.find(r => r.mode === "raw").modelCalls, 1);
    const harness = summary.rows.find(r => r.mode === "harness");
    assert.equal(harness.modelCalls, retries + 1);
    assert.equal(harness.verdict, expected);
  }
});

test("the budget options reject conflicting aliases and invalid retry counts", () => {
  for (const [args, expected] of [
    [["--time", "30", "--seconds", "30"], /--time.*--seconds/],
    [["--retries", "1", "--drafts", "2"], /--retries.*--drafts/],
    [["--retries", "12"], /whole number from 0 to 11/],
  ]) {
    const run = spawnSync(process.execPath, [path.join(root, "bench.mjs"), "replay", ...args], { encoding: "utf8", timeout: 30_000, windowsHide: true });
    assert.equal(run.status, 2);
    assert.match(run.stderr, expected);
  }
});

test("--skills picks guides from the spec and both arms get them", async t => {
  const { pickSkills } = await import("../harness/skills.mjs");
  assert.deepEqual(pickSkills("auto", "an 8-bit counter with synchronous reset").map(s => s.name), ["reset-and-state"]);
  assert.deepEqual(pickSkills(undefined, "counter with reset"), []);
  assert.equal(pickSkills("all", "").length, readdirSync(path.join(root, "skills")).length);
  assert.throws(() => pickSkills("nope", ""), /Unknown skill nope/);

  const prompts = {};
  const request = mode => async messages => { prompts[mode] = messages[0].content; return "module TopModule(input clk, input reset, input d, output reg q);\n always @(posedge clk) q <= reset ? 1'b0 : d;\nendmodule"; };
  for (const mode of ["raw", "harness"]) {
    const row = await runTrial({ task: demo("sync-reset"), mode, request: request(mode), dir: tmp(t), seconds: 30, skills: "auto" });
    assert.equal(row.verdict, "PASS");
    assert.deepEqual(row.skills, ["reset-and-state"]);
  }
  assert.match(prompts.harness, /## Skill: reset-and-state/);
  assert.match(prompts.raw, /## Skill: reset-and-state/);
  assert.doesNotMatch(prompts.raw, /Rules that avoid/);   // raw still has no harness rules
});

test("a tool added to EXTRA_CHECKS runs on each harness draft and its failure goes back to the model", async t => {
  const { EXTRA_CHECKS } = await import("../harness/checks.mjs");
  const check = { name: "no-tabs", run: file => readFileSync(file, "utf8").includes("\t") ? { ok: false, log: "TopModule.sv:2: tabs are not allowed" } : { ok: true } };
  EXTRA_CHECKS.push(check);
  t.after(() => EXTRA_CHECKS.splice(EXTRA_CHECKS.indexOf(check), 1));
  const seen = [];
  const drafts = [
    "module TopModule(input clk, input reset, input d, output reg q);\n\talways @(posedge clk) q <= reset ? 1'b0 : d;\nendmodule",
    "module TopModule(input clk, input reset, input d, output reg q);\n  always @(posedge clk) q <= reset ? 1'b0 : d;\nendmodule",
  ];
  const request = async (messages, { draft }) => { seen.push(structuredClone(messages)); return drafts[draft - 1]; };
  const row = await runTrial({ task: demo("sync-reset"), mode: "harness", request, dir: tmp(t), seconds: 30 });
  assert.equal(row.verdict, "PASS");
  assert.equal(row.modelCalls, 2);
  assert.match(seen[1].at(-1).content, /CHECK_FAILED \(no-tabs\)[\s\S]*tabs are not allowed/);
});

test("--skills ondemand offers a menu, serves the guide the model asks for, then takes the code", async t => {
  const seen = [];
  const replies = ["SKILL: reset-and-state", "module TopModule(input clk, input reset, input d, output reg q);\n  always @(posedge clk) q <= reset ? 1'b0 : d;\nendmodule"];
  const request = async messages => { seen.push(structuredClone(messages)); return replies[seen.length - 1]; };
  const row = await runTrial({ task: demo("sync-reset"), mode: "harness", request, dir: tmp(t), seconds: 30, skills: "ondemand" });
  assert.equal(row.verdict, "PASS");
  assert.equal(row.modelCalls, 2);
  assert.deepEqual(row.skills, ["reset-and-state"]);
  assert.match(seen[0][0].content, /- reset-and-state: /);                 // menu offered
  assert.doesNotMatch(seen[0][0].content, /## Skill: reset-and-state/);    // not preloaded
  assert.match(seen[1][0].content, /## Skill: reset-and-state/);           // served on request
});

// --engine pi: skipped when the optional Pi packages are not installed.
const pi = await import("../harness/pi.mjs").catch(() => undefined);
const MOD = r => `module TopModule(input clk, input reset, input d, output ${r}q);\n  always @(posedge clk) q <= reset ? 1'b0 : d;\nendmodule`;

test("pi engine: the model calls write_file, gets the error and hint, fixes it, and the judge passes", { skip: !pi && "Pi not installed" }, async t => {
  const replies = [`@tool write_file\n---\n${MOD("")}\n@end`, `@tool write_file\n---\n${MOD("reg ")}\n@end`];
  const seen = [];
  const request = async messages => { seen.push(structuredClone(messages)); return replies[seen.length - 1]; };
  const row = await pi.runPiTrial({ task: demo("sync-reset"), request, dir: tmp(t), seconds: 30 });
  assert.equal(row.verdict, "PASS");
  assert.equal(row.toolCalls, 2);
  assert.match(seen[0][0].content, /@tool write_file/);                       // tools described in the prompt
  assert.match(seen[1].at(-1).content, /Result of write_file:[\s\S]*Hint: only a reg/);
});

test("pi engine: a plain module reply is recovered, an unknown tool is corrected, skills on demand work", { skip: !pi && "Pi not installed" }, async t => {
  const replies = ["@tool read_skill\nname: reset-and-state\n@end", "@tool compile\n@end", `[BEGIN]\n${MOD("reg ")}\n[DONE]`];
  const seen = [];
  const request = async messages => { seen.push(structuredClone(messages)); return replies[seen.length - 1]; };
  const row = await pi.runPiTrial({ task: demo("sync-reset"), request, dir: tmp(t), seconds: 30, skills: "ondemand" });
  assert.equal(row.verdict, "PASS");
  assert.deepEqual(row.skills, ["reset-and-state"]);
  assert.match(seen[2].at(-1).content, /There is no tool "compile"/);
});
