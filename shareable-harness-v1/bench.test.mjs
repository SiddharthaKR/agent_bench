import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { extractCode, runTrial } from "./harness.mjs";

const root = path.dirname(fileURLToPath(import.meta.url));
const tools = { compiler: process.env.IVERILOG || "iverilog", simulator: process.env.VVP || "vvp" };

test("extracts marked, fenced and plain RTL but rejects incomplete marked output", () => {
  const code = "module TopModule; endmodule";
  for (const reply of [code, `[BEGIN]\n${code}\n[DONE]`, "```sv\n" + code + "\n```"]) {
    assert.equal(extractCode(reply), code);
  }
  assert.equal(extractCode(`[BEGIN]\n${code}`), "");
});

test("raw, harness and compare use Icarus and report each outcome independently", t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "agent-bench-kit-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const expected = {
    raw: ["COMPILE_ERROR", "MISMATCH"],
    harness: ["PASS", "PASS"],
    compare: ["COMPILE_ERROR", "MISMATCH", "PASS", "PASS"],
  };
  for (const [mode, verdicts] of Object.entries(expected)) {
    const dest = path.join(dir, mode);
    const result = spawnSync(process.execPath, [path.join(root, "bench.mjs"), mode, "--replay", "--out", dest], {
      cwd: dir, encoding: "utf8", timeout: 30_000, windowsHide: true,
    });
    assert.equal(result.status, mode === "harness" ? 0 : 1, result.stderr || result.stdout);
    const run = path.join(dest, readdirSync(dest)[0]);
    const summary = JSON.parse(readFileSync(path.join(run, "summary.json"), "utf8"));
    assert.deepEqual(summary.rows.map(row => row.verdict).sort(), [...verdicts].sort());
    if (mode === "compare") assert.equal(summary.pairCounts.harnessOnly, 2);
  }
});

test("the harness feeds public failure evidence to a revision and scores different cases", async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "agent-bench-feedback-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fixture = path.join(root, "tasks/sync-reset");
  const task = {
    id: "sync-reset", spec: path.join(fixture, "spec.md"),
    publicTest: path.join(fixture, "public.sv"), judge: [path.join(fixture, "judge.sv")],
  };
  const prompts = [];
  const request = async (messages, { draft }) => {
    prompts.push(structuredClone(messages));
    return readFileSync(path.join(fixture, draft === 1 ? "first.sv" : "revised.sv"), "utf8");
  };
  const result = await runTrial({ task, mode: "harness", request, tools, dir, maxDrafts: 3, seconds: 15 });
  assert.equal(result.verdict, "PASS");
  assert.equal(result.detail, "0 mismatches in 63 samples");
  assert.equal(prompts.length, 2);
  assert.match(prompts[1].at(-1).content, /q changed when reset rose between clock edges/);
  assert.doesNotMatch(JSON.stringify(prompts), /judge\.sv|63 samples/);
});

test("a generated module cannot finish the simulation or print its own verdict", async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "agent-bench-verdict-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fixture = path.join(root, "tasks/sync-reset");
  const task = { id: "sync-reset", spec: path.join(fixture, "spec.md"), judge: [path.join(fixture, "judge.sv")] };
  const request = async () => 'module TopModule; initial begin $display("Mismatches: 0 in 63 samples"); $finish; end endmodule';
  const result = await runTrial({ task, mode: "raw", request, tools, dir, maxDrafts: 3, seconds: 15 });
  assert.equal(result.verdict, "UNSUPPORTED_RTL");
});
