// The tools: Icarus Verilog compile and simulate.
//
// check() is what the harness lets the model see (compile, plus a public
// smoke test when a task has one). judge() is the independent final score:
// it uses a separate testbench that the model never sees, in both arms.

import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const TOOL_TIMEOUT_MS = 5000;

export const tools = {
  compiler: process.env.IVERILOG || "iverilog",
  simulator: process.env.VVP || "vvp",
};

export function runTool(command, args, cwd) {
  const run = spawnSync(command, args, { cwd, timeout: TOOL_TIMEOUT_MS, windowsHide: true, encoding: "utf8", maxBuffer: 256 * 1024 });
  return {
    status: run.status,
    error: run.error?.code ?? (run.signal ? `signal ${run.signal}` : ""),
    log: `${run.stdout ?? ""}${run.stderr ?? ""}`,
  };
}

export function checkIcarus() {
  for (const command of Object.values(tools)) {
    const version = runTool(command, ["-V"], process.cwd());
    if (version.error || version.status !== 0) {
      throw new Error(`Cannot run ${command}. Install Icarus Verilog and put iverilog and vvp on PATH, or set IVERILOG and VVP.`);
    }
  }
}

// Compile design (+ optional testbench files) and, if there is a testbench, simulate it.
// Returns { verdict: PASS | COMPILE_ERROR | MISMATCH | TOOL_ERROR, log, detail }.
export function simulate(design, testbenches, dir) {
  mkdirSync(dir, { recursive: true });
  copyFileSync(design, path.join(dir, "TopModule.sv"));
  const top = testbenches.length ? "tb" : "TopModule";
  const compile = runTool(tools.compiler, ["-Wall", "-Winfloop", "-Wno-timescale", "-g2012", "-s", top,
    "-o", "sim.out", ...testbenches, "TopModule.sv"], dir);
  writeFileSync(path.join(dir, "compile.log"), compile.log);
  if (compile.error) return { verdict: "TOOL_ERROR", log: compile.log, detail: `iverilog: ${compile.error}` };
  if (compile.status !== 0) return { verdict: "COMPILE_ERROR", log: compile.log, detail: firstError(compile.log) };
  if (!testbenches.length) return { verdict: "PASS", log: compile.log, detail: "compiled" };

  const sim = runTool(tools.simulator, ["sim.out"], dir);
  writeFileSync(path.join(dir, "simulate.log"), sim.log);
  if (sim.error) return { verdict: "TOOL_ERROR", log: sim.log, detail: `vvp: ${sim.error}` };
  // A public smoke test explains a failure with $fatal.
  const fatal = sim.log.match(/^FATAL:.*$|^ERROR:.*$/m);
  if (sim.status !== 0) return fatal ? { verdict: "MISMATCH", log: sim.log, detail: fatal[0] } : { verdict: "TOOL_ERROR", log: sim.log, detail: `vvp exit ${sim.status}` };
  const summary = [...sim.log.matchAll(/^Mismatches:[ \t]*(\d+)[ \t]+in[ \t]+(\d+)[ \t]+samples[ \t]*\r?$/gm)];
  if (summary.length !== 1 || !Number(summary[0][2])) return { verdict: "TOOL_ERROR", log: sim.log, detail: "no valid Mismatches line" };
  const [, failures, samples] = summary[0];
  return { verdict: failures === "0" ? "PASS" : "MISMATCH", log: sim.log, detail: `${failures} mismatches in ${samples} samples` };
}

export function firstError(log) {
  const line = log.split(/\r?\n/).find(l => /error/i.test(l)) ?? log.split(/\r?\n/)[0] ?? "";
  return line.replace(/^.*?TopModule\.sv:/, "TopModule.sv:").trim();
}

// Compiler lines worth showing the model: file paths shortened, at most 8 lines.
export function compilerLines(log) {
  return log.replace(/\r/g, "").split("\n").filter(Boolean)
    .map(l => l.replace(/^.*?TopModule\.sv:/, "TopModule.sv:"))
    .slice(0, 8);
}
