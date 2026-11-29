export type ContextualTutorialKind = "network" | "rtl";

export interface ContextualTutorialStep {
	title: string;
	body: string;
	target?: string;
	whenMissing?: string;
	code?: string;
	action?: "prepare-example" | "open-file";
	actionLabel?: string;
	filePath?: string;
}

export const CONTEXTUAL_TUTORIALS: Record<ContextualTutorialKind, ContextualTutorialStep[]> = {
	network: [
		{
			title: "Network testing: configure hosts",
			body: "Host connections live in the app setup's config.local.json. Use SSH aliases from your own ~/.ssh/config; keep private keys and passwords out of this file. These host names are examples to adapt.",
			code: `{
  "hosts": {
    "sender": { "ssh": "bench-a" },
    "receiver": { "ssh": "bench-b" }
  }
}`,
		},
		{
			title: "Check SSH from the terminal",
			body: "Use New terminal for an independent shell, then Split right or Split down to keep sender and receiver shells separate. When you choose to check connectivity, run a harmless command such as ssh bench-a hostname in each shell. The tutorial never runs these commands for you. host_run allows measurement and allowlisted inspection commands; other remote commands ask first. Network namespace and interface setup are not measurements, so review and approve those prompts deliberately. The Ask before every remote command setting adds a prompt even for measurements.",
			target: "network-terminal",
			whenMissing: "Open the Terminal panel from the bottom panel controls to see it here. No terminal command has been started.",
			code: "ssh bench-a hostname",
		},
		{
			title: "Request a measurement",
			body: "Enable the needed host and Network built-in tools on an agent in Agents. Then write an explicit request here with the host names, interfaces, test duration, and expected result. net_iperf, net_capture, net_counters, net_latency, and net_expect are available; the tutorial does not send a message or start traffic.",
			target: "network-chat",
			whenMissing: "The message box is not visible yet. Switch to Work and open the agent chat; nothing has been sent.",
		},
		{
			title: "Read the result card",
			body: "Network results appear as a collapsed card in chat or on a workflow step. Open it to inspect throughput, loss or retransmits, changed counters, capture flows, and expectation verdicts. net_capture uses a bounded capture of at most 60 seconds; an optional BPF filter can narrow packets. Its flow digest includes addresses, ports, protocol, VLAN/tunnel details, rates, reordering, and malformed packets. The pcap stays on the host until host_fetch copies it to .agentbench/fetched/<basename> in the project.",
			target: "network-result",
			whenMissing: "No network result card is open in this project. Run a measurement yourself after configuring hosts and enabling tools, then continue here.",
		},
		{
			title: "Save a result",
			body: "Save run writes the selected result and task to net-results/ in this project. A capture pcap must first be copied locally with host_fetch to .agentbench/fetched/<basename> before a desktop packet viewer can open it.",
			target: "network-save-run",
			whenMissing: "Open a result card and expand it. Save run appears when the card is expanded and the project folder is available.",
		},
		{
			title: "Open a saved result",
			body: "Open a net-results/*.json file from the project tree to see its saved result card and comparison controls. Saved runs are ordinary project files.",
			target: "network-files",
			whenMissing: "Save a result first, then open its net-results/*.json file from the project tree. The tutorial will not create a result file.",
		},
		{
			title: "View a saved run",
			body: "A saved network result opens here as a full result card, including throughput or capture flow details. This file view comes from the JSON you saved in net-results/.",
			target: "network-saved-view",
			whenMissing: "Open a saved net-results/*.json file from the project tree to see its full result card.",
		},
		{
			title: "Compare two runs",
			body: "In a saved result, Compare with… loads another file from net-results/ and shows totals, throughput lines, and changed counters side by side.",
			target: "network-compare",
			whenMissing: "Open a saved result and save at least one other run to net-results/ before comparing.",
		},
		{
			title: "Open a capture in Wireshark",
			body: "For a fetched capture, Open in Wireshark appears only when the Wireshark button setting is on and Wireshark is installed. The pcap must be inside the project folder. The button opens the capture; this tutorial does not launch Wireshark.",
			target: "network-wireshark",
			whenMissing: "Fetch a capture into the project, open its result card, and check the Wireshark button switch in Settings. The button also requires Wireshark to be installed.",
		},
	],
	rtl: [
		{
			title: "RTL waveforms: prepare a practice project",
			body: "Create a small counter, testbench, and project command in a fresh child folder. This writes example files only; it never runs the command or starts a simulation.",
			action: "prepare-example",
			actionLabel: "Create example",
		},
		{
			title: "Run the simulation yourself",
			body: "Open the Commands panel and press Simulate counter. Icarus Verilog runs the local testbench and writes counter.vcd. The tutorial only points to the command; you start it with that button.",
			target: "rtl-run-sim",
			whenMissing: "Open the Commands panel and select Simulate counter. It writes counter.vcd when the Icarus Verilog tools are installed.",
		},
		{
			title: "Open counter.vcd",
			body: "After the simulation finishes, open the generated VCD in the editor to switch to the waveform viewer.",
			target: "network-files",
			whenMissing: "Run Simulate counter first so counter.vcd exists in the practice project.",
			action: "open-file",
			actionLabel: "Open counter.vcd",
			filePath: "counter.vcd",
		},
		{
			title: "Read the waveform view",
			body: "The viewer shows each selected signal over simulation time. The counter and testbench signals use hierarchical names; select the clock, reset, enable, and q output to see how the design responds.",
			target: "rtl-wave-view",
			whenMissing: "Open counter.vcd from the practice project to see the waveform viewer.",
		},
		{
			title: "Choose signals",
			body: "Use the signal list to search and add or remove traces. Start with clk, rst, en, and dut.q; turning off unrelated testbench signals makes the sequence easier to read.",
			target: "rtl-wave-signals",
			whenMissing: "Open the VCD file first; the signal list appears beside the waveform.",
		},
		{
			title: "Zoom and place the cursor",
			body: "Zoom and pan around clock edges, then click the plot to place a time cursor. Compare reset and enable changes with the counter value after each rising edge.",
			target: "rtl-wave-cursor",
			whenMissing: "Open the VCD file first; the plot and time controls appear in the waveform viewer.",
		},
		{
			title: "Read values and radix",
			body: "The values table shows each selected signal at the cursor. Change radix for binary or hexadecimal inspection. Fixed-point radix and its Q format are useful for fractional signals; this counter's q is an integer.",
			target: "rtl-wave-values",
			whenMissing: "Place a cursor in an open waveform to inspect signal values and radix choices.",
		},
		{
			title: "Open in GTKWave",
			body: "The built-in viewer works on its own. If GTKWave is installed and the GTKWave button switch is on in Settings, Open in GTKWave opens the same VCD in the external viewer.",
			target: "rtl-open-gtkwave",
			whenMissing: "Install GTKWave and enable the GTKWave button in Settings to show this optional control.",
		},
	],
};

export function tutorialTargetIds(kind: ContextualTutorialKind): string[] {
	return CONTEXTUAL_TUTORIALS[kind].flatMap((step) => step.target ? [step.target] : []);
}
