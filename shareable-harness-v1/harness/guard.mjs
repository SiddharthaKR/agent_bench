// Pull the RTL out of a model reply and refuse anything that is not plain RTL.
// The guard keeps generated code from printing its own verdict or touching the
// testbench, so the judge's "Mismatches: 0" line can only come from the judge.

const PURE_SYSTEM_FUNCTIONS = new Set([
  "$bits", "$clog2", "$countbits", "$countones", "$dimensions", "$high",
  "$isunknown", "$left", "$low", "$onehot", "$onehot0", "$right",
  "$signed", "$size", "$unsigned", "$unpacked_dimensions",
]);

export function extractCode(reply) {
  const marked = reply.match(/\[BEGIN\]([\s\S]*?)\[DONE\]/);
  if (reply.includes("[BEGIN]") && !marked) return "";
  const fenced = reply.match(/```[^\r\n]*\r?\n([\s\S]*?)```/);
  const plain = reply.match(/\bmodule\s+TopModule\b[\s\S]*\bendmodule\b/);
  return (marked?.[1] ?? fenced?.[1] ?? plain?.[0] ?? "").trim();
}

// Returns "" when the code is acceptable, otherwise the reason it was refused.
export function refuse(code) {
  if (!code) return "No complete module received.";
  const tokens = code.replace(/"(?:[^"\\]|\\[\s\S])*"|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, " ");
  if (!/\bmodule\s+TopModule\b/.test(tokens)) return "Submit a complete module named TopModule.";
  const withoutTimescale = tokens.replace(/^[ \t]*`timescale[^\n]*$/gm, "");
  if (withoutTimescale.includes("`")) return "Submit self-contained RTL without preprocessor directives.";
  if (/\b(?:bind|import|export|force|release)\b/.test(tokens) || /\b(?:tb|RefModule)\s*\.|\$root\b/.test(tokens)) {
    return "Submit standalone RTL without cross-module references.";
  }
  const task = [...tokens.matchAll(/(?<![\w$])\$[a-zA-Z_]\w*/g)].find(([name]) => !PURE_SYSTEM_FUNCTIONS.has(name));
  return task ? `Remove the system task ${task[0]}; RTL must not print or stop the simulation.` : "";
}
