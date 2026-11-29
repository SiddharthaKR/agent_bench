// The "Workflow tutorial": a beginner tour that builds one small but complete workflow step by step.
// Each tour step explains one idea and fills that part in. The example: an agent writes an 8-bit counter,
// a command step simulates it against a ready testbench, failures loop back to the agent, and a last
// agent step explains the result. Text and data only; WorkflowsScreen runs the actions.
import type { Workflow } from "../../../src/shared/api.ts";

export const TUTORIAL_WORKFLOW_ID = "tutorial-counter";

/** Files written into the tutorial folder (inside the current project). Nothing existing is overwritten. */
export const TUTORIAL_FILES: Record<string, string> = {
	"README.md": `# Workflow tutorial: counter

Made by the Workflow tutorial in Agent Bench.

- \`counter.v\`: written by the agent (step 1 of the workflow).
- \`tb_counter.v\`: a ready testbench. It prints PASS, or FAIL lines, and is protected from edits.
- \`project.json\`: the \`sim\` command the workflow runs (needs Icarus Verilog: iverilog and vvp). It also saves the output in \`sim.log\`.

The counter: module \`counter\`, ports \`clk\`, \`rst\` (synchronous, active high), \`en\`, and an 8-bit output \`q\`.
On a rising clock edge: if \`rst\` is 1, \`q\` becomes 0; else if \`en\` is 1, \`q\` counts up by 1 (255 wraps to 0).
`,
	"tb_counter.v": `\`timescale 1ns/1ps
// Testbench for the tutorial counter. Prints "FAIL ..." for each wrong value and "PASS" at the end if all are right.
module tb_counter;
	reg clk = 0, rst = 1, en = 0;
	wire [7:0] q;
	integer errors = 0;
	integer i;
	counter dut (.clk(clk), .rst(rst), .en(en), .q(q));
	always #5 clk = ~clk;
	task check(input [7:0] expected);
		if (q !== expected) begin
			$display("FAIL at %0t: q=%0d, expected %0d", $time, q, expected);
			errors = errors + 1;
		end
	endtask
	initial begin
		@(posedge clk); #1 check(0);            // reset holds q at 0
		rst = 0; en = 1;
		for (i = 1; i <= 3; i = i + 1) begin @(posedge clk); #1 check(i); end
		en = 0; @(posedge clk); #1 check(3);    // enable low: hold
		en = 1;
		for (i = 4; i <= 256; i = i + 1) begin @(posedge clk); #1 check(i % 256); end  // wraps 255 -> 0
		rst = 1; @(posedge clk); #1 check(0);   // synchronous reset
		if (errors == 0) $display("PASS");
		$finish;
	end
endmodule
`,
	"project.json": `${JSON.stringify({
		commands: {
			sim: { run: "iverilog -g2012 -o sim.out counter.v tb_counter.v && vvp -l sim.log sim.out", label: "Simulate the counter", seconds: 120 },
		},
	}, null, "\t")}
`,
};

/** How the workflow looks after each tour step; the tour shows and fills one more part each time. */
export interface TutorialStep {
	title: string;
	body: string;
	target?: "workflow-selector" | "task" | "variables" | "protect" | "step:rtl" | "step:sim" | "step:explain" | "run-button";
	/** What the screen does when this step is shown. */
	action?: "make-project" | "create-workflow" | "fill" | "focus-run";
	/** For "fill": the workflow after this step. */
	fill?: (workflow: Workflow) => Workflow;
}

const rtlStep = {
	id: "rtl", type: "agent" as const, agent: "fpga", name: "Write the counter",
	task: "{task}\n\nRead README.md for the exact ports and behaviour, then write the module in {rtl}. Do not change {tb}.",
	maxSeconds: 300,
};
const simStep = {
	id: "sim", type: "command" as const, name: "Simulate", projectCommand: "sim", timeoutSec: 120,
	onFail: { goTo: "rtl", maxRounds: 3 },
};
const explainStep = {
	id: "explain", type: "agent" as const, agent: "general", name: "Explain the result",
	task: "Read sim.log (the output of the last simulation) and {rtl}. In 3 short lines, say whether the simulation passed and what the design does.",
	tools: ["read_file"], maxSeconds: 120,
};

export const TUTORIAL_STEPS: TutorialStep[] = [
	{ title: "Workflow tutorial", body: "You will build a small workflow that writes Verilog, tests it, and fixes it until the test passes. Press Next: each step explains one part and fills it in for you." },
	{ title: "1. A small example project", action: "make-project", body: "A new folder is made in your project with README.md (what to build), tb_counter.v (a ready testbench) and project.json (a 'sim' command). Agent Bench now works in that folder." },
	{ title: "2. A new workflow", action: "create-workflow", target: "workflow-selector", body: "A workflow is a list of steps run in order. This one is called 'Tutorial: counter, test, fix'." },
	{ title: "3. The task", action: "fill", fill: (w) => ({ ...w, task: "Write an 8-bit up counter with synchronous reset and enable." }), target: "task", body: "'Task for this run' is what you want done. Steps use it as {task}, so the same workflow works for other tasks." },
	{ title: "4. Variables", action: "fill", fill: (w) => ({ ...w, vars: { rtl: "counter.v", tb: "tb_counter.v" } }), target: "variables", body: "Variables are names for things you use often. {rtl} now means counter.v and {tb} means tb_counter.v." },
	{ title: "5. Protect the test", action: "fill", fill: (w) => ({ ...w, protect: ["{tb}"] }), target: "protect", body: "Protected files cannot be changed by any agent step, so the agent must fix the design, not the test." },
	{ title: "6. Step 1: an agent writes the code", action: "fill", fill: (w) => ({ ...w, steps: [rtlStep] }), target: "step:rtl", body: "An agent step uses the model. Here the FPGA agent reads README.md and writes counter.v." },
	{ title: "7. Step 2: a command tests it", action: "fill", fill: (w) => ({ ...w, steps: [rtlStep, simStep] }), target: "step:sim", body: "A command step uses no model. It runs 'sim' from project.json. If it fails (an error, or a FAIL line), it goes back to step 1, at most 3 rounds." },
	{ title: "8. Step 3: explain the result", action: "fill", fill: (w) => ({ ...w, steps: [rtlStep, simStep, explainStep] }), target: "step:explain", body: "A last agent step (General, read-only) sums up what happened. Steps can use different agents." },
	{ title: "9. Run it", action: "focus-run", target: "run-button", body: "Press Run. Watch each step card: if the simulation fails, the output goes back to step 1 and it tries again. The workflow is saved; open it any time from the list." },
];

/** The finished tutorial workflow (all fill steps applied). */
export function tutorialWorkflow(): Workflow {
	let workflow: Workflow = { id: TUTORIAL_WORKFLOW_ID, name: "Tutorial: counter, test, fix", task: "", vars: {}, steps: [] };
	for (const step of TUTORIAL_STEPS) if (step.fill) workflow = step.fill(workflow);
	return workflow;
}

/** First folder name not taken: workflow-tutorial, workflow-tutorial-2, ... */
export function freeTutorialFolder(taken: (name: string) => boolean): string {
	for (let n = 1; ; n++) {
		const name = n === 1 ? "workflow-tutorial" : `workflow-tutorial-${n}`;
		if (!taken(name)) return name;
	}
}
