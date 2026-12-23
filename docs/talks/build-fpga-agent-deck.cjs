// Builds the teaching deck "Build your own FPGA agent" from the standalone fpga-agent/ folder
// and its extended sample in examples/fpga-agent-extended/.
// Run from the repo root: node docs/talks/build-fpga-agent-deck.cjs [out.pptx]
// Needs pptxgenjs (NODE_PATH pointing at a folder that has it). APPLY_THEME may name the
// pptx skill's apply_theme.js to write the theme colours into the file.
const fs = require("fs");
const path = require("path");
const pptxgen = require("pptxgenjs");

const ROOT = path.resolve(__dirname, "..", "..");
const out = path.resolve(process.argv[2] || path.join(__dirname, "fpga-agent-guide.pptx"));
// Excerpts come from the real files so the slides cannot drift from the code.
const file = (name) => fs.readFileSync(path.join(ROOT, "fpga-agent", name), "utf8").replace(/\r/g, "").split("\n");
const lines = (name, from, to) => file(name).slice(from - 1, to).join("\n");
const ext = (name) => file(path.join("..", "examples", "fpga-agent-extended", name));
// A block from the first line containing `first`, `count` lines long, with the common indent removed.
const block = (name, first, count) => {
  const all = ext(name);
  const at = all.findIndex((l) => l.includes(first));
  if (at < 0) throw new Error(`${first} is not in ${name}`);
  const part = all.slice(at, at + count);
  const cut = Math.min(...part.filter((l) => l.trim()).map((l) => l.length - l.trimStart().length));
  return part.map((l) => l.slice(cut)).join("\n");
};

const THEME = {
  name: "FPGA agent", headFontFace: "Calibri", bodyFontFace: "Calibri",
  colors: { dk1: "1B1F24", lt1: "FFFFFF", dk2: "0F3B45", lt2: "EEF3F4", accent1: "0E7C86", accent2: "A85D00",
    accent3: "2E7D4F", accent4: "B3362C", accent5: "55656D", accent6: "6C4F8C", hlink: "0E7C86", folHlink: "6C4F8C" },
};
const MONO = "Courier New";

const pres = new pptxgen();
pres.layout = "LAYOUT_WIDE"; // 13.33 x 7.5
pres.title = "Build your own FPGA agent";
pres.theme = { headFontFace: THEME.headFontFace, bodyFontFace: THEME.bodyFontFace };
const C = pres.SchemeColor;

const ph = (name, type, x, y, w, h, extra) => ({ placeholder: { options: { name, type, x, y, w, h, margin: 0, ...extra }, text: "" } });
pres.defineSlideMaster({
  title: "COVER", background: { color: THEME.colors.dk2 },
  objects: [
    ph("title", "title", 0.9, 2.0, 11.5, 1.2, { fontSize: 48, bold: true, color: C.background1, align: "left", valign: "bottom" }),
    ph("sub", "body", 0.9, 3.5, 11.5, 1.0, { fontSize: 22, color: C.background2, align: "left", valign: "top" }),
  ],
});
pres.defineSlideMaster({
  title: "CONTENT", background: { color: THEME.colors.lt1 },
  objects: [
    ph("title", "title", 0.6, 0.35, 12.1, 0.75, { fontSize: 34, bold: true, color: C.text2, align: "left", valign: "middle" }),
    ph("sub", "body", 0.6, 1.17, 12.1, 0.4, { fontSize: 17, color: C.accent5, align: "left", valign: "middle" }),
  ],
  slideNumber: { x: 12.3, y: 7.0, w: 0.6, h: 0.3, fontSize: 11, color: C.accent5, align: "right" },
});

let section = "";
const sec = (title) => { section = title; pres.addSection({ title }); };
function slide(title, sub, notes) {
  const s = pres.addSlide({ masterName: "CONTENT", sectionTitle: section });
  s.addText(title, { placeholder: "title" });
  s.addText(sub, { placeholder: "sub" });
  if (notes) s.addNotes(notes);
  return s;
}

const text = (s, t, x, y, w, h, o = {}) =>
  s.addText(t, { x, y, w, h, fontSize: 16, color: C.text1, margin: 0, valign: "top", align: "left", isTextBox: true, ...o });
const box = (s, x, y, w, h, color = C.background2) =>
  s.addShape(pres.ShapeType.roundRect, { x, y, w, h, fill: { color }, line: { type: "none" }, rectRadius: 0.08 });
function code(s, body, x, y, w, h, size = 14) {
  box(s, x, y, w, h);
  text(s, body, x + 0.2, y + 0.16, w - 0.4, h - 0.32, { fontFace: MONO, fontSize: size, paraSpaceAfter: 0 });
}
function label(s, t, x, y, w = 6) { text(s, t, x, y, w, 0.32, { fontSize: 15, bold: true, color: C.accent1 }); }
function bullets(s, items, x, y, w, h, size = 17) {
  text(s, items.map((t, i) => ({ text: t, options: { bullet: true, breakLine: i < items.length - 1 } })), x, y, w, h,
    { fontSize: size, paraSpaceAfter: 10 });
}
function num(s, n, x, y) {
  s.addText(String(n), { shape: pres.ShapeType.ellipse, x, y, w: 0.46, h: 0.46, fill: { color: C.accent1 },
    color: C.background1, fontSize: 17, bold: true, align: "center", valign: "middle", margin: 0 });
}
function pill(s, t, color, x, y, w) {
  s.addText(t, { shape: pres.ShapeType.roundRect, rectRadius: 0.15, x, y, w, h: 0.34, fill: { color },
    color: C.background1, fontSize: 12, bold: true, align: "center", valign: "middle", margin: 0 });
}
function takeaway(s, t, y = 6.35) {
  box(s, 0.6, y, 12.1, 0.6);
  text(s, t, 0.85, y, 11.6, 0.6, { fontSize: 17, bold: true, color: C.text2, valign: "middle" });
}
function table(s, rows, x, y, colW, size = 15, rowH = 0.5) {
  const head = rows[0].map((t) => ({ text: t, options: { bold: true, color: C.background1, fill: { color: C.text2 } } }));
  s.addTable([head, ...rows.slice(1)], { x, y, w: colW.reduce((a, b) => a + b, 0), colW, rowH, fontSize: size,
    color: C.text1, valign: "middle", margin: 0.08, border: { type: "solid", pt: 0.75, color: "D5DDE0" } });
}

// ---------------------------------------------------------------- 1. The idea
sec("The idea");
{
  const s = pres.addSlide({ masterName: "COVER", sectionTitle: section });
  s.addText("Build your own FPGA agent", { placeholder: "title" });
  s.addText("The pattern behind it, with a small working example in OpenCode that you can copy for your own tasks", { placeholder: "sub" });
  s.addNotes("The goal is not to install one tool. It is to learn the parts of an agent so you can build one for your own FPGA job.");
}
{
  const s = slide("An agent is a model inside your loop", "The model proposes. A check that you wrote decides.",
    "Walk the loop once. Stress that the model never gets to say it is finished; the check does.");
  const node = (t, small, x, y, color) => {
    box(s, x, y, 2.6, 1.35, color);
    text(s, [{ text: t, options: { bold: true, fontSize: 20, breakLine: true } }, { text: small, options: { fontSize: 14 } }],
      x + 0.1, y, 2.4, 1.35, { align: "center", valign: "middle", color: color === C.background2 ? C.text1 : C.background1 });
  };
  const arrow = (x, y, w, h, o = {}) => s.addShape(pres.ShapeType.line, { x, y, w, h, line: { color: C.accent5, width: 2.25, endArrowType: "triangle" }, ...o });
  node("You", "goal and check", 0.6, 2.4, C.background2);
  node("Model", "writes or repairs", 3.75, 2.4, C.accent1);
  node("Files", "for example RTL", 6.9, 2.4, C.background2);
  node("Check", "runs real tools", 10.1, 2.4, C.text2);
  arrow(3.25, 3.07, 0.45, 0); arrow(6.4, 3.07, 0.45, 0); arrow(9.55, 3.07, 0.5, 0);
  // Return path: check -> model when it fails.
  s.addShape(pres.ShapeType.line, { x: 11.4, y: 3.75, w: 0, h: 0.85, line: { color: C.accent4, width: 2.25 } });
  s.addShape(pres.ShapeType.line, { x: 5.05, y: 4.6, w: 6.35, h: 0, line: { color: C.accent4, width: 2.25 } });
  s.addShape(pres.ShapeType.line, { x: 5.05, y: 3.8, w: 0, h: 0.8, line: { color: C.accent4, width: 2.25, beginArrowType: "triangle" } });
  text(s, "Fail: the first error goes back to the model", 5.3, 4.72, 5.9, 0.35, { color: C.accent4, align: "center", bold: true });
  text(s, "Pass: stop and report", 10.1, 1.85, 2.6, 0.35, { color: C.accent3, align: "center", bold: true });
  takeaway(s, "If you can write a command that says pass or fail, you can build an agent around it.");
}
{
  const s = slide("Six parts make an FPGA agent", "The example folder, fpga-agent/, has one small file for each",
    "This is the slide to remember. The rest of the deck goes through these parts one at a time.");
  table(s, [
    ["Part", "Question it answers", "In the example"],
    ["Check", "What counts as done?", "check.tcl and tb/counter_tb.sv"],
    ["Goal", "What should be built?", "spec.md"],
    ["Instructions", "How should the model work?", "task.md"],
    ["Knowledge", "What does it often get wrong?", "knowledge.md"],
    ["Permissions", "What may it touch?", "opencode.json"],
    ["Loop", "When does it try again, and when stop?", "task.md, plus an optional outer loop"],
  ], 0.6, 1.8, [2.4, 4.9, 4.8], 17, 0.58);
  takeaway(s, "Build them in this order. The check comes first, because everything else is judged by it.");
}

// ---------------------------------------------------------------- 2. Build the parts
sec("Build the parts");
{
  const s = slide("Part 1: write the check first", "One command, one clear answer. Here: tclsh check.tcl",
    "Exit code 0 means pass. Any other exit code means fail, with one line saying why.");
  label(s, "A good check", 0.6, 1.8, 3.3);
  bullets(s, ["Gives a clear pass or fail", "Names the first error", "Cannot be edited by the agent", "Stops a hung run", "Resists cheating"], 0.6, 2.25, 3.2, 3.6);
  label(s, "How check.tcl decides (lines 96-102)", 4.1, 1.8, 8);
  code(s, lines("check.tcl", 96, 102), 4.05, 2.25, 8.7, 2.2, 11.5);
  text(s, "Before this it scans the RTL for printing and finishing tasks, compiles with Icarus Verilog, and kills a simulation that runs longer than 30 seconds.",
    4.1, 4.7, 8.6, 1.0, { color: C.accent5 });
  takeaway(s, "A weak check gives a confident wrong answer. Spend your effort here.");
}
{
  const s = slide("Part 2: state the goal so it can be tested", "spec.md says what; the testbench measures it",
    "Every rule in the spec should have a matching test. Priority order is a common source of bugs.");
  label(s, "spec.md (lines 14-19)", 0.6, 1.8);
  code(s, lines("spec.md", 14, 19), 0.6, 2.25, 6.6, 3.2, 14);
  label(s, "The testbench must", 7.6, 1.8, 5);
  bullets(s, ["Print PASS only when everything is correct", "Print FAIL with expected, actual and time", "Call $finish", "Have its own timeout", "Include fixed cases and random ones"], 7.6, 2.25, 5.1, 3.4);
  takeaway(s, "Module name, every port and width, reset behaviour and priorities: leave nothing to guess.");
}
{
  const s = slide("Part 3: give the model its job", "task.md is a short, numbered work order",
    "Plain instructions. Note rule 'if it could not run, say so' - it stops the model guessing a result.");
  label(s, "task.md", 0.6, 1.8);
  const steps = file("task.md").filter((l) => /^\d\. /.test(l)).map((l) => l.slice(3).replace(/`/g, ""));
  steps.forEach((t, i) => {
    const y = 2.25 + i * 0.76;
    num(s, i + 1, 0.6, y + 0.08);
    text(s, t, 1.25, y, 7.2, 0.66, { fontSize: 16, valign: "middle" });
  });
  box(s, 8.9, 2.25, 3.8, 3.7);
  text(s, "Rules worth copying", 9.15, 2.45, 3.4, 0.35, { bold: true, color: C.accent1 });
  bullets(s, ["Edit only your own output folder", "Make the smallest fix", "Claim a pass only from the last real run", "If the check could not run, say so", "If spec and test disagree, stop"], 9.15, 2.95, 3.35, 2.9, 15);
}
{
  const s = slide("Part 4: add only the knowledge it needs", "knowledge.md is a cheat sheet, not a textbook",
    "Start small. Add a line each time you see the same mistake twice.");
  label(s, "Rules (from knowledge.md)", 0.6, 1.8);
  bullets(s, ["Clocked logic: always_ff with <= only", "Combinational logic: always_comb with = and a default on every path", "Drive each signal from one block only", "Port names and widths must match the spec"], 0.6, 2.25, 5.2, 3.6);
  label(s, "Error seen, and what to do", 6.2, 1.8);
  table(s, [
    ["Message", "Fix"],
    ["syntax error", "Check that line and the one before"],
    ["Unknown module type", "Module missing or misspelled"],
    ["Output is x in simulation", "Register never reset, or two drivers"],
    ["Value one cycle late", "An extra register stage"],
    ["Simulation hangs", "Combinational or zero-delay loop"],
  ], 6.2, 2.25, [2.6, 3.9], 14, 0.55);
  takeaway(s, "For your own task, put your team's coding rules and your tool's usual errors here.");
}
{
  const s = slide("Part 5: limit what the agent can touch", "Deny everything, then allow the few things the job needs",
    "Rules are read in order and the last match wins, so the deny line must come first. These are OpenCode settings, not an operating system sandbox.");
  label(s, "opencode.json", 0.6, 1.8);
  code(s, lines("opencode.json", 3, 10), 0.6, 2.25, 9.3, 2.75, 13);
  text(s, "The last rule that matches wins", 10.2, 2.35, 2.5, 0.8, { bold: true, color: C.accent1, fontSize: 18 });
  text(s, "It can read the testbench and the check, but cannot change them.", 10.2, 3.35, 2.5, 1.5, { color: C.accent5 });
  bullets(s, ["Do not use --auto to silence a refusal; add the one rule you need", "Your global OpenCode config still applies, and files go to your model provider"], 0.6, 5.2, 12.1, 0.9, 15);
  takeaway(s, "If the agent could edit the check, a pass would mean nothing.");
}
{
  const s = slide("Run it", "Setup is three tools, one model and one command",
    "Windows: Git for Windows ships tclsh. Add it to PATH as shown.");
  num(s, 1, 0.6, 1.85); label(s, "Install OpenCode 2.x, Icarus Verilog and tclsh", 1.25, 1.92, 9);
  code(s, "npm install -g @opencode/cli\n# Icarus: steveicarus.github.io/iverilog (Linux: sudo apt install iverilog tcl)\n$env:PATH += ';C:\\Program Files\\Git\\mingw64\\bin'   # tclsh on Windows", 1.25, 2.3, 11.45, 0.95, 13);
  num(s, 2, 0.6, 3.35); label(s, "Connect a model: start opencode, then type /connect and /models", 1.25, 3.42, 9);
  code(s, "opencode", 1.25, 3.8, 11.45, 0.55);
  num(s, 3, 0.6, 4.55); label(s, "From inside fpga-agent/, run the job and check the result yourself", 1.25, 4.62, 9);
  code(s, 'opencode run --standalone --model PROVIDER/MODEL "Read task.md and follow it."\ntclsh check.tcl', 1.25, 5.0, 11.45, 0.85);
  takeaway(s, "To start again, delete rtl/ and build/.");
}
{
  const s = slide("What the model sees when it works", "The check's message is its only teacher",
    "The two outputs come from running check.tcl on a scratch copy with hand-written RTL. The model run is the one recorded in the project log.");
  label(s, "Broken counter", 0.6, 1.8);
  code(s, "FAIL: count: expected q=1 actual q=0\nat time 30 (rst=0 load=0 en=1 d=0)\nCHECK FAILED: testbench reported FAIL", 0.6, 2.25, 5.95, 1.45, 14);
  label(s, "Correct counter", 6.75, 1.8);
  code(s, "PASS: counter_tb all checks passed\nCHECK PASSED (simulation only)", 6.75, 2.25, 5.95, 1.45, 14);
  box(s, 0.6, 4.05, 12.1, 1.9);
  text(s, "1", 0.9, 4.2, 1.2, 1.2, { fontSize: 72, bold: true, color: C.accent1, align: "center" });
  text(s, "repair attempt", 0.9, 5.4, 1.2, 0.35, { fontSize: 13, color: C.accent5, align: "center" });
  text(s, "In a real OpenCode run on Windows (model opencode/big-pickle), the agent repaired a broken counter in one attempt. The check also rejects missing RTL and a removed reset.",
    2.5, 4.35, 9.9, 1.4, { fontSize: 18, valign: "middle" });
  takeaway(s, "A message with expected, actual and time is something a model can act on.");
}
{
  const s = slide("Part 6: decide how long it keeps trying", "Three controls, from soft to firm",
    "The steps setting limits model turns, not repair attempts. The outer loop is the one that keeps going until the check passes.");
  const row = (y, n, title, body, tag, color) => {
    num(s, n, 0.6, y);
    text(s, title, 1.25, y, 4.2, 0.35, { bold: true, fontSize: 18 });
    text(s, body, 1.25, y + 0.38, 9.2, 0.35, { color: C.accent5, fontSize: 15 });
    pill(s, tag, color, 10.6, y + 0.06, 2.1);
  };
  row(1.8, 1, "A sentence in task.md", "\"Make at most 5 repair attempts.\" The model is asked; nothing forces it.", "Asked", C.accent2);
  row(2.75, 2, "steps on a custom agent", "OpenCode caps the number of model steps in one run.", "From docs, not tried", C.accent5);
  row(3.7, 3, "A loop outside the agent", "Run again until check.tcl passes, at most $max times.", "Loop tested", C.accent3);
  code(s, '$max = 10\nfor ($i = 1; $i -le $max; $i++) {\n  opencode run --standalone --model PROVIDER/MODEL "Read task.md and follow it."\n  tclsh check.tcl\n  if ($?) { "passed on run $i"; break }\n}', 1.25, 4.5, 11.45, 1.65, 13);
  takeaway(s, "Always keep a maximum: an impossible spec would otherwise run and cost money forever.");
}
{
  const s = slide("Try to cheat your own check", "Our example check had a hole",
    "Say this plainly: it was found by trying. The fix is in the extended sample's check.tcl, not yet in the fpga-agent folder.");
  label(s, "This wrong counter PASSED", 0.6, 1.8);
  code(s, "always_ff @(posedge clk) q <= '0;\n\ninitial force counter_tb.known = 1'b0;", 0.6, 2.25, 5.95, 1.55, 14);
  text(s, "The RTL reached into the testbench and switched its checking off. The text filter only blocks printing and finishing tasks.", 0.6, 4.0, 5.95, 1.2);
  label(s, "Fix: compile the RTL on its own first", 6.75, 1.8);
  code(s, "iverilog -g2012 -tnull rtl/*.sv", 6.75, 2.25, 5.95, 0.6, 14);
  code(s, "error: Could not find variable\n``counter_tb.known'' in ``counter''\nElaboration failed", 6.75, 3.0, 5.95, 1.2, 14);
  text(s, "It rejects the cheat and still accepts a correct design. The extended sample's check.tcl has it; fpga-agent/ does not yet.", 6.75, 4.4, 5.95, 0.9, { color: C.accent5 });
  takeaway(s, "Before trusting a check, feed it something wrong on purpose.");
}

// ---------------------------------------------------------------- 3. Make it yours
sec("Make it yours");
{
  const s = slide("Your own task: what to change", "Copy the folder. Most of it stays.",
    "The edge detector was checked with hand-written RTL to show check.tcl is not tied to the counter. No model was run for it.");
  table(s, [
    ["File", "For an edge detector", "Change?"],
    ["spec.md", "Module edge_detect: clk, rst, in, pulse", "Rewrite"],
    ["tb/", "edge_tb.sv, same PASS / FAIL contract", "Rewrite"],
    ["knowledge.md", "Add notes only when you see mistakes", "Maybe"],
    ["task.md", "Same work order", "Keep"],
    ["check.tcl", "Works with any module in rtl/ and tb/", "Keep"],
    ["opencode.json", "Same permissions", "Keep"],
    ["rtl/, build/", "Delete the counter's old output", "Delete"],
  ], 0.6, 1.8, [2.6, 7.3, 2.2], 16, 0.5);
  takeaway(s, "Tested with hand-written RTL: the unchanged check passed a correct detector and failed a broken one.");
}
{
  const s = slide("The same pattern fits other FPGA jobs", "Change what the agent may edit and how it is judged",
    "Only the first two rows are built. The others are ideas to try; check each judge by hand before adding the model.");
  table(s, [
    ["Job", "Agent may edit", "The check", "Status"],
    ["RTL from a spec", "rtl/", "Simulation with your testbench", "In the folder"],
    ["Fix a bug in RTL", "rtl/", "Same, starting from your RTL", "In the folder"],
    ["Clean up lint warnings", "rtl/", "Lint is clean and simulation still passes", "Not tried"],
    ["Write a testbench", "tb/", "Passes a good design, fails planted bugs", "Not tried"],
    ["cocotb tests", "tests/", "cocotb run, plus planted bugs", "Not tried"],
    ["Meet timing", "rtl/", "Vivado batch script: timing met and simulation passes", "Not tried"],
  ], 0.6, 1.8, [2.9, 1.9, 5.5, 1.8], 15, 0.56);
  takeaway(s, "Keep one job per agent. A narrow job has a check you can trust.");
}
// ---------------------------------------------------------------- 4. Extend it
sec("Extend it");
{
  const s = slide("Extend it: add one tool and one skill", "A second sample, examples/fpga-agent-extended/, with a new task",
    "Same six parts as before. Only the task changed, plus one tool, one skill and a stricter check.");
  table(s, [
    ["", "fpga-agent", "fpga-agent-extended"],
    ["Task", "4-bit loadable counter", "PWM generator, 16-cycle period"],
    ["Tool", "None", "rtl_lint: compile rtl/ and return the messages"],
    ["Knowledge", "knowledge.md, always read", "debug-sim skill, loaded when a check fails"],
    ["Check", "Simulation", "RTL compiled alone first, then simulation"],
  ], 0.6, 1.8, [2.2, 4.0, 5.9], 17, 0.62);
  takeaway(s, "A tool lets the model do something. A skill tells it how.");
}
{
  const s = slide("A tool: one safe action with a name", "In OpenCode 2.x, a custom tool is a small plugin file",
    "The command is fixed in code, so the model cannot put anything on the command line. codemode false was found by testing: the tool was missing and no error appeared.");
  label(s, ".opencode/plugins/rtl-lint.ts", 0.6, 1.72);
  code(s, block(".opencode/plugins/rtl-lint.ts", "editor.add({", 13), 0.6, 2.1, 12.1, 2.85, 12);
  label(s, "Allow it in opencode.json", 0.6, 5.12);
  code(s, block("opencode.json", '"rtl_lint"', 1).replace(/,$/, ""), 0.6, 5.48, 7.1, 0.6, 13);
  text(s, "Without codemode: false the tool did not appear, with no error message.", 8.0, 5.45, 4.7, 0.7, { color: C.accent4, bold: true });
  takeaway(s, "Give the model the narrowest action that does the job, not a general shell.");
}
{
  const s = slide("A skill: knowledge loaded only when needed", "A folder with a SKILL.md file; the folder name is its ID",
    "The model sees only the description until it decides to load the skill. That keeps the context small.");
  label(s, ".opencode/skills/debug-sim/SKILL.md", 0.6, 1.72);
  code(s, ext(".opencode/skills/debug-sim/SKILL.md").slice(0, 4).join("\n") + "\n\n" + block(".opencode/skills/debug-sim/SKILL.md", "1. Take only", 5), 0.6, 2.1, 12.1, 2.75, 12);
  table(s, [
    ["", "When the model reads it", "Put here"],
    ["knowledge.md", "Every run", "Short rules it always needs"],
    ["Skill", "Only when it loads it", "A procedure for one situation"],
  ], 0.6, 5.0, [2.6, 3.9, 5.6], 14, 0.38);
  takeaway(s, "The description decides whether the skill gets used, so say when to use it.", 6.3);
}
{
  const s = slide("What happened when we ran it", "Planted bug: duty was not held for the whole period",
    "One real run with opencode/big-pickle on Windows. A second run from an empty rtl/ passed on the first check, so it never needed the skill.");
  const step = (n, title, body, y, color) => {
    num(s, n, 0.6, y);
    text(s, title, 1.25, y + 0.07, 3.2, 0.35, { bold: true, color: color || C.text1 });
    text(s, body, 4.5, y + 0.07, 8.2, 0.35, { fontFace: MONO, fontSize: 13 });
  };
  step(1, "Read the files", "task.md, spec.md, tb/, rtl/pwm.sv", 1.8);
  step(2, "Tool: rtl_lint", "LINT DONE: no errors", 2.4);
  step(3, "Check fails", "FAIL: change during a period: expected out=1 actual out=0", 3.0, C.accent4);
  step(4, "Skill: debug-sim", "loads the five debugging steps", 3.6);
  step(5, "One edit", "rtl/pwm.sv now samples duty at cycle 0", 4.2);
  step(6, "Tool: rtl_lint", "LINT DONE: no errors", 4.8);
  step(7, "Check passes", "PASS: pwm_tb all checks passed", 5.4, C.accent3);
  takeaway(s, "14 tool calls, 1 repair. Lint was clean both times: only the testbench caught the bug.");
}
{
  const s = slide("Grow it with OpenCode features", "Add one only when the simple folder stops being enough",
    "Tools and skills were tried in the extended sample. Agents, commands and MCP come from the OpenCode 2.x documentation.");
  table(s, [
    ["Feature", "Use it for", "Where it goes", "Status"],
    ["Tool (plugin)", "One action, such as lint", ".opencode/plugins/<name>.ts", "Tried"],
    ["Skill", "Knowledge loaded only when needed", ".opencode/skills/<id>/SKILL.md", "Tried"],
    ["Custom agent", "Its own prompt and a step limit", ".opencode/agents/<name>.md", "Not tried"],
    ["Command", "A saved prompt such as /fix", ".opencode/commands/<name>.md", "Not tried"],
    ["MCP server", "Outside tools: document search, Vivado", "mcp.servers in opencode.jsonc", "Not tried"],
  ], 0.6, 1.8, [2.3, 4.2, 4.1, 1.5], 15, 0.48);
  text(s, "These folders deny everything by default, so each new tool or skill needs its own permission rule.", 0.6, 4.95, 12.1, 0.4, { valign: "middle" });
  takeaway(s, "Each addition is one more thing to test. Keep it only if results improve.");
}
{
  const s = slide("Your turn, and what a pass means", "Build one small agent end to end",
    "Give people 20 to 30 minutes. A FIFO or a PWM generator is a good second exercise.");
  label(s, "Exercise", 0.6, 1.8);
  ["Pick a small module: PWM, debouncer or FIFO", "Write spec.md and a testbench", "Check the check: one right and one wrong design", "Delete rtl/ and run the agent", "Read the RTL it wrote"].forEach((t, i) => {
    const y = 2.25 + i * 0.66;
    num(s, i + 1, 0.6, y);
    text(s, t, 1.25, y, 5.6, 0.46, { valign: "middle" });
  });
  box(s, 7.2, 1.8, 5.5, 4.2);
  text(s, "A pass is not proof", 7.45, 2.05, 5.0, 0.4, { bold: true, fontSize: 20, color: C.accent4 });
  bullets(s, ["It means the RTL matched your testbench in simulation", "It says nothing about synthesis, timing or hardware", "Untested cases stay untested", "Review the code before you use it"], 7.45, 2.65, 5.0, 3.1, 16);
  takeaway(s, "Start with the check, keep the job narrow, and try to break it before you trust it.");
}

(async () => {
  await pres.writeFile({ fileName: out });
  if (process.env.APPLY_THEME) await require(process.env.APPLY_THEME).applyTheme(out, THEME);
  console.log(out);
})();
