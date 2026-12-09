import { spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const MODEL_SYSTEM = "\nYou are a Verilog RTL designer that only writes code using correct Verilog syntax.\n";
const MODEL_SUFFIX = "\nEnclose your code with [BEGIN] and [DONE]. Only output the code snippet\nand do NOT output anything else.\n";
const TOOL_TIMEOUT = 5000;
const PURE_SYSTEM_FUNCTIONS = new Set([
  "$bits", "$clog2", "$countbits", "$countones", "$dimensions", "$high",
  "$isunknown", "$left", "$low", "$onehot", "$onehot0", "$right",
  "$signed", "$size", "$unsigned", "$unpacked_dimensions",
]);

export function messagesFor(spec) {
  return [
    { role: "system", content: MODEL_SYSTEM },
    { role: "user", content: `\nQuestion:\n${spec.replace(/\r\n?/g, "\n").trim()}\n${MODEL_SUFFIX}\nAnswer:\n` },
  ];
}

export function extractCode(content) {
  const marked = content.match(/\[BEGIN\]([\s\S]*?)\[DONE\]/);
  if (content.includes("[BEGIN]") && !marked) return "";
  const fenced = content.match(/```[^\r\n]*\r?\n([\s\S]*?)```/);
  const plain = content.match(/\bmodule\s+TopModule\b[\s\S]*\bendmodule\b/);
  return (marked?.[1] ?? fenced?.[1] ?? plain?.[0] ?? "").trim();
}

function checkCandidate(code) {
  const tokens = code.replace(/"(?:[^"\\]|\\[\s\S])*"|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, " ");
  if (!/\bmodule\s+TopModule\b/.test(tokens)) return "Submit a complete module named TopModule.";
  // Keep model output in the RTL subset. The bench owns file I/O, output and simulation control.
  if (tokens.replace(/^[ \t]*`timescale[ \t]+\d+[ \t]*[a-z]+[ \t]*\/[ \t]*\d+[ \t]*[a-z]+[ \t]*;?[ \t]*\r?$/gm, "").includes("`")) {
    return "Submit self-contained RTL without preprocessor directives.";
  }
  if (/\b(?:bind|import|export|force|release)\b/.test(tokens) || /\b(?:tb|RefModule)\s*\.|\$root\b/.test(tokens)) {
    return "Submit standalone RTL without cross-module control or external imports.";
  }
  const unsupported = [...tokens.matchAll(/(?<![\w$])\$[a-zA-Z_]\w*/g)].find(([name]) => !PURE_SYSTEM_FUNCTIONS.has(name));
  if (unsupported) return `Remove the unsupported RTL system task or function ${unsupported[0]}.`;
  return "";
}

export function runTool(command, args, cwd, timeout = TOOL_TIMEOUT) {
  const run = spawnSync(command, args, { cwd, timeout, windowsHide: true, encoding: "utf8", maxBuffer: 256 * 1024 });
  return {
    status: run.status,
    error: run.error?.code ?? (run.signal ? `signal ${run.signal}` : ""),
    log: `${run.stdout ?? ""}${run.stderr ?? ""}`,
  };
}

function simulate(code, sources, dir, tools) {
  mkdirSync(dir, { recursive: true });
  const target = path.join(dir, "TopModule.sv");
  copyFileSync(code, target);
  const compile = runTool(tools.compiler, [
    "-Wall", "-Winfloop", "-Wno-timescale", "-g2012", "-s", sources.length ? "tb" : "TopModule",
    "-o", "simulation.out", ...sources, "TopModule.sv",
  ], dir);
  writeFileSync(path.join(dir, "compile.log"), compile.log);
  if (compile.error) return { verdict: "TOOL_ERROR", detail: `iverilog: ${compile.error}` };
  if (compile.status !== 0) return { verdict: "COMPILE_ERROR", detail: compile.log };
  if (!sources.length) return { verdict: "PASS", detail: "" };

  const sim = runTool(tools.simulator, ["simulation.out"], dir);
  writeFileSync(path.join(dir, "simulate.log"), sim.log);
  if (sim.error) return { verdict: "TOOL_ERROR", detail: `vvp: ${sim.error}` };
  if (sim.status !== 0) {
    // Public benches use fatal assertions to explain behavior failures.
    return { verdict: sources.length === 1 && /^FATAL:/m.test(sim.log) ? "MISMATCH" : "TOOL_ERROR", detail: sim.log || `vvp exit ${sim.status}` };
  }
  const matches = [...sim.log.matchAll(/^Mismatches:[ \t]*(\d+)[ \t]+in[ \t]+(\d+)[ \t]+samples[ \t]*\r?$/gm)];
  if (matches.length !== 1 || !Number(matches[0][2]) || /^TIMEOUT\s*$/m.test(sim.log)) {
    return { verdict: "TOOL_ERROR", detail: "Simulation did not complete with one valid sample summary." };
  }
  const [, failures, samples] = matches[0];
  return { verdict: failures === "0" ? "PASS" : "MISMATCH", detail: `${failures} mismatches in ${samples} samples` };
}

function feedbackFor({ verdict, detail }) {
  const hint = detail.includes("is not a valid l-value")
    ? "\nHint: a signal assigned in an always block must be a variable (reg or logic)."
    : "";
  const lines = detail.replaceAll("\r", "").trim().split("\n").slice(0, 8).join("\n").slice(0, 1600);
  return `Check returned ${verdict}.\n${lines}${hint}\nRevise the entire TopModule and return it between [BEGIN] and [DONE].`;
}

export async function runTrial({ task, mode, request, tools, dir, maxDrafts, seconds }) {
  mkdirSync(dir, { recursive: true });
  const started = Date.now();
  const deadline = started + seconds * 1000;
  const trace = (type, fields = {}) => appendFileSync(path.join(dir, "trace.jsonl"),
    JSON.stringify({ type, elapsedMs: Date.now() - started, ...fields }) + "\n");
  const messages = messagesFor(readFileSync(task.spec, "utf8"));
  let modelCalls = 0;
  let candidate;
  let outcome = { verdict: "NO_CODE", detail: "No complete module received." };
  const limit = mode === "raw" ? 1 : maxDrafts;
  trace("start", { task: task.id, mode, maxDrafts: limit, seconds });

  for (let draft = 1; draft <= limit; draft++) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      outcome = { verdict: "TIME", detail: "Draft budget exhausted." };
      candidate = undefined;
      break;
    }
    modelCalls++;
    trace("request", { draft });
    let content;
    try {
      content = await request(messages, { draft, signal: AbortSignal.timeout(remaining) });
    } catch (error) {
      outcome = { verdict: error.name === "TimeoutError" ? "TIME" : "MODEL_ERROR", detail: error.message };
      candidate = undefined;
      break;
    }
    const code = extractCode(content);
    const rejected = code ? checkCandidate(code) : "No complete module received.";
    const draftDir = path.join(dir, `draft-${draft}`);
    mkdirSync(draftDir);
    candidate = undefined;
    if (code) {
      writeFileSync(path.join(draftDir, "TopModule.sv"), code + "\n");
      trace("draft", { draft, file: `draft-${draft}/TopModule.sv` });
    }
    if (rejected) outcome = { verdict: code ? "UNSUPPORTED_RTL" : "NO_CODE", detail: rejected };
    else {
      candidate = path.join(draftDir, "TopModule.sv");
      if (mode === "raw") break;
      outcome = simulate(candidate, task.publicTest ? [task.publicTest] : [], path.join(draftDir, "preflight"), tools);
    }
    trace("preflight", { draft, ...outcome });
    if (outcome.verdict === "PASS") break;
    if (outcome.verdict === "TOOL_ERROR") {
      candidate = undefined;
      break;
    }
    if (draft < limit) {
      const feedback = feedbackFor(outcome);
      trace("feedback", { draft, feedback });
      // Replace stale context with the latest draft and failure. Never send final judge output.
      messages.splice(2, 2, { role: "assistant", content: code || "(No RTL returned.)" }, { role: "user", content: feedback });
    }
  }

  if (candidate) {
    copyFileSync(candidate, path.join(dir, "TopModule.sv"));
    outcome = simulate(candidate, task.judge, path.join(dir, "judge"), tools);
  }
  trace("verdict", outcome);
  return { task: task.id, mode, verdict: outcome.verdict, detail: outcome.detail, modelCalls, elapsedMs: Date.now() - started };
}

export function replayRequest(task) {
  return async (_messages, { draft }) => {
    const file = draft === 1 ? "first.sv" : "revised.sv";
    return `[BEGIN]\n${readFileSync(path.join(path.dirname(task.spec), file), "utf8")}\n[DONE]`;
  };
}
