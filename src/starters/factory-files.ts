// Files of the empty factory starter. The starter is the only copy of these.
// Placeholders <PART> and <TOP> are left for the user; buildFactoryProject fills <PART> when a part is chosen.

export const FACTORY_FILES: readonly { path: string; content: string }[] = [
	{
		path: "README.md",
		content: `# Empty factory project (any FPGA board)

A board-neutral starting point. The placeholders compile and simulate as shipped. Implementation fails until you set the part.

1. **You already have the folder.** It was created by the **Factory project** starter (Work screen, **New project**). Keep it in a private location; nothing in it depends on the harness repository.
2. **Put your files in place.**
   - \`board/\`: your constraints in \`board.xdc\` (pins, clock) and the wrapper \`top.sv\` (clock buffer, synchronizers, ports).
   - \`rtl/\`: your sources. Start from \`top_core.sv\` and add more \`.sv\` files; the simulator and Vivado read every \`rtl/*.sv\` and \`board/*.sv\`.
   - \`checks/\`: your benches as \`checks/<name>_tb.sv\` (module name equals the file name). Print \`FAIL: ...\` on any mismatch. Edit \`checks/build.tcl\`: replace \`<PART>\` and \`<TOP>\`.
3. **Fill in** \`TASK.md\` (Change, Keep unchanged, Board facts with sources, Done when) and the requirement text in \`factory/goal.json\`. \`project.json\` reads the part from \`checks/build.tcl\` as a fact. If the wrapper uses vendor primitives (IBUFDS), Icarus cannot simulate them: keep them in a thin outer file or add a small stub module in \`checks/\`.
4. **Positive control.** Before any task, run \`node checks/simulate.mjs\` (needs \`iverilog\` and \`vvp\` on PATH, or \`FACTORY_IVERILOG\` / \`FACTORY_VVP\`), then \`node checks/implementation.mjs\` with \`FACTORY_VIVADO\` set. Both must pass on your unmodified design.
5. **Run.** In the app, open this folder, go to Workflows, pick \`Board-neutral factory project\` and type your task. Or from the harness repository root (PowerShell):
   \`\`\`powershell
   $env:FACTORY_VIVADO = 'C:/AMDDesignTools/2025.2/Vivado/bin/vivado.bat'
   npm run workflow -- --workflow D:\\work\\my-board\\workflow.json --folder D:\\work\\my-board --task-file D:\\work\\my-board\\TASK.md
   \`\`\`
   The mode is \`checkpointed\`, so the run pauses to ask when a fact is missing. The judge is the project's own checks; a result counts only if both pass on the published revision.
6. **Simple first tasks**, easiest first (sim = Icarus only, viv = also Vivado timing):

   | # | Task | Proof |
   |---|------|-------|
   | 1 | Change a counter width or parameter value | sim: bench checks the new rollover value |
   | 2 | Add a read-only version/ID register with a fixed value | sim: bench reads the constant |
   | 3 | Add a status counter register (counts events, saturates) | sim: bench pulses the event and reads the count |
   | 4 | Add a two-flop reset synchronizer | sim: bench shows reset releases two clocks after deassert; viv: timing passes |
   | 5 | Add a pulse stretcher or debounce on an input | sim: bench shows short glitches ignored, steady input passes |
   | 6 | Connect an existing signal to an LED/output pin in the wrapper | viv: build and timing pass, plus a sim check of the wrapper |

   Tasks 1 to 5 need only simulation to prove behavior; run Vivado after them to confirm timing. Task 6 changes pins, so only Vivado proves the connection is legal.
`,
	},
	{
		path: "TASK.md",
		content: `# <Short task title>

## Change
<What to add or change, in plain words. Name the file(s) the agents may edit: rtl/top_core.sv and/or board/top.sv.>

## Keep unchanged
<Module and port names, clock, reset polarity, pins, synchronizers, anything the checks rely on.>

## Board facts (with sources)
- Part: <PART> (source: <vendor board file or datasheet>)
- Clock: <frequency and pin> (source: <...>)
- Reset: <polarity, sync/async> (source: <...>)

## Done when
- Simulation: <what checks/top_tb.sv must show>
- Implementation: <timing target, e.g. setup and hold slack not negative at <MHz>>
`,
	},
	{
		path: "project.json",
		content: `{
	"commands": {
		"simulate": "node checks/simulate.mjs",
		"implementation": { "run": "node checks/implementation.mjs", "exitCodeOnly": true }
	},
	"factory": { "wallSeconds": 900, "maxAttempts": 5 },
	"facts": [{ "id": "part", "source": "checks/build.tcl", "pattern": "-part\\\\s+([^<\\\\s]\\\\S*)" }]
}
`,
	},
	{
		path: "workflow.json",
		content: `{
	"id": "factory-template",
	"name": "Board-neutral factory project",
	"task": "Implement the changes specified in TASK.md.",
	"vars": {},
	"factory": { "version": 1, "goal": "factory/goal.json", "mode": "checkpointed" },
	"protect": ["TASK.md", "workflow.json", "project.json", "factory", "checks", "board/board.xdc"],
	"steps": [
		{
			"id": "develop",
			"type": "agent",
			"name": "Change the RTL",
			"agent": "factory-rtl",
			"task": "Read TASK.md and rtl/top_core.sv. Make the requested RTL change in rtl/top_core.sv only. Preserve the module interface unless TASK.md says otherwise. Write the complete file and finish so the fixed workflow checks can run. {task}",
			"tools": ["read_file", "write_file"],
			"outputs": [{"name": "core", "kind": "hdl_source", "path": "rtl/top_core.sv", "required": true}],
			"takeover": "default",
			"maxSeconds": 180
		},
		{
			"id": "integrate",
			"type": "agent",
			"name": "Change the board wrapper",
			"agent": "factory-rtl",
			"task": "Read TASK.md and board/top.sv. Make only the wrapper change TASK.md asks for. Preserve the pin interface, clock input, synchronizers, reset and core instance. Edit board/top.sv only, then finish. {task}",
			"tools": ["read_file", "write_file", "replace_lines"],
			"outputs": [{"name": "wrapper", "kind": "hdl_source", "path": "board/top.sv", "required": true}],
			"takeover": "default",
			"maxSeconds": 150
		},
		{
			"id": "simulation",
			"type": "command",
			"name": "Simulate the core and wrapper",
			"projectCommand": "simulate",
			"timeoutSec": 35,
			"onFail": { "goTo": "develop", "maxRounds": 4, "routeByOutput": true }
		},
		{
			"id": "implementation",
			"type": "command",
			"name": "Implement and time the target in Vivado",
			"projectCommand": "implementation",
			"timeoutSec": 240,
			"onFail": { "goTo": "develop", "maxRounds": 4, "routeByOutput": true }
		}
	]
}
`,
	},
	{
		path: "factory/goal.json",
		content: `{
	"goalChecks": ["simulation", "implementation"],
	"requirements": [
		{ "id": "task", "text": "<REQUIREMENT: one plain sentence copied from TASK.md 'Done when'.>", "checks": ["simulation", "implementation"] }
	]
}
`,
	},
	{
		path: "rtl/top_core.sv",
		content: `// Placeholder core. Replace with your design; keep port names in sync with board/top.sv.
module top_core (
    input wire clk,
    input wire rst,
    output reg [3:0] count
);
    always @(posedge clk) begin
        if (rst) count <= 4'd0;
        else count <= count + 4'd1;
    end
endmodule
`,
	},
	{
		path: "board/top.sv",
		content: `// Placeholder wrapper. Replace <TOP> pins with your board's ports and add the
// clock buffer / synchronizers your board needs (for example IBUFDS for a
// differential clock). Keep module name in sync with checks/build.tcl.
module top (
    input wire clk,
    input wire rst,
    output wire [3:0] led
);
    wire [3:0] count;
    top_core core (.clk(clk), .rst(rst), .count(count));
    assign led = 4'd0;
endmodule
`,
	},
	{
		path: "board/board.xdc",
		content: `# Placeholder. Put pin (PACKAGE_PIN, IOSTANDARD) and clock (create_clock) constraints here,
# taken from your board's vendor definition. Protected from agent edits.
`,
	},
	{
		path: "checks/top_tb.sv",
		content: `// Placeholder bench. It instantiates nothing yet.
// Add: instantiate top_core (or top), drive clk/rst and compare outputs.
// Report every mismatch with $error in this format, and keep running for a few
// cycles (stop after about eight) so the runner can see whether the output is
// late, early, stuck or x:
//     $error("time %0d ns: <signal> expected %0d, got %0d", $time, expected, actual);
// End with: if (errors > 0) $fatal(1, "%0d mismatches", errors);
// Print PASS only when every check held.
\`timescale 1ns/1ps
module top_tb;
    initial begin
        // TODO: add checks here.
        $display("PASS: placeholder bench");
        $finish;
    end
endmodule
`,
	},
	{
		path: "checks/simulate.mjs",
		content: `// Generic Icarus driver. Compiles every bench in checks/*_tb.sv against the HDL below.
// Fails on a nonzero exit, or on any output line containing FAIL, $fatal or ERROR.
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync } from "node:fs";
import path from "node:path";

const sourceDirs = ["rtl", "board"]; // all *.sv and *.v files in these folders
const benchDir = "checks";           // benches are *_tb.sv; module name = file name

const list = (dir, ext = /\\.sv$/) => readdirSync(dir).filter(f => ext.test(f)).sort().map(f => \`\${dir}/\${f}\`);
const sources = sourceDirs.flatMap(dir => list(dir, /\\.s?v$/));
const benches = list(benchDir).filter(f => f.endsWith("_tb.sv"));
if (!benches.length) { console.log("ERROR: no checks/*_tb.sv bench found"); process.exit(1); }

const build = path.resolve("runs/simulation");
mkdirSync(build, { recursive: true });
const iverilog = process.env.FACTORY_IVERILOG ?? "iverilog";
const vvp = process.env.FACTORY_VVP ?? "vvp";

function run(command, args) {
	const r = spawnSync(command, args, { encoding: "utf8", timeout: 20_000 });
	if (r.error) throw r.error;
	return { ok: r.status === 0, out: \`\${r.stdout ?? ""}\${r.stderr ?? ""}\` };
}

for (const bench of benches) {
	const top = path.basename(bench, ".sv");
	const image = path.join(build, top + ".vvp");
	const compile = run(iverilog, ["-g2012", "-s", top, "-o", image, ...sources, bench]);
	if (!compile.ok) { process.stdout.write(compile.out); process.exit(1); }
	const sim = run(vvp, [image]);
	const lines = sim.out.split(/\\r?\\n/);
	const bad = lines.filter(l => /FAIL|\\$fatal|ERROR/.test(l));
	// Print the first failure first so the router sees it.
	process.stdout.write([...bad, ...lines.filter(l => !bad.includes(l))].join("\\n"));
	if (!sim.ok || bad.length) process.exit(1);
}
`,
	},
	{
		path: "checks/implementation.mjs",
		content: `// Generic Vivado batch driver. Set the tool path with FACTORY_VIVADO.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

if (/<PART>|<TOP>/.test(readFileSync("checks/build.tcl", "utf8"))) {
	console.log("ERROR: checks/build.tcl still contains <PART> or <TOP>. Set the FPGA part, top module and clock period first.");
	process.exit(1);
}
const build = path.resolve(process.env.FACTORY_BUILD_DIR ?? "runs/vivado");
mkdirSync(build, { recursive: true });
const vivado = process.env.FACTORY_VIVADO ?? "vivado";
const args = ["-mode", "batch", "-source", path.resolve("checks/build.tcl")];
const batch = process.platform === "win32" && /\\.bat$/i.test(vivado);
const command = batch ? "cmd.exe" : vivado;
const commandArgs = batch ? ["/d", "/s", "/c", \`"\${[vivado, ...args].map(arg => \`"\${arg}"\`).join(" ")}"\`] : args;
const result = spawnSync(command, commandArgs, { cwd: build, encoding: "utf8", maxBuffer: 16 * 1024 * 1024, windowsVerbatimArguments: batch });
if (result.error) throw result.error;
process.stdout.write(result.stdout);
process.stderr.write(result.stderr);
if (result.status !== 0) process.exitCode = result.status ?? 1;
else if (!result.stdout.split(/\\r?\\n/).includes("FACTORY_IMPLEMENTATION_PASS")) {
	throw Error("Vivado exited without reaching the checked implementation result");
}
`,
	},
	{
		path: "checks/build.tcl",
		content: `# Fill the placeholders: <PART> (e.g. xcku5p-ffvb676-2-e), <TOP> (top module name in board/top.sv).
set_param general.maxThreads 4
set root [file dirname [file dirname [file normalize [info script]]]]
set sv [concat [glob -nocomplain [file join $root rtl *.sv]] [glob -nocomplain [file join $root board *.sv]]]
set v [concat [glob -nocomplain [file join $root rtl *.v]] [glob -nocomplain [file join $root board *.v]]]
if {[llength $sv]} { read_verilog -sv $sv }
if {[llength $v]} { read_verilog $v }
read_xdc [file join $root board board.xdc]
synth_design -top <TOP> -part <PART>
opt_design
place_design
route_design
report_utilization -file utilization.rpt
report_timing_summary -report_unconstrained -file timing.rpt
report_route_status -file route.rpt
report_drc -file drc.rpt

foreach {kind label} {max setup min hold} {
    set paths [get_timing_paths -delay_type $kind -max_paths 1]
    if {[llength $paths] != 1} { error "Missing $label timing path (is the clock constrained in board.xdc?)" }
    set slack [get_property SLACK [lindex $paths 0]]
    if {![string is double -strict $slack] || $slack < 0} { error "$label timing failed ($slack ns)" }
    puts "FACTORY_\${label}_SLACK_NS=$slack"
}
write_checkpoint -force routed.dcp
write_bitstream -force design.bit
puts "FACTORY_IMPLEMENTATION_PASS"
`,
	},
];
