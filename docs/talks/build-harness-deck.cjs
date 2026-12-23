// Builds docs/local-model-fpga-harness.pptx. Run: node .build/harness-deck/build.cjs <out.pptx>
// Needs pptxgenjs (NODE_PATH pointing at a folder that has it).
const pptxgen = require("pptxgenjs");
const out = process.argv[2] || "local-model-fpga-harness.pptx";

const C = {
  ink: "1F1F1F", muted: "595959", soft: "7F7F7F", blue: "2E6DA4", blueBg: "DEEAF6", card: "F2F2F2", line: "D9D9D9",
  red: "C00000", redBg: "FBE5D6", green: "548235", greenBg: "E2EFDA", amber: "B07800", amberBg: "FFF2CC", white: "FFFFFF", code: "F8F8F8",
};
const FONT = "Calibri", MONO = "Courier New";

const pres = new pptxgen();
pres.layout = "LAYOUT_WIDE"; // 13.33 x 7.5
pres.title = "Correct Verilog from local models: what a harness adds";
pres.author = "Siddhartha Kumar Singh";
pres.theme = { headFontFace: FONT, bodyFontFace: FONT };

pres.defineSlideMaster({
  title: "CONTENT",
  background: { color: C.white },
  objects: [],
  slideNumber: { x: 12.35, y: 6.98, w: 0.6, h: 0.3, fontFace: FONT, fontSize: 11, color: C.soft, align: "right" },
});
pres.defineSlideMaster({ title: "DARK", background: { color: "1B3A5C" }, objects: [] });

let section = "";
function slide(titleText, sub, master = "CONTENT") {
  const s = pres.addSlide({ masterName: master, sectionTitle: section });
  if (titleText) s.addText(titleText, { x: 0.6, y: 0.35, w: 12.1, h: 0.75, fontFace: FONT, fontSize: 32, bold: true, color: C.ink, margin: 0, isTextBox: true, valign: "middle" });
  if (sub) s.addText(sub, { x: 0.6, y: 1.1, w: 12.1, h: 0.45, fontFace: FONT, fontSize: 16, color: C.muted, margin: 0, isTextBox: true });
  return s;
}
function newSection(t) { section = t; pres.addSection({ title: t }); }
function text(s, t, o) { s.addText(t, { fontFace: FONT, fontSize: 15, color: C.ink, margin: 0, isTextBox: true, valign: "top", ...o }); }
function note(s, t) { text(s, t, { x: 0.6, y: 6.85, w: 11.4, h: 0.45, fontSize: 11, color: C.soft, valign: "bottom" }); }
function circle(s, x, y, n, color = C.blue, d = 0.42) {
  s.addShape(pres.shapes.OVAL, { x, y, w: d, h: d, fill: { color }, line: { color } });
  text(s, String(n), { x, y, w: d, h: d, fontSize: 14, bold: true, color: C.white, align: "center", valign: "middle" });
}
function card(s, x, y, w, h, n, head, body, o = {}) {
  s.addShape(pres.shapes.RECTANGLE, { x, y, w, h, fill: { color: o.fill || C.card }, line: { color: o.fill || C.card } });
  let tx = x + 0.25;
  if (n !== null && n !== undefined) { circle(s, x + 0.2, y + 0.22, n, o.color || C.blue); tx = x + 0.8; }
  text(s, head, { x: tx, y: y + 0.2, w: w - (tx - x) - 0.2, h: 0.45, fontSize: 18, bold: true, valign: "middle", color: o.headColor || C.ink });
  text(s, body, { x: x + 0.25, y: y + 0.8, w: w - 0.5, h: h - 0.95, fontSize: o.size || 15, color: C.ink });
}
const CHIP = { pass: [C.green, "PASS"], fail: [C.red, "FAIL"], helped: [C.green, "HELPED"], hurt: [C.red, "HURT"], noise: [C.amber, "NO CLEAR GAIN"], open: [C.soft, "NOT MEASURED"], mixed: [C.amber, "MIXED"] };
function chip(s, x, y, w, kind, label) {
  const [color, def] = CHIP[kind];
  s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x, y, w, h: 0.36, fill: { color }, line: { color }, rectRadius: 0.06 });
  text(s, label || def, { x, y, w, h: 0.36, fontSize: 12, bold: true, color: C.white, align: "center", valign: "middle" });
}
// code: array of [line, mark] where mark is "bad" | "good" | undefined
function code(s, x, y, w, h, lines, size = 12) {
  s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x, y, w, h, fill: { color: C.code }, line: { color: C.line }, rectRadius: 0.06 });
  const runs = lines.map(([t, m], i) => ({ text: t || " ", options: {
    breakLine: i < lines.length - 1, color: m === "bad" ? C.red : m === "good" ? C.green : C.ink,
    highlight: m === "bad" ? "FBE5D6" : m === "good" ? "E2EFDA" : undefined, bold: !!m } }));
  s.addText(runs, { x: x + 0.15, y: y + 0.12, w: w - 0.3, h: h - 0.24, fontFace: MONO, fontSize: size, valign: "top", margin: 0, isTextBox: true });
}
function steps(s, y, items, colors) {
  const n = items.length, gap = 0.25, w = (12.1 - gap * (n - 1)) / n;
  items.forEach(([head, body], i) => {
    const x = 0.6 + i * (w + gap);
    text(s, head, { x, y, w, h: 0.35, fontSize: 15, bold: true, color: colors?.[i] || C.blue, align: "center" });
    text(s, body, { x, y: y + 0.38, w, h: 0.6, fontSize: 12, color: C.muted, align: "center" });
    if (i < n - 1) text(s, "→", { x: x + w - 0.05, y, w: gap + 0.1, h: 0.35, fontSize: 15, color: C.soft, align: "center" });
  });
}
function table(s, rows, o) {
  const head = rows[0].map(t => ({ text: t, options: { bold: true, color: C.white, fill: { color: C.blue } } }));
  const body = rows.slice(1).map((r, ri) => r.map(c => typeof c === "string" ? { text: c, options: { fill: { color: ri % 2 ? C.white : C.card } } } : { ...c, options: { fill: { color: ri % 2 ? C.white : C.card }, ...c.options } }));
  s.addTable([head, ...body], { fontFace: FONT, fontSize: 14, color: C.ink, border: { type: "solid", pt: 0.5, color: C.line }, valign: "middle", margin: [0.05, 0.1, 0.05, 0.1], ...o });
}
const chartBase = {
  catAxisLabelColor: C.muted, valAxisLabelColor: C.muted, catAxisLabelFontFace: FONT, valAxisLabelFontFace: FONT,
  catAxisLabelFontSize: 13, valAxisLabelFontSize: 11, dataLabelFontFace: FONT, dataLabelFontSize: 13, dataLabelColor: C.ink,
  valGridLine: { color: "E5E5E5", size: 0.75 }, catGridLine: { style: "none" }, showValue: true, legendFontFace: FONT, legendFontSize: 13,
  titleFontFace: FONT, titleFontSize: 15, titleColor: C.ink,
};
function stat(s, x, y, w, big, small, color = C.blue) {
  text(s, big, { x, y, w, h: 0.75, fontSize: 40, bold: true, color });
  text(s, small, { x, y: y + 0.78, w, h: 0.7, fontSize: 14, color: C.muted });
}

// ---------------------------------------------------------------- 1 Title
newSection("The idea");
{
  const s = pres.addSlide({ masterName: "DARK", sectionTitle: section });
  text(s, "Correct Verilog from local models", { x: 0.8, y: 2.0, w: 11.7, h: 1.0, fontSize: 44, bold: true, color: C.white });
  text(s, "What a harness adds, how we measured it, what helped, what did not, and how to run it yourself", { x: 0.8, y: 3.05, w: 11, h: 0.9, fontSize: 20, color: "CFE0F1" });
  text(s, "Agent Bench  ·  Siddhartha Kumar Singh  ·  December 2026", { x: 0.8, y: 5.6, w: 11, h: 0.4, fontSize: 15, color: "CFE0F1" });
  text(s, "Research experiment: results are from VerilogEval runs on local models; see the scope slide", { x: 0.8, y: 6.05, w: 11, h: 0.4, fontSize: 13, italic: true, color: "9DB9D6" });
  s.addNotes("This deck explains what a harness is, shows the measured effect on VerilogEval across several local models, opens the traces to show what the model gets wrong and what the harness fixes, lists what did and did not help, and ends with the scope, next steps and a small command-line kit anyone can run.");
}

// ---------------------------------------------------------------- 2 Plain words
{
  const s = slide("The whole idea in plain words");
  const items = [
    ["The job", "Write Verilog, the text that describes a chip circuit. One wrong line means a broken circuit, so the code must be exactly right."],
    ["The writer", "A local AI model on our own PC or server (Gemma 4, server models on .126/.187). No cloud: designs stay in house. Small models make many mistakes."],
    ["The coach", "The harness: a program around the model. It gives a short brief, runs the real compiler on every draft and points to the mistake."],
    ["The exam", "VerilogEval: 156 public design questions from NVIDIA with hidden tests. A simulator, not a person and not the AI, decides pass or fail."],
    ["The result", "Every model we tried passed more questions with the harness. Gemma 4 E4B: 42% to 55% on 117 questions it was never tuned on."],
    ["Why it matters", "No training needed. A free 4B model plus a harness beats some 7B models trained only for Verilog."],
  ];
  items.forEach(([h, b], i) => card(s, 0.6 + (i % 3) * 4.1, 1.55 + Math.floor(i / 3) * 2.6, 3.9, 2.4, i + 1, h, b));
  s.addNotes("For a listener with no hardware or AI background. FPGA chips are programmed by describing circuits in Verilog. The model writes the text; the harness is the program wrapped around it. VerilogEval v2 spec-to-RTL has 156 problems with hidden testbenches.\n\nSources: docs/rounds/2026-11-15-raw-vs-harness-heldout.md");
}

// ---------------------------------------------------------------- 3 Problem
{
  const s = slide("Local models struggle with real FPGA work", "We want local models (data stays in house) to write correct Verilog for FPGA work");
  stat(s, 0.6, 1.9, 3.6, "0 of 16", "FPGA tasks passed by a general coding agent (opencode) with a local model, before any harness work", C.red);
  const rows = [
    ["Broken plumbing", "Tool calls the agent could not parse, a context window full of unrelated text, no step that checked the code before 'done'."],
    ["Typical RTL slips", "A wire assigned inside an always block, wrong widths, async vs sync reset, renamed ports, outputs one clock late."],
    ["It trusts itself", "The model says 'done' on code that was never compiled, or writes its own testbench with wrong expected values."],
  ];
  rows.forEach(([h, b], i) => card(s, 4.7, 1.75 + i * 1.65, 8.0, 1.5, null, h, b));
  s.addNotes("The starting point. The 0 of 16 came from the earlier FPGA task set with its hidden judge. Reading those runs showed the model mostly failed on plumbing, not on Verilog knowledge. That is what a harness can fix.");
}

// ---------------------------------------------------------------- 4 What a harness is
{
  const s = slide("What a harness is", "The model only writes text. The harness decides what it sees, runs the tools, checks the result and sends problems back");
  const box = (x, y, w, h, head, body, fill, color = C.ink) => {
    s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x, y, w, h, fill: { color: fill }, line: { color: fill }, rectRadius: 0.08 });
    text(s, head, { x: x + 0.1, y: y + 0.15, w: w - 0.2, h: 0.4, fontSize: 18, bold: true, align: "center", color });
    text(s, body, { x: x + 0.15, y: y + 0.6, w: w - 0.3, h: h - 0.7, fontSize: 14, align: "center", color: C.muted });
  };
  box(5.0, 3.3, 3.3, 1.5, "Model", "writes code, chooses the next step", C.blueBg, C.blue);
  box(0.6, 1.8, 3.6, 1.35, "Context", "task, spec, short Verilog rules", C.card);
  box(9.1, 1.8, 3.6, 1.35, "Tools", "read, write, compile, simulate", C.card);
  box(9.1, 5.0, 3.6, 1.35, "Checks", "compiler, port check, public tests", C.card);
  box(0.6, 5.0, 3.6, 1.35, "Feedback", "the error plus a one-line hint", C.card);
  const arrow = (x1, y1, x2, y2) => s.addShape(pres.shapes.LINE, { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1) || 0.01, h: Math.abs(y2 - y1) || 0.01, flipH: x2 < x1, flipV: y2 < y1, line: { color: C.soft, width: 2, endArrowType: "triangle" } });
  arrow(4.2, 2.6, 5.0, 3.6); arrow(8.3, 3.6, 9.1, 2.6); arrow(10.9, 3.15, 10.9, 5.0); arrow(9.1, 5.7, 4.2, 5.7); arrow(4.2, 5.0, 5.0, 4.6);
  text(s, "The model is the same in every setup. Only the program around it changes.", { x: 4.5, y: 6.45, w: 8.2, h: 0.4, fontSize: 15, italic: true, color: C.blue, align: "right" });
  s.addNotes("A language model cannot run a compiler or see a waveform. Everything it learns about its own code comes from what the harness feeds back. A good harness keeps the input short and gives precise, early feedback.");
}

// ---------------------------------------------------------------- 5 System design
{
  const s = slide("System design: two loops, one independent judge", "The inner loop fixes one design in seconds. The outer loop is people reading traces and improving the harness");
  const box = (x, y, w, h, head, body, fill = C.card, hc = C.ink) => {
    s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x, y, w, h, fill: { color: fill }, line: { color: fill === C.white ? C.line : fill }, rectRadius: 0.06 });
    text(s, head, { x: x + 0.12, y: y + 0.1, w: w - 0.24, h: 0.35, fontSize: 15, bold: true, color: hc });
    if (body) text(s, body, { x: x + 0.12, y: y + 0.45, w: w - 0.24, h: h - 0.5, fontSize: 12, color: C.muted });
  };
  const arrow = (x1, y1, x2, y2, color = C.soft) => s.addShape(pres.shapes.LINE, { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1) || 0.01, h: Math.abs(y2 - y1) || 0.01, flipH: x2 < x1, flipV: y2 < y1, line: { color, width: 1.75, endArrowType: "triangle" } });
  const lbl = (x, y, w, t, color = C.soft) => text(s, t, { x, y, w, h: 0.28, fontSize: 11, italic: true, color, align: "center" });
  box(0.4, 1.75, 1.5, 1.2, "Spec", "task text, ports", C.white);
  box(2.2, 1.75, 2.25, 1.2, "Prompt builder", "spec + short Verilog rules (+ skill guide)");
  box(4.75, 1.75, 2.45, 1.2, "Agent loop (Pi)", "Pi agent core runs the turns: draft, tool results back; draft and time limits");
  box(7.55, 1.75, 2.6, 1.2, "Local model server", ".126 / .187, OpenAI-compatible (LM Studio, Ollama)", C.blueBg, C.blue);
  box(4.75, 3.45, 2.45, 1.2, "Hint library", "compiler error → one-line cause");
  box(7.55, 3.45, 2.6, 1.2, "Guard + Icarus", "plain RTL only; compile every draft; public test if given");
  box(10.5, 3.45, 2.45, 1.2, "Independent judge", "hidden testbench, same for raw and harness", C.greenBg, C.green);
  arrow(1.9, 2.35, 2.2, 2.35); arrow(4.45, 2.35, 4.75, 2.35); arrow(7.2, 2.35, 7.55, 2.35, C.blue);
  arrow(8.85, 2.95, 8.85, 3.45, C.blue); arrow(7.55, 4.05, 7.2, 4.05); arrow(5.95, 3.45, 5.95, 2.95);
  arrow(10.15, 4.05, 10.5, 4.05, C.green);
  text(s, "↻", { x: 6.9, y: 2.88, w: 0.95, h: 0.62, fontSize: 30, bold: true, color: C.blue, align: "center", valign: "middle" });
  lbl(8.9, 3.0, 1.2, "reply", C.blue); lbl(10.1, 3.12, 0.8, "final", C.green); lbl(4.55, 3.07, 1.35, "error + hint");
  text(s, "INNER LOOP  ·  seconds  ·  until the check passes", { x: 4.75, y: 4.72, w: 8.2, h: 0.3, fontSize: 12, bold: true, color: C.blue });
  box(0.4, 5.3, 3.7, 1.25, "Trace (trace.jsonl)", "every prompt, tool call, error, draft and verdict", C.white);
  box(4.5, 5.3, 4.05, 1.25, "Engineer reads traces (human in the loop)", "finds a repeated failure, e.g. 90 refused testbench calls", C.amberBg, C.amber);
  box(8.95, 5.3, 4.0, 1.25, "One general fix, then re-measure", "change prompt, hint or guard; keep only if it wins by 3+", C.white);
  arrow(4.75, 4.4, 2.6, 5.3); arrow(4.1, 5.92, 4.5, 5.92); arrow(8.55, 5.92, 8.95, 5.92); arrow(9.95, 5.3, 9.95, 4.65, C.amber);
  text(s, "OUTER LOOP  ·  days  ·  people improve the harness from evidence", { x: 0.4, y: 6.62, w: 8, h: 0.3, fontSize: 12, bold: true, color: C.amber });
  s.addNotes("Read the top row left to right: the spec goes into the prompt builder, the agent loop (built on the open-source Pi agent library, @earendil-works/pi-agent-core; the model calls tools as plain-text @tool blocks) asks the model on server .126 or .187, the guard filters the reply, Icarus compiles it, and the hint library turns the compiler error into a one-line cause that goes back to the model. The judge sits outside the harness: the model never sees its testbench. Bottom row: each run writes a trace; an engineer reads traces, finds a repeated failure and makes one general fix, then the dev set is rerun.\n\nCode: src/agent.ts (loop), src/tools/compile.ts and library/errors/ (hints), src/guard.ts, src/trace.ts; kit version in shareable-harness-v1/harness/.");
}

// ---------------------------------------------------------------- 6 General agent vs harness
{
  const s = slide("General coding agent vs focused harness");
  table(s, [
    ["Topic", "General coding agent", "Focused harness"],
    ["Instructions", "Long general prompt, many tools; much of the context is not about the task", "Short prompt, a few named tools; Verilog rules and guides only when relevant"],
    ["Tool calls", "Strict JSON formats small models often break", "Simple format small models write reliably; instructions only for tools the run has"],
    ["Checking", "Trusts the model when it says done", "Compiles after every edit; pass or fail decided by tools, never by the model"],
    ["Feedback", "Raw error text", "Error with its source line plus a one-line hint naming the likely cause"],
    ["Loops", "Can repeat the same failing edit until time runs out", "Detects repeated refused edits, time and draft budgets"],
    ["Safety", "Can change any file", "Spec and testbench are protected; output must be plain RTL"],
  ], { x: 0.6, y: 1.5, w: 12.1, colW: [2.0, 5.05, 5.05], rowH: 0.7 });
  s.addNotes("opencode is a good general agent; the comparison is about fit. General agents are built for large cloud models that tolerate long prompts and strict formats. A small local model has less room for error, so the harness removes what is not the task and checks every step.");
}

// ---------------------------------------------------------------- 7 Step by step
{
  const s = slide("How one task runs, step by step");
  const items = [["Read the task", "spec and the given files"], ["Write the design", "whole file, small edits"], ["Check it", "compile, port check, public test"], ["Fix from feedback", "error plus a hint"], ["Final check", "harness compiles before 'done'"], ["Judge", "hidden tests decide"]];
  items.forEach(([h, b], i) => {
    const x = 0.6 + i * 2.06;
    circle(s, x + 0.72, 1.75, i + 1, i === 5 ? C.green : C.blue, 0.5);
    text(s, h, { x, y: 2.4, w: 1.95, h: 0.4, fontSize: 17, bold: true, align: "center" });
    text(s, b, { x, y: 2.85, w: 1.95, h: 0.7, fontSize: 14, color: C.muted, align: "center" });
  });
  s.addShape(pres.shapes.RECTANGLE, { x: 3.6, y: 3.7, w: 6.0, h: 0.45, fill: { color: C.blueBg }, line: { color: C.blueBg } });
  text(s, "steps 3 and 4 repeat until checks pass or time runs out", { x: 3.6, y: 3.7, w: 6.0, h: 0.45, fontSize: 13, color: C.blue, align: "center", valign: "middle" });
  [["Checks are ordinary programs", "Fast, repeatable, never wrong the same way twice. The model never grades itself."],
   ["The judge is hidden", "Step 6 uses tests the model never sees, in both the raw and the harness runs, so the score cannot be gamed."]]
    .forEach(([h, b], i) => card(s, 0.6 + i * 6.15, 4.55, 5.95, 1.6, null, h, b));
  s.addNotes("The final check stops a run from ending on code that was never compiled; the hidden judge is the only thing that decides pass or fail.");
}

// ---------------------------------------------------------------- 8 Evaluation
newSection("Results");
{
  const s = slide("How the evaluation is done", "A fair test: only the harness changes");
  const items = [
    ["Pick a benchmark", "VerilogEval: 156 public problems, each a written spec plus hidden tests"],
    ["Split it", "Dev set (39) to improve on; held-out set (117) only measured, never studied"],
    ["Run two ways", "Raw: the model answers once. Harness: the model works with tools and checks"],
    ["Same everything else", "Same model, same settings, same time limit, same hidden judge"],
    ["Judge and compare", "The simulator runs the hidden tests; a script pairs the results per problem"],
  ];
  items.forEach(([h, b], i) => {
    const y = 1.75 + i * 0.98;
    circle(s, 0.6, y + 0.05, i + 1);
    text(s, h, { x: 1.25, y, w: 3.3, h: 0.5, fontSize: 18, bold: true, valign: "middle" });
    text(s, b, { x: 4.6, y, w: 8.1, h: 0.5, fontSize: 16, color: C.muted, valign: "middle" });
  });
  s.addNotes("Why the split matters: if we improve the harness by reading failures on a set and then score on the same set, the score is inflated. The held-out number is the honest one.\n\nSources: docs/verilog-eval.md");
}

// ---------------------------------------------------------------- 9 Every model
{
  const s = slide("Every model we tried did better with the harness", "VerilogEval pass rate (%), same model and same hidden judge in both columns");
  s.addChart(pres.charts.BAR, [
    { name: "Raw, one answer", labels: ["Gemma 4 E4B\nheld-out 117", "Gemma 4 E4B\ndev 39", "Gemma 4 12B\ndev 39", "Server model\nall 156"], values: [42, 47, 54, 76] },
    { name: "With harness", labels: ["Gemma 4 E4B\nheld-out 117", "Gemma 4 E4B\ndev 39", "Gemma 4 12B\ndev 39", "Server model\nall 156"], values: [55, 62, 73, 79] },
  ], { x: 0.5, y: 1.6, w: 8.2, h: 5.1, barDir: "col", barGrouping: "clustered", barGapWidthPct: 60, chartColors: ["A5A5A5", C.blue],
    valAxisMinVal: 0, valAxisMaxVal: 100, valAxisMajorUnit: 25, showLegend: true, legendPos: "t", dataLabelPosition: "outEnd", ...chartBase });
  stat(s, 9.1, 1.8, 3.7, "+13 pts", "Gemma 4 E4B on 117 held-out problems: 49 to 64 passed");
  stat(s, 9.1, 3.35, 3.7, "+19 pts", "Gemma 4 12B on dev: 21 to 28.5 of 39 (mean of 2 runs)");
  stat(s, 9.1, 4.9, 3.7, "+3 pts", "Stronger server model, all 156: 118 to 123. Less room to gain", C.soft);
  s.addNotes("E4B held-out: one run each, 2026-11-15. E4B dev: mean of 4 raw runs (17 to 20) and 5 harness runs (22 to 25). 12B dev: raw one run 21, harness 28 and 29. Server model: LM Studio on the office server, one run per arm, 300 s per problem, 2026-12-04 (model id in that run's summary.json). The gain is largest on the small models and shrinks on a strong model that already gets 76% alone.\n\nSources: docs/rounds/2026-11-15-raw-vs-harness-heldout.md; docs/rounds/2026-11-23-autoresearch.md; docs/rounds/2026-12-04-verilog-compare-full.md");
}

// ---------------------------------------------------------------- 10 Where gain came from
{
  const s = slide("Where the 15 extra passes came from", "Gemma 4 E4B, 117 held-out problems, paired per problem");
  // waterfall via stacked columns: invisible base + visible delta
  const labels = ["Raw passes", "Compile error\nfixed", "Wrong output\nfixed", "Lost vs raw", "Harness passes"];
  s.addChart(pres.charts.BAR, [
    { name: "base", labels, values: [0, 49, 62, 64, 0] },
    { name: "gain", labels, values: [49, 13, 9, 0, 64] },
    { name: "loss", labels, values: [0, 0, 0, 7, 0] },
  ], { x: 0.5, y: 1.6, w: 7.0, h: 5.0, barDir: "col", barGrouping: "stacked", barGapWidthPct: 45, chartColors: ["FFFFFF", C.blue, C.red], valAxisMinVal: 0, valAxisMaxVal: 80, valAxisMajorUnit: 20, showLegend: false, ...chartBase, showValue: false });
  [["49", 0], ["+13", 1], ["+9", 2], ["−7", 3], ["64", 4]].forEach(([t, i]) => {
    const tops = [49, 62, 71, 71, 64];
    const x = 0.5 + 0.62 + i * 1.2, y = 1.6 + 0.25 + (1 - tops[i] / 80) * 4.05 - 0.4;
    text(s, t, { x: x - 0.2, y, w: 1.0, h: 0.35, fontSize: 15, bold: true, align: "center", color: i === 3 ? C.red : C.ink });
  });
  table(s, [
    ["Final verdict", "Raw", "Harness"],
    ["Pass", "49", { text: "64", options: { bold: true, color: C.green } }],
    ["Does not compile", "29", { text: "2", options: { bold: true, color: C.green } }],
    ["Compiles, wrong output", "39", "41"],
    ["Time limit", "0", { text: "10", options: { color: C.red } }],
  ], { x: 7.9, y: 1.7, w: 4.8, colW: [2.6, 1.1, 1.1], rowH: 0.45 });
  text(s, [
    { text: "Of the 13 compile errors turned into passes:", options: { bold: true, breakLine: true } },
    { text: "5 failed to compile in the loop, got the error and a hint, and were fixed", options: { bullet: true, breakLine: true } },
    { text: "8 were right on the first write: the Verilog rules in the prompt prevented the mistake", options: { bullet: true } },
  ], { x: 7.9, y: 4.25, w: 4.8, h: 2.4, fontSize: 14, paraSpaceAfter: 4 });
  s.addNotes("22 problems passed only with the harness, 7 only raw, 42 both, 46 neither. Compile failures fell from 29 to 2. The 9 wrong-output fixes came from the rules and guides (for example synchronous reset) rather than the compiler. The 7 raw-only passes are mostly run-to-run chance on borderline problems. 9 of the 10 time-outs were the last 10 problems of the run, where the model server stopped answering the first request: an infrastructure stall, not the loop.\n\nSources: docs/rounds/2026-11-15-raw-vs-harness-heldout.md, trace census of runs/verilog-eval/2026-11-15T13-41-26-591Z-39272");
}

// ---------------------------------------------------------------- 11 Verilog-trained models
{
  const s = slide("Against models trained only for Verilog", "No training needed: a general 4B model plus a harness lands among Verilog-trained 7B models");
  const g = (t) => ({ text: t, options: { bold: true, color: C.blue } });
  table(s, [
    ["Model", "Size", "Trained for Verilog?", "Pass rate"],
    ["RTLCoder", "6.7B", "Yes", "34 to 37%"],
    [g("Gemma 4 E4B, raw (ours)"), "4B", "No", g("42%")],
    ["OriGen", "7B", "Yes", "51%"],
    [g("Gemma 4 E4B + harness (ours)"), "4B", "No", g("55%")],
    ["VeriRL-CodeQwen", "7B", "Yes, with reinforcement", "66%"],
    ["CodeV-R1", "7B", "Yes, with reasoning", "69%"],
  ], { x: 0.6, y: 1.75, w: 12.1, colW: [4.5, 1.5, 3.8, 2.3], rowH: 0.55 });
  note(s, "Ours: 117 held-out problems, one run. Others: published pass@1 on all 156. Different sets and sampling: a rough guide, not a ranking. The harness can wrap those models too.");
  s.addNotes("Published figures: RTLCoder 6.7B 34 to 37% (arXiv 2408.11053, 2408.08927); OriGen 7B 51.2% (arXiv 2510.27617); CodeV-R1 7B 68.6% (arXiv 2505.24183); VeriRL-CodeQwen 7B 66.3% (arXiv 2510.27617). A fair test would run those models through the same scripts.");
}

// ---------------------------------------------------------------- 12 Mistakes
newSection("Inside the traces");
{
  const s = slide("What mistakes the local model makes on its own", "Gemma 4 E4B raw answers, 117 held-out problems: 49 pass, 29 do not compile, 39 compile but behave wrongly");
  s.addChart(pres.charts.BAR, [{ name: "Raw compile errors", labels: ["Assigns a wire inside always", "Syntax error", "Uses an undeclared signal", "Other (driver, size, name)"], values: [12, 10, 4, 3] }],
    { x: 0.5, y: 1.65, w: 6.9, h: 3.4, barDir: "bar", chartColors: [C.red], catAxisOrientation: "maxMin", valAxisHidden: true, valGridLine: { style: "none" }, showLegend: false, dataLabelPosition: "outEnd",
      showTitle: true, title: "Why 29 raw answers did not compile", ...chartBase, valGridLine: { style: "none" } });
  code(s, 0.6, 5.25, 6.7, 1.3, [
    ["always @(a or b) begin", undefined], ["  out_alwaysblock = a & b;   // port is a wire", "bad"], ["end", undefined],
    ["error: out_alwaysblock is not a valid l-value", "bad"],
  ], 12);
  [["Wire vs reg", "The most common slip: an output driven from an always block but never declared reg. The compiler names it exactly."],
   ["Compiles but wrong", "39 answers compile and fail the hidden test: async instead of sync reset, an extra condition, FSM timing. No compiler catches these."],
   ["Says one thing, writes another", "A raw answer commented 'synchronous reset' while coding an asynchronous one (Prob041_dff8r)."]]
    .forEach(([h, b], i) => card(s, 7.75, 1.65 + i * 1.7, 4.95, 1.55, null, h, b, { size: 14 }));
  s.addNotes("Counts from the judge compile logs of the raw run. 7 of the 12 wire-in-always answers, 5 of the 10 syntax errors and 1 of the 4 undeclared-signal answers passed with the harness.\n\nSource: runs/verilog-eval-raw/2026-11-15T13-28-08-222Z-8920/*/judge/compile.log");
}

// ---------------------------------------------------------------- 13 Example 1
{
  const s = slide("Example 1: the compiler and a hint fix a build error", "Prob026_alwaysblock1, held-out. Real Gemma 4 E4B output; replay it with the kit");
  text(s, "Raw model, one answer", { x: 0.6, y: 1.65, w: 4, h: 0.4, fontSize: 18, bold: true }); chip(s, 4.6, 1.67, 1.9, "fail", "COMPILE ERROR");
  text(s, "With harness, draft 2", { x: 6.85, y: 1.65, w: 4, h: 0.4, fontSize: 18, bold: true }); chip(s, 10.8, 1.67, 1.9, "pass", "PASS");
  code(s, 0.6, 2.15, 5.9, 2.75, [
    ["module TopModule (", undefined], ["  input a, input b,", undefined], ["  output out_assign,", undefined], ["  output out_alwaysblock", "bad"], [");", undefined],
    ["  assign out_assign = a & b;", undefined], ["  always @(a or b) begin", undefined], ["    out_alwaysblock = a & b;", "bad"], ["  end", undefined], ["endmodule", undefined]]);
  code(s, 6.85, 2.15, 5.85, 2.75, [
    ["module TopModule (", undefined], ["  input a, input b,", undefined], ["  output out_assign,", undefined], ["  output out_alwaysblock", undefined], [");", undefined],
    ["  assign out_assign = a & b;", undefined], ["  reg out_alwaysblock_reg;", "good"], ["  always @(*) out_alwaysblock_reg = a & b;", "good"],
    ["  assign out_alwaysblock = out_alwaysblock_reg;", "good"], ["endmodule", undefined]]);
  steps(s, 5.25, [["1. Write", "first draft has the same mistake"], ["2. Compile: fails", "\"not a valid l-value\""], ["3. Hint added", "\"only a reg can be assigned in an always block\""], ["4. Rewrite, compile", "0 errors"], ["5. Hidden tests", "0 mismatches in 219 samples"]],
    [C.blue, C.red, C.blue, C.green, C.green]);
  s.addNotes("The harness's own first draft made exactly the same mistake as the raw answer. The difference is not a smarter model but the compile step, the error with its line, and a one-line hint. The whole run took 10.7 s and 8 model calls. Comments trimmed; the always block of draft 2 is shown on one line.\n\nSources: runs/verilog-eval/2026-11-15T13-41-26-591Z-39272/Prob026_alwaysblock1/traces (events 12 to 25); library/errors/compile-not-a-valid-lvalue.json; kit: node bench.mjs replay");
}

// ---------------------------------------------------------------- 14 Example 2
{
  const s = slide("Example 2: a rule fixes a bug the compiler cannot see", "Prob041_dff8r, held-out. Spec: \"8 D flip-flops with active high synchronous reset\"");
  text(s, "Raw model, one answer", { x: 0.6, y: 1.65, w: 4, h: 0.4, fontSize: 18, bold: true }); chip(s, 4.6, 1.67, 1.9, "fail", "WRONG OUTPUT");
  text(s, "With harness, first draft", { x: 6.85, y: 1.65, w: 4, h: 0.4, fontSize: 18, bold: true }); chip(s, 10.8, 1.67, 1.9, "pass", "PASS");
  code(s, 0.6, 2.15, 5.9, 2.9, [
    ["always @(posedge clk or posedge reset)", "bad"], ["begin", undefined], ["  if (reset)", undefined], ["    // Active high synchronous reset", "bad"], ["    q <= 8'b00000000;", undefined], ["  else", undefined], ["    q <= d;", undefined], ["end", undefined]]);
  code(s, 6.85, 2.15, 5.85, 2.9, [
    ["always @(posedge clk) begin", "good"], ["  if (reset)", undefined], ["    // Synchronous reset", undefined], ["    q <= 8'b0;", undefined], ["  else", undefined], ["    q <= d;", undefined], ["end", undefined]]);
  steps(s, 5.35, [["1. Read spec", "\"synchronous reset\""], ["2. Load guide", "reset-and-state, chosen by the model"], ["3. Rule says", "sync reset is sampled only at the clock edge"], ["4. Write, compile", "0 errors"], ["5. Hidden tests", "raw 41 mismatches; harness 0 of 432"]],
    [C.blue, C.blue, C.blue, C.green, C.green]);
  s.addNotes("The raw answer compiles and even says 'synchronous reset' in its comment, but posedge reset in the sensitivity list makes it asynchronous: q clears the moment reset rises instead of at the next clock edge. Only behaviour shows this. This is the case for short domain rules at the right time. Caution: over the whole dev set, automatic guide selection did not give a measurable gain (next section).\n\nSources: runs/verilog-eval-raw/.../Prob041_dff8r; harness trace for Prob041_dff8r; agents/fpga/skills/reset-and-state.md");
}

// ---------------------------------------------------------------- 15 Example 3
{
  const s = slide("Example 3: what the harness cannot catch yet", "Prob080_timer, dev. Spec: \"tc indicates whether the internal counter has reached 0\"");
  text(s, "With harness", { x: 0.6, y: 1.65, w: 4, h: 0.4, fontSize: 18, bold: true }); chip(s, 4.6, 1.67, 1.9, "fail", "WRONG OUTPUT");
  text(s, "Raw model, one answer", { x: 6.85, y: 1.65, w: 4, h: 0.4, fontSize: 18, bold: true }); chip(s, 10.8, 1.67, 1.9, "pass", "PASS");
  code(s, 0.6, 2.15, 5.9, 2.9, [
    ["reg [9:0] counter;", undefined], ["assign tc = (~load) && (counter == 10'd0);", "bad"], ["always @(posedge clk) begin", undefined], ["  if (load) counter <= data;", undefined],
    ["  else if (counter == 10'd0) counter <= 10'd0;", undefined], ["  else counter <= counter - 1'b1;", undefined], ["end", undefined]]);
  code(s, 6.85, 2.15, 5.85, 2.9, [
    ["reg [9:0] counter;", undefined], ["always @(posedge clk) begin", undefined], ["  if (load) counter <= data;", undefined], ["  else if (counter != 10'd0)", undefined],
    ["    counter <= counter - 1;", undefined], ["end", undefined], ["always @(*) tc = (counter == 10'd0);", "good"]]);
  steps(s, 5.35, [["Compiles", "0 errors, no hint fires"], ["Looks plausible", "the extra ~load is not in the spec"], ["No behaviour check", "spec-only task, no testbench given"], ["Hidden tests", "tc wrong while load is high"], ["Next step", "a check that simulates the design"]],
    [C.green, C.amber, C.amber, C.red, C.blue]);
  s.addNotes("Wrong logic that compiles is now the largest group of harness failures (41 of 117 held-out). The compiler is silent, and the model's own testbenches are unreliable. The next step is a behaviour check that does not depend on the model writing a correct testbench. In earlier runs this problem passed 3 of 3 with the harness, so part of this is run-to-run chance. Only module bodies shown.");
}

// ---------------------------------------------------------------- 16 Limits of the local model
{
  const s = slide("Where the local model is the limit", "Gemma 4 E4B harness run, 117 held-out problems: 655 tool calls, about 1 in 4 wasted");
  s.addChart(pres.charts.BAR, [{ name: "Wasted calls", labels: ["Wrote a testbench it was told not to", "Asked for a skill called \"none\"", "Simulated a testbench that does not exist", "Compiled a file it had not written yet", "Called a tool that does not exist"], values: [90, 32, 21, 5, 3] }],
    { x: 0.5, y: 1.6, w: 7.3, h: 3.6, barDir: "bar", chartColors: [C.amber], catAxisOrientation: "maxMin", valAxisHidden: true, showLegend: false, dataLabelPosition: "outEnd",
      showTitle: true, title: "151 of 655 tool calls refused or failed", ...chartBase, valGridLine: { style: "none" }, catAxisLabelFontSize: 12 });
  [["Ignores instructions", "In 83 of 117 problems it tried to write a testbench although the prompt says not to. The harness blocks it, but each try costs a model reply."],
   ["Reads words literally", "The prompt says \"Load none for plain logic\". 32 times it asked for a skill named \"none\". This is a harness wording bug, still open."],
   ["Cannot see logic bugs", "41 final designs compile and are wrong. Given a failing test line, the 12B model rewrote blindly until time ran out."]]
    .forEach(([h, b], i) => card(s, 8.15, 1.6 + i * 1.72, 4.55, 1.58, null, h, b, { size: 13 }));
  text(s, [
    { text: "Also: ", options: { bold: true } },
    { text: "9 of 10 time-outs never got a first reply (server stall at the end of the run). The 12B model sometimes reasons inside one reply for minutes. On one GPU every extra reply is ~10 s." },
  ], { x: 0.6, y: 5.45, w: 7.2, h: 1.2, fontSize: 14 });
  s.addNotes("Counts are tool calls in the main agent traces of the held-out harness run: read_file 111, write_file 168, compile 173 (45 failed compiles, 28 problems fixed a failed compile), use_skill 79, tb_skeleton 89 + tb_checks 1 (all refused), run_sim 22, ask_agent 9, invalid 3. Wasted = refused testbench calls 90, use_skill 'none' 32, run_sim on a missing file 21, compile of a missing file 5, nonexistent tool 3. A failed compile is not counted as wasted: it is the loop working.\n\nSources: trace census of runs/verilog-eval/2026-11-15T13-41-26-591Z-39272/*/traces; docs/rounds/2026-11-23-autoresearch.md (12B)");
}

// ---------------------------------------------------------------- 17 What helped
newSection("What helped");
{
  const s = slide("What made the difference", "Measured changes, Gemma 4 E4B unless noted. A gain under 3 of 39 is within run-to-run noise");
  const k = (kind) => ({ text: CHIP[kind][1], options: { bold: true, color: CHIP[kind][0], align: "center" } });
  table(s, [
    ["Change", "Why it helps a small model", "Measured effect", "Verdict"],
    ["Compile after every edit + one-line hint", "It sees the exact error and the likely cause", "Builds that fail: 29 to 2 (held-out)", k("helped")],
    ["Short Verilog rules in the prompt", "Prevents the common slips before they happen", "8 raw compile failures right on the first write", k("helped")],
    ["Model may not write its own testbench", "Small models write wrong expected values, then 'fix' good code", "19 to 24 of 39; 115 s to 18 s per problem", k("helped")],
    ["Port check against the spec", "Catches renamed or missing ports before the judge", "24 to 25 of 39", k("noise")],
    ["Short guides on demand (skills)", "The right rule at the right time, e.g. sync reset", "25 to 26; auto-picked 25.0 vs 24.0 (3 runs)", k("noise")],
    ["Small context, simple tool format", "Fewer broken tool calls, less distraction", "Own FPGA tasks: 0 of 16 to 6 of 6", k("helped")],
  ], { x: 0.6, y: 1.6, w: 12.1, colW: [3.3, 3.9, 3.3, 1.6], rowH: 0.7, fontSize: 13 });
  note(s, "Skills help in single traces (Example 2) but not measurably on the whole dev set. The compiler loop and the rules carry most of the gain.");
  s.addNotes("Dev measurements are one run per change (rounds 2026-11-14 to 11-16) except where noted. Skill auto-selection: experiment C, 2026-11-17, 3 runs each (22, 28, 25 vs baseline about 24). The 0 of 16 to 6 of 6 compares a general agent on the old FPGA set with the harness on our own 3 FPGA tasks, 2 runs each: different sets, so a direction, not a ratio.\n\nSources: docs/rounds/2026-11-17-experiments.md; old deck slide 17");
}

// ---------------------------------------------------------------- 17b Tools / skills / RAG verdict
{
  const s = slide("Tools, skills and RAG: did each one help?", "Gemma 4 E4B on VerilogEval. Verdicts come from measured runs, not single examples");
  const cols = [
    ["Tools", "compiler + hints", "helped", "29 → 2", "answers that do not compile, raw vs harness (117 problems)", C.green,
      ["Worked: 28 problems failed a compile inside the loop and recovered.", "Failed: 151 of 655 tool calls wasted (testbenches it was told not to write, files that do not exist).", "Failed: 41 designs compile but are wrong. A compiler cannot see logic."]],
    ["Skills", "short guides loaded on demand", "noise", "18 → 19", "problems solved, raw vs harness, on the 47 problems where a skill was loaded: only 1 more", C.amber,
      ["Worked once: the reset guide fixed Prob041 (sync vs async reset).", "Controlled test: auto-picked skills 25.0 vs 24.0 of 39, inside noise (±3).", "Failed: 32 calls asked for a skill named \"none\"; plan-first guide 22.3 (worse)."]],
    ["RAG", "retrieval of documents (AMD Ross)", "open", "—", "no measured run yet", C.soft,
      ["A fair 2×2 test is designed: OpenCode and Agent Bench, each with and without Ross.", "VerilogEval specs are self-contained, so RAG has little to retrieve there.", "Where it should matter: vendor docs, IP and Vivado versions on real projects."]],
  ];
  cols.forEach(([h, sub, kind, big, bigSub, color, bullets], i) => {
    const x = 0.6 + i * 4.1, w = 3.9;
    s.addShape(pres.shapes.RECTANGLE, { x, y: 1.6, w, h: 5.1, fill: { color: C.card }, line: { color: C.card } });
    text(s, h, { x: x + 0.25, y: 1.75, w: 2.0, h: 0.45, fontSize: 22, bold: true });
    chip(s, x + w - 1.85, 1.8, 1.6, kind);
    text(s, sub, { x: x + 0.25, y: 2.2, w: w - 0.5, h: 0.3, fontSize: 13, color: C.muted });
    text(s, big, { x: x + 0.25, y: 2.6, w: w - 0.5, h: 0.8, fontSize: 44, bold: true, color });
    text(s, bigSub, { x: x + 0.25, y: 3.4, w: w - 0.5, h: 0.6, fontSize: 12, color: C.muted });
    text(s, bullets.map((b, j) => ({ text: b, options: { bullet: true, breakLine: j < bullets.length - 1 } })), { x: x + 0.25, y: 4.1, w: w - 0.5, h: 2.5, fontSize: 13, paraSpaceAfter: 5 });
  });
  s.addNotes("Tools: compile failures 29 (raw) to 2 (harness) on held-out; in 28 problems a failed compile was followed by a successful one in the same run. Wasted calls: 90 refused testbench calls, 32 use_skill 'none', 21 run_sim on a missing file, 5 compile of a missing file, 3 nonexistent tools. Removing the model's own testbench (a tool) took dev from 19 to 24 of 39.\nSkills: held-out trace census; experiment C 2026-11-17 (3 runs each); plan-first experiment E 22.3. Skills did cut median time to about 17 s in experiment C.\nRAG: docs/plan-ross-fair-test.md; no results recorded yet, so no claim either way.\n\nSources: docs/rounds/2026-11-15-raw-vs-harness-heldout.md; docs/rounds/2026-11-17-experiments.md; held-out trace census");
}

// ---------------------------------------------------------------- 17c Skill chart
{
  const s = slide("The gain came from problems where no skill was used", "Gemma 4 E4B, 117 held-out problems, grouped by what the model did with the skill tool");
  const labels = ["Loaded a real skill\n(47 problems)", "Asked for skill \"none\"\n(32 problems)", "Made no skill call\n(38 problems)"];
  s.addChart(pres.charts.BAR, [
    { name: "Raw, one answer", labels, values: [18, 18, 13] },
    { name: "With harness", labels, values: [19, 26, 19] },
  ], { x: 0.5, y: 1.6, w: 7.6, h: 5.1, barDir: "col", barGrouping: "clustered", barGapWidthPct: 60, chartColors: ["A5A5A5", C.blue],
    valAxisMinVal: 0, valAxisMaxVal: 30, valAxisMajorUnit: 10, showLegend: true, legendPos: "t", dataLabelPosition: "outEnd", ...chartBase });
  text(s, "Problems solved, raw → harness", { x: 8.6, y: 1.65, w: 4.1, h: 0.35, fontSize: 15, bold: true });
  stat(s, 8.6, 2.1, 4.1, "18 → 19", "When the model loaded a skill (47 problems): only 1 more solved", C.amber);
  stat(s, 8.6, 3.55, 4.1, "31 → 45", "When it did not (70 problems): 14 more solved, by the compiler, hints and rules", C.green);
  text(s, "Caution: problems that load a skill are the harder clocked ones, so this is a correlation. The controlled on/off test agrees: no clear skill gain.", { x: 8.6, y: 5.15, w: 4.1, h: 1.5, fontSize: 13, italic: true, color: C.muted });
  s.addNotes("Grouping by the main agent's use_skill results in each held-out trace. Loaded a real skill: reset-and-state 43 calls, bus-registers 3, fixed-point 1. 'none' is not a skill: the prompt says 'Load none for plain combinational logic' and the model took it literally, so those are combinational problems where the rules and compiler mattered. Next: reword that prompt line and test skills on real project tasks where guides carry knowledge the model lacks.\n\nSource: trace census of runs/verilog-eval/2026-11-15T13-41-26-591Z-39272");
}

// ---------------------------------------------------------------- 19b Hints vs skills
{
  const s = slide("Hints vs skills: what reaches a small model best", "Four ways the harness gives the model knowledge, from before it writes to after it fails (Gemma 4 E4B)");
  // timeline
  s.addShape(pres.shapes.LINE, { x: 0.6, y: 2.0, w: 12.1, h: 0, line: { color: C.soft, width: 2, endArrowType: "triangle" } });
  text(s, "before the model writes", { x: 0.6, y: 1.65, w: 4, h: 0.3, fontSize: 12, color: C.muted });
  text(s, "after a failed check", { x: 8.7, y: 1.65, w: 4, h: 0.3, fontSize: 12, color: C.muted, align: "right" });
  const cols = [
    ["Rules, always in prompt", "7 short lines, every task", "helped", "8", "raw compile failures were right on the first harness draft", C.green,
      "Short, always there, no choice needed."],
    ["Skills, preloaded", "harness picks guides from spec keywords", "noise", "25.0 vs 24.0", "of 39 dev problems (3 runs each); about half the time per problem", C.amber,
      "Same score, fewer replies than on demand."],
    ["Skills, on demand", "model sees a menu and asks for a guide", "noise", "18 → 19", "solved on the 47 problems where it loaded one; 32 asks for a skill \"none\"", C.amber,
      "The model must choose; small models choose badly, and each ask costs a reply."],
    ["Hints, after an error", "one line next to the exact compiler error", "helped", "5", "held-out problems failed to compile, got the hint, then passed", C.green,
      "Arrives at the moment of the mistake, about that mistake."],
  ];
  cols.forEach(([h, sub, kind, big, bigSub, color, why], i) => {
    const x = 0.6 + i * 3.075, w = 2.9;
    s.addShape(pres.shapes.OVAL, { x: x + w / 2 - 0.09, y: 1.91, w: 0.18, h: 0.18, fill: { color }, line: { color } });
    s.addShape(pres.shapes.RECTANGLE, { x, y: 2.25, w, h: 4.15, fill: { color: C.card }, line: { color: C.card } });
    text(s, h, { x: x + 0.2, y: 2.4, w: w - 0.4, h: 0.4, fontSize: 17, bold: true });
    text(s, sub, { x: x + 0.2, y: 2.82, w: w - 0.4, h: 0.5, fontSize: 12, color: C.muted });
    chip(s, x + 0.2, 3.4, 1.75, kind);
    text(s, big, { x: x + 0.2, y: 3.9, w: w - 0.4, h: 0.65, fontSize: big.length > 6 ? 30 : 36, bold: true, color });
    text(s, bigSub, { x: x + 0.2, y: 4.6, w: w - 0.4, h: 0.85, fontSize: 12, color: C.muted });
    text(s, why, { x: x + 0.2, y: 5.5, w: w - 0.4, h: 0.8, fontSize: 13, italic: true });
  });
  note(s, "Takeaway: a small model uses knowledge best when it is short and arrives exactly when needed. Choosing a guide is itself a task it does badly. Try --skills auto and --skills ondemand on larger models with the kit.");
  s.addNotes("A hint is a skill delivered at the moment of failure: one line, triggered by the compiler message, about the mistake just made. Skills are longer guides given up front, either preloaded by the harness or requested by the model.\nRules: 8 of the 13 raw compile errors that became passes were right on the first draft. Preloaded: experiment C, 2026-11-17, runs 22, 28, 25 vs baseline about 24; median about 17 s. On demand: held-out run, use_skill calls by the model; 32 of 79 calls asked for 'none' because the prompt says 'Load none for plain logic'. Hints: 5 problems with a failed compile followed by a pass in the same run.\nKit: --skills auto (preloaded) and --skills ondemand; hints in harness/hints.mjs.\n\nSources: docs/rounds/2026-11-17-experiments.md; held-out trace census");
}

// ---------------------------------------------------------------- 18 What didn't
{
  const s = slide("What we tried that did not help", "Kept only if it beats the baseline by 3 or more of 39; identical runs differ by up to 5");
  s.addChart(pres.charts.BAR, [{ name: "Passes of 39", labels: ["Harness baseline (mean of 2)", "+ cold testbench by stronger AI", "+ reply length cap", "+ agent and 2 drafts cross-check", "+ 5 drafts, vote by simulation", "+ 5 drafts, model judges ties", "Raw, one answer"], values: [28.5, 27, 25, 24, 23, 22, 21] }],
    { x: 0.5, y: 1.6, w: 6.6, h: 4.3, barDir: "bar", chartColors: [C.blue, "A5A5A5", "A5A5A5", "A5A5A5", "A5A5A5", "A5A5A5", "D9D9D9"], catAxisOrientation: "maxMin",
      valAxisMinVal: 0, valAxisMaxVal: 32, valAxisHidden: true, showLegend: false, dataLabelPosition: "outEnd", showTitle: true, title: "Gemma 4 12B, dev 39", ...chartBase, dataLabelFormatCode: "General", valGridLine: { style: "none" }, catAxisLabelFontSize: 12 });
  const k = (kind, t) => ({ text: t || CHIP[kind][1], options: { bold: true, color: CHIP[kind][0] } });
  table(s, [
    ["Idea (Gemma 4 E4B, 3 runs)", "Mean of 39", "Verdict"],
    ["Review step before done", "24.0", k("noise")],
    ["Plan first, then code", "22.3", k("hurt")],
    ["Model-written reference, compare", "25.7", k("noise")],
    ["Retrieval of documents (RAG)", "—", k("open")],
  ], { x: 7.5, y: 1.65, w: 5.2, colW: [2.55, 0.95, 1.7], rowH: 0.45, fontSize: 13 });
  text(s, [
    { text: "Why", options: { bold: true, breakLine: true } },
    { text: "Every extra draft is a full model reply; one GPU answers one request at a time, so drafts queue and time out (median 143 s vs 57 s).", options: { bullet: true, breakLine: true } },
    { text: "All time is model time: 62.5 of 62.9 s per passing problem.", options: { bullet: true, breakLine: true } },
    { text: "A good testbench found bugs (wrong logic 7 to 1) but the model could not use a failing line: time-outs 4 to 11.", options: { bullet: true } },
  ], { x: 7.5, y: 4.3, w: 5.2, h: 2.5, fontSize: 13, paraSpaceAfter: 3 });
  s.addNotes("12B series 2026-11-22/23, one run each except the baseline (28, 29). E4B series 2026-11-17, 3 runs each, baseline about 24. RAG: the AMD Ross retrieval test is designed (docs/plan-ross-fair-test.md) but not yet measured on VerilogEval or project tasks, so we make no claim either way. Literature (VRank) reports voting gains for open models, but those runs had parallel capacity we do not.\n\nSources: docs/rounds/2026-11-23-autoresearch.md; docs/rounds/2026-11-17-experiments.md");
}

// ---------------------------------------------------------------- 19 Measure fix measure
{
  const s = slide("Measure, fix, measure again", "Each point is one full run of the 39 dev problems after one change (Gemma 4 E4B)");
  s.addChart(pres.charts.LINE, [{ name: "Dev passes", labels: ["Start", "Design first", "No own testbench", "Port check", "State machine guide", "Register check"], values: [22, 19, 24, 25, 26, 27] }],
    { x: 0.5, y: 1.6, w: 7.6, h: 4.9, chartColors: [C.blue], lineSize: 3, lineDataSymbol: "circle", lineDataSymbolSize: 9, valAxisMinVal: 15, valAxisMaxVal: 30, valAxisMajorUnit: 5,
      showLegend: false, dataLabelPosition: "t", ...chartBase });
  stat(s, 8.6, 1.8, 4.1, "115 s → 18 s", "median time per problem over the same steps");
  [["Biggest single win", "Stop the model writing its own testbench."], ["A step that hurt", "Blocking a warning that also fires on correct code: measured, found, changed."], ["Noise", "Rerunning the last version 5 times gave 22 to 25."]]
    .forEach(([h, b], i) => { text(s, h, { x: 8.6, y: 3.45 + i * 1.05, w: 4.1, h: 0.35, fontSize: 16, bold: true }); text(s, b, { x: 8.6, y: 3.8 + i * 1.05, w: 4.1, h: 0.6, fontSize: 14, color: C.muted }); });
  s.addNotes("The loop is always the same: measure, read the failed traces, make a general fix that would help any design of that kind, measure again. A fix that would only help one problem is not made.");
}

// ---------------------------------------------------------------- 20 Traces -> code
{
  const s = slide("From traces to code changes", "Human in the loop: each fix started from a repeated failure in the traces");
  const g = t => ({ text: t, options: { fontFace: MONO, fontSize: 11, color: C.blue } });
  table(s, [
    ["The trace showed", "What we changed", "Commit / file", "Result"],
    ["Model copied the context-trim placeholder as a file's whole content", "write_file refuses the placeholder text", g("src/tools/write_file.ts"), "Bug cannot recur (test)"],
    ["36 of 74 calls asked for tools the run did not have", "Instructions built only from the tools the run has", g("21f37a3  src/agent.ts"), "Invalid calls 36/74 → 4/48"],
    ["Some edit paths skipped the compile", "One compile-after-edit rule for app, CLI and evaluator", g("fa92b58  compile_settings.ts"), "Errors reach the next request"],
    ["Same refused edit repeated until time-out", "Check HDL before saving; stop identical refused calls", g("32f1b2f  src/guard.ts"), "Fewer requests per task"],
    ["Missing simulation model made a valid IBUFDS look broken; the model deleted the clock buffer", "Compile with project files and public models; reject repairs that remove a primitive", g("e2c5a60, 1be05d7"), "Board result pending"],
    ["32 calls to a skill named \"none\"", "Not fixed yet: reword the prompt line", g("agents/fpga/prompt.md"), { text: "Open", options: { color: C.amber, bold: true } }],
  ], { x: 0.6, y: 1.6, w: 12.1, colW: [3.8, 3.7, 2.6, 2.0], rowH: 0.66, fontSize: 13 });
  note(s, "Fixes are general rules for any design, not answers to a benchmark problem. Solve-rate effect of the December fixes: 9/12 before, 8/12 after on 12 trials: no gain established yet.");
  s.addNotes("The December fixes (H1 to H3, R1) were measured on 4 development tasks with 3 repeats: fewer invalid calls and requests, no established solve-rate change. The IBUFDS case is from a board-development run: 93 of 115 automatic compile results reported an unknown IBUFDS primitive because the simulation library was incomplete.\n\nSources: docs/HARNESS-IMPROVEMENT-PLAN.md evidence log (Dec 9 to 10); docs/rounds/2026-11-17-experiments.md; git log");
}

// ---------------------------------------------------------------- 21 Hint / overfitting
{
  const s = slide("What a hint is, and why this is not overfitting");
  text(s, "A hint", { x: 0.6, y: 1.5, w: 5.9, h: 0.45, fontSize: 20, bold: true });
  code(s, 0.6, 2.05, 5.9, 1.0, [["error: motor is not a valid l-value", "bad"], ["Hint: only a reg can be assigned in an always block", "good"]], 13);
  text(s, [
    { text: "The compiler says what went wrong; the hint says why, like a teacher's note beside a wrong answer.", options: { bullet: true, breakLine: true } },
    { text: "Small models often cannot find the cause alone; with the hint they usually fix it in one try.", options: { bullet: true, breakLine: true } },
    { text: "Hints live in a library of error rules (library/errors/), each matched by the compiler message.", options: { bullet: true } },
  ], { x: 0.6, y: 3.3, w: 5.9, h: 3.0, fontSize: 15, paraSpaceAfter: 6 });
  text(s, "Is it overfitting?", { x: 6.95, y: 1.5, w: 5.7, h: 0.45, fontSize: 20, bold: true });
  [["Overfitting", "Memorising last year's exam: high score on it, fails a new one."], ["Hints are language rules", "True for every design. No problem names, no answers."], ["Tested on unseen questions", "117 held-out problems nobody studied: 42% to 55%, failed builds 29 to 2."]]
    .forEach(([h, b], i) => card(s, 6.95, 2.05 + i * 1.5, 5.75, 1.35, null, h, b, { size: 14 }));
  s.addNotes("Hints were written after studying dev failures, but they state general Verilog rules. The held-out set was never read or tuned on, and the gain carried over.");
}

// ---------------------------------------------------------------- 22 Scope
newSection("Scope and next steps");
{
  const s = slide("This is a research experiment", "What the results do and do not show");
  [["What was tested", "VerilogEval spec-to-RTL: small, single-module problems. Gemma 4 E4B (held-out and dev), Gemma 4 12B (dev only), one server model (all 156, one run). Mostly one run per arm.", C.blue],
   ["Limitations", "Run-to-run noise is up to 5 of 39. The harness costs time (median 3.7 s to 18.3 s). Logic that compiles but is wrong is still the largest failure group. Skills, hints and rules were changed together, so their shares are estimated, not isolated.", C.amber],
   ["Not yet shown", "Real multi-file FPGA projects, timing closure and board behaviour. Retrieval (RAG). Held-out runs for 12B and the .126/.187 models. Results on other model families.", C.red]]
    .forEach(([h, b, color], i) => {
      const x = 0.6 + i * 4.1;
      s.addShape(pres.shapes.RECTANGLE, { x, y: 1.75, w: 3.9, h: 3.9, fill: { color: C.card }, line: { color: C.card } });
      circle(s, x + 0.2, 1.95, ["i", "!", "?"][i], color);
      text(s, h, { x: x + 0.8, y: 1.95, w: 2.9, h: 0.42, fontSize: 18, bold: true, valign: "middle" });
      text(s, b, { x: x + 0.25, y: 2.65, w: 3.4, h: 2.9, fontSize: 16 });
    });
  note(s, "The claim is narrow: on these benchmarks, the same local model passes more problems when a harness checks its work. It is not a claim about production FPGA readiness.");
  s.addNotes("Frame the headline as evidence from a few models and one benchmark. The 12B runs were on development problems the harness was tuned on, so that gap may be optimistic. The server-model run is a single run of all 156 problems. A simulation pass shows the supplied tests pass; synthesis, timing and board checks are separate.\n\nSources: docs/rounds/2026-11-15-raw-vs-harness-heldout.md; 2026-11-23-autoresearch.md; 2026-12-04-verilog-compare-full.md; docs/HARNESS-IMPROVEMENT-PLAN.md");
}

// ---------------------------------------------------------------- 23 Next
{
  const s = slide("What comes next");
  [["Same test, more models", "Run raw vs harness on the .126 and .187 server models, held-out split, 3 repeats each. Fill in the comparison table."],
   ["One change at a time", "Switch rules, hints, skills and retrieval (RAG) on and off separately to measure each one's share."],
   ["Catch wrong logic", "A behaviour check for clocked designs that does not rely on a model-written testbench; show the waveform at the first failure."],
   ["Fix what the traces show", "Reword the 'Load none' line; stop testbench attempts earlier; cap runaway replies."],
   ["Real FPGA projects", "Multi-file projects with compile, simulation and timing checks, then board tests."],
   ["Cost per solved problem", "Report time and model calls with every score so speed and accuracy are traded openly."]]
    .forEach(([h, b], i) => card(s, 0.6 + (i % 3) * 4.1, 1.5 + Math.floor(i / 3) * 2.7, 3.9, 2.5, i + 1, h, b));
  s.addNotes("The main open question is how much of today's limit is the small model itself. Running the same commands on the larger server models answers that directly.\n\nSources: docs/HARNESS-IMPROVEMENT-PLAN.md; docs/plan-ross-fair-test.md");
}

// ---------------------------------------------------------------- 24 Kit
{
  const s = slide("Try it yourself: shareable-harness-v1", "A small folder: Node.js + Icarus Verilog, no app, no install step");
  code(s, 0.6, 1.65, 6.4, 5.0, [
    ["# replay real Gemma answers, no server needed", undefined], ["node bench.mjs replay", "good"], ["", undefined],
    ["# pick a model on a team server", undefined], ["node bench.mjs models  --server 187", "good"], ["", undefined],
    ["# raw only, harness only, or both", undefined], ["node bench.mjs raw     --server 187 --model ID", "good"], ["node bench.mjs harness --server 187 --model ID", "good"],
    ["node bench.mjs compare --server 187 --model ID", "good"], ["", undefined],
    ["# with skills, or on the Pi agent like Agent Bench", undefined], ["node bench.mjs harness <same flags> --skills auto", "good"], ["npm install   # once, for Pi", "good"], ["node bench.mjs harness <same flags> --engine pi", "good"], ["", undefined],
    ["# full VerilogEval, held-out split", undefined], ["node bench.mjs compare --server 126 --model ID \\", "good"], ["  --verilogeval ../verilog-eval --split heldout", "good"]], 13);
  text(s, "What is inside", { x: 7.4, y: 1.55, w: 5.3, h: 0.4, fontSize: 18, bold: true });
  table(s, [
    ["File", "What it does"],
    [{ text: "harness/loop.mjs", options: { fontFace: MONO, fontSize: 12 } }, "draft, check, hint, revise, judge"],
    [{ text: "harness/prompts.mjs", options: { fontFace: MONO, fontSize: 12 } }, "raw prompt and Verilog rules"],
    [{ text: "harness/hints.mjs", options: { fontFace: MONO, fontSize: 12 } }, "compiler error → hint"],
    [{ text: "harness/icarus.mjs", options: { fontFace: MONO, fontSize: 12 } }, "compile, simulate, judge"],
    [{ text: "harness/pi.mjs", options: { fontFace: MONO, fontSize: 12 } }, "--engine pi: Pi agent loop"],
    [{ text: "skills/", options: { fontFace: MONO, fontSize: 12 } }, "guides: --skills auto | ondemand"],
    [{ text: "recorded/", options: { fontFace: MONO, fontSize: 12 } }, "6 real held-out runs"],
    [{ text: "tasks/", options: { fontFace: MONO, fontSize: 12 } }, "2 demo tasks with hidden judges"],
  ], { x: 7.4, y: 2.0, w: 5.3, colW: [2.3, 3.0], rowH: 0.38, fontSize: 13 });
  text(s, "Replay: raw 1/6, harness 5/6. The default loop needs no install. To run it on Pi like Agent Bench: npm install, then add ‑‑engine pi (see PI.md).", { x: 7.4, y: 5.85, w: 5.3, h: 0.85, fontSize: 14, color: C.muted });
  note(s, "Set HARNESS_SERVER_126 or HARNESS_SERVER_187 to the server's /v1 URL first. Live runs produce new measurements; the deck's numbers come from the full Agent Bench harness, which runs on Pi.");
  s.addNotes("The kit is a small, readable version of the Agent Bench loop: VerilogEval's own prompt for raw; the same prompt plus Verilog rules, compile after every draft, the built-in hint rules and up to 3 drafts for the harness; the same hidden judge for both. Replay plays back the real raw reply and the real harness drafts from the 2026-11-15 held-out run and re-checks them with Icarus now. Open runs/<run>/<task>/repeat-1/harness/trace.jsonl to walk through a case.\n\nSource: shareable-harness-v1/README.md");
}
// ---------------------------------------------------------------- 27b Python harness
{
  const s = slide("Build your own: a basic harness in one Python file", "python/basic_harness.py: about 300 lines, Python 3.9+, standard library only. Read it top to bottom.");
  const m = t => ({ text: t, options: { fontFace: MONO, fontSize: 12 } });
  const v = (t, color) => ({ text: t, options: { color, bold: true, fontSize: 13 } });
  table(s, [
    ["Part", "In the file", "Add your own", "Measured on Gemma 4 E4B"],
    ["1  Model", m("chat()"), "change one function for another provider", v("—", C.soft)],
    ["2  Tools", m("simulate(), EXTRA_TOOLS"), "a Python function (code, dir) → ok, log", v("helped; tools the model called itself: 151 of 655 calls wasted", C.green)],
    ["3  Hints", m("HINTS"), "one (regex, one-line fix) pair", v("helped: 5 compile failures fixed", C.green)],
    ["4  Skills", m("load_skills(), skill_menu()"), "a .md file in skills/ (preloaded or on demand)", v("no clear gain", C.amber)],
    ["5  RAG", m("build_index(), retrieve()"), "--rag <folder of .md / .txt>", v("not measured yet", C.soft)],
    ["6  Rules", m("RULES"), "one short line per common mistake", v("helped: 8 right on draft 1", C.green)],
    ["7  Loop", m("solve()"), "drafts, what is fed back, the judge", v("compile errors 29 → 2", C.green)],
  ], { x: 0.6, y: 1.6, w: 12.1, colW: [1.3, 3.0, 3.9, 3.9], rowH: 0.44, fontSize: 13 });
  code(s, 0.6, 5.45, 7.4, 1.05, [
    ["python basic_harness.py compare --server 187 --model ID", "good"],
    ["python basic_harness.py harness <same flags> --skills ondemand", "good"],
    ["python basic_harness.py harness <same flags> --rag ../skills", "good"]], 13);
  text(s, "Same loop as the Node kit, kept small for learning. Its judge gives the same result on the recorded answers: raw 1/6, harness 5/6.", { x: 8.3, y: 5.45, w: 4.4, h: 1.05, fontSize: 14, color: C.muted, valign: "middle" });
  note(s, "Guide: shareable-harness-v1/python/README.md walks through each part. Use the Node kit (bench.mjs) for numbers you report: it repeats runs and saves full traces.");
  s.addNotes("The Python file is for people who want to see how a harness is built, or to try an idea quickly. Each numbered section in the file is one row of this table. Tools are run by the harness, not chosen by the model, because model-chosen tool calls were often wasted. RAG uses simple TF-IDF paragraph retrieval; replace build_index and retrieve for embeddings or AMD document search. Five unit tests run without a model server.\n\nSource: shareable-harness-v1/python/README.md; held-out trace census; docs/rounds/2026-11-17-experiments.md");
}


pres.writeFile({ fileName: out }).then(f => console.log("wrote", f));
