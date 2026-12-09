// Extra tools: checks that run on every harness draft after it compiles.
//
// Add a tool by adding one entry to EXTRA_CHECKS:
//   name  shown in the log and the trace
//   run   (file, dir) => { ok: true } or { ok: false, log: "text the model should see" }
//         file is the draft's TopModule.sv, dir is a scratch folder for this check.
//
// A failed check is sent back to the model like a compiler error: the first
// lines of `log`, plus any hint from harness/hints.mjs whose pattern matches.
// Checks run only in the harness arm and never see the hidden judge.
//
// The two examples are switched off. Uncomment one if the tool is on your PATH.

import { mkdirSync } from "node:fs";
import { runTool } from "./icarus.mjs";

export const EXTRA_CHECKS = [
  // Verilator lint: catches width mismatches, latches and unused signals.
  // {
  //   name: "verilator-lint",
  //   run: (file, dir) => {
  //     const r = runTool("verilator", ["--lint-only", "-Wall", "-Wno-DECLFILENAME", "-Wno-UNUSEDSIGNAL", file], dir);
  //     return r.status === 0 ? { ok: true } : { ok: false, log: r.log || r.error };
  //   },
  // },
  //
  // Yosys synthesis: catches code that simulates but does not synthesize.
  // {
  //   name: "yosys-synth",
  //   run: (file, dir) => {
  //     const r = runTool("yosys", ["-q", "-p", `read_verilog -sv ${file}; synth -top TopModule`], dir);
  //     return r.status === 0 ? { ok: true } : { ok: false, log: r.log || r.error };
  //   },
  // },
];

// Runs every check in order and returns the first failure, or undefined.
export function runExtraChecks(file, dir, checks = EXTRA_CHECKS) {
  for (const check of checks) {
    const checkDir = `${dir}-${check.name}`;
    mkdirSync(checkDir, { recursive: true });
    const result = check.run(file, checkDir);
    if (!result.ok) return { name: check.name, log: String(result.log ?? "") };
  }
  return undefined;
}

export function firstLine(log) {
  return log.split(/\r?\n/).find(Boolean) ?? "";
}
