// What the model is told.
//
// RAW uses VerilogEval's own spec-to-RTL prompt, unchanged, so the raw arm is
// the standard benchmark setup.
//
// HARNESS sends the same prompt plus a short list of Verilog rules. These are
// the rules from Agent Bench (agents/fpga/skills/verilog-rules.md) that target
// the mistakes local models make most often: assigning a wire inside an
// always block, declaring signals inside always, and the wrong reset style.

const SYSTEM = "\nYou are a Verilog RTL designer that only writes code using correct Verilog syntax.\n";
const SUFFIX = "\nEnclose your code with [BEGIN] and [DONE]. Only output the code snippet\nand do NOT output anything else.\n";

export const VERILOG_RULES = `
Rules that avoid the most common mistakes:
- Use exactly the module name and ports the spec gives. If the spec lists no clock, the module is combinational: use assign or always @*, with no registers and no reset.
- A signal assigned inside an always block must be declared reg (or logic). A plain output port is a wire: declare it "output reg" if an always block drives it.
- Declare every wire, reg, integer and localparam at module level, before use, never inside always.
- Use non-blocking <= in clocked blocks and blocking = in combinational blocks. Give each reg exactly one driver.
- Give combinational outputs a default and assign every path, so no latch is inferred.
- Synchronous reset: always @(posedge clk) with if (reset) inside. Only an asynchronous reset goes in the sensitivity list.
- In a concatenation the first item is the most significant. Size every constant, for example 4'd9 or 1'b0.
`;

export function messagesFor(spec, mode, skills = "") {
  const system = (mode === "harness" ? SYSTEM + VERILOG_RULES : SYSTEM) + skills;
  return [
    { role: "system", content: system },
    { role: "user", content: `\nQuestion:\n${spec.replace(/\r\n?/g, "\n").trim()}\n${SUFFIX}\nAnswer:\n` },
  ];
}

// The message sent back after a failed check: the verdict, the first compiler
// lines, and any matching hint. Never the hidden judge's output.
export function feedbackFor(verdict, lines, hints) {
  return [
    `Your design failed the check: ${verdict}.`,
    ...lines,
    ...hints.map(hint => `Hint: ${hint}`),
    "Fix it and return the entire corrected TopModule between [BEGIN] and [DONE].",
  ].join("\n");
}
