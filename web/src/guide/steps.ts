/**
 * The first-use tour. Each step is one short message; `view` switches the app to that screen.
 * docs/GUIDE.md repeats these steps (a test checks every title is there), so edit both together.
 */
export interface GuideStep {
	title: string;
	body: string;
	view?: "work" | "workflows" | "trace" | "agents" | "calc";
}

/** localStorage key; "done" once the tour is finished or skipped. */
export const TOUR_KEY = "ab.tour";

export function shouldShowTour(saved: string | null): boolean {
	return saved !== "done";
}

export const GUIDE_STEPS: GuideStep[] = [
	{ title: "Pick a model server and agent", body: "At the top, Model server chooses which model answers (set in config.json). Agent chooses the instructions and tools: General is a plain assistant, FPGA agent knows HDL work. Connected means the app server is up." },
	{ title: "Open your project", body: "In Work, open a project folder. Set up this project (or New project) runs a starter: Vivado, block design, HLS, Vitis or an existing Git HDL repo. It writes project.json with build, sim and lint commands the agent can use.", view: "work" },
	{ title: "Ask the agent", body: "Type a task in the Work chat. The open file and any selected lines go with it (chips above the box; × leaves them out). Each change is checkpointed, so you can step back. Plan mode proposes a plan first.", view: "work" },
	{ title: "Use the terminal", body: "The bottom panel has a real terminal. Add tabs and split panes like tmux. Problems from Vivado, XSIM, HLS and Python are listed so you can jump to the line.", view: "work" },
	{ title: "Run a workflow", body: "Workflows chain agent and command steps. Press Draft with AI to generate a draft from a goal (reviewed before saving), run one here, or let the agent start one with run_workflow. You can disable any step in the editor to skip it. Saved runs keep each result. The examples folder has optional evaluation, ZCU208 base design, ZCU208 ASG/scope and PyRPL samples.", view: "workflows" },
	{ title: "See what happened", body: "Trace shows every model call and tool call of a session, with time and tokens, so you can see where the agent went wrong.", view: "trace" },
	{ title: "Change agents and skills", body: "Agents lets you edit an agent's instructions, tools (+ Add tool, including the Network measurement tools), skills, and MCP servers, or import a skill.", view: "agents" },
	{ title: "Calculators", body: "Fixed/float and hex conversion, float bit patterns, CORDIC, CRC and MMCM. The agent can use the same calculators as tools.", view: "calc" },
	{ title: "Settings", body: "The gear at the bottom of the left bar: show or hide the model's thinking, render Markdown in agent answers, send the open file and selection, sticky folder rows, these guides, project notes, the theme, and the Harness switches (IP pins up front, Compile after every edit, Vivado log digest, GTKWave button, Wireshark button, Ask before every remote command, Escalate to a bigger model)." },
	{ title: "Network results, Save run and compare", body: "Network tools show a collapsed results card in chat and workflow steps. Click to see throughput graphs, counters and flows. Use Save run to keep a file in net-results/, open it in the editor, and pick Compare with… to see A vs B.", view: "work" },
	{ title: "Cloud helper", body: "Off by default. Turn on Cloud helper in the gear menu and choose Copilot CLI, Gemini or GitHub Models. The ask_cloud tool hides names, addresses, hosts and paths behind placeholders and shows you the exact text first: Send, Edit or Cancel. Edit the redaction list from the gear menu. Messages are logged in .agentbench/cloud-log.jsonl." },
	{ title: "Open this guide again", body: "Press Guide at the top any time. The full guide is docs/GUIDE.md." },
];
