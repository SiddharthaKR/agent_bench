import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Workflow, WorkflowStarter } from "../../../src/shared/api.ts";
import { WorkflowSelector } from "./WorkflowSelector.tsx";

const workflows: Workflow[] = [
	{ id: "workflow-1", name: "My flow", group: "yours", description: "Custom steps", task: "", vars: {}, steps: [] },
	{ id: "vivado-feature", name: "Vivado feature", group: "starters", description: "RTL, sim, synth", task: "", vars: {}, steps: [] },
	{ id: "rfsoc-update", name: "RFSoC board base design update", group: "examples", description: "RFSoC board BD Tcl", task: "", vars: {}, steps: [] },
	{ id: "verilog-compare", name: "VerilogEval: harness against raw", group: "evaluation", task: "", vars: {}, steps: [] },
];
const starters: WorkflowStarter[] = [{ id: "debug", name: "Debug: reproduce, then fix", description: "Prove failure before repair", workflow: workflows[0]! }];

describe("WorkflowSelector", () => {
	it("shows the selected workflow name when closed", () => {
		const html = renderToStaticMarkup(
			<WorkflowSelector workflows={workflows} selectedId="vivado-feature" evalLoaded={true} onSelect={() => {}} />,
		);
		expect(html).toContain("Vivado feature");
		expect(html).toContain('aria-expanded="false"');
		expect(html).not.toContain('role="listbox"');
	});

	it("renders search box and non-empty groups when open", () => {
		const html = renderToStaticMarkup(
			<WorkflowSelector workflows={workflows} selectedId="vivado-feature" evalLoaded={true} initiallyOpen={true} onSelect={() => {}} />,
		);
		expect(html).toContain('aria-expanded="true"');
		expect(html).toContain('role="listbox"');
		expect(html).toContain("Search workflows");
		expect(html).toContain("Your workflows");
		expect(html).toContain("Daily starters");
		expect(html).toContain("Examples");
		expect(html).toContain("Evaluation");
		expect(html).toContain('aria-selected="true"');
	});

	it("shows opt-in workflow starters with descriptions without adding them to normal groups", () => {
		const html = renderToStaticMarkup(
			<WorkflowSelector workflows={workflows} starters={starters} selectedId="vivado-feature" evalLoaded={true} initiallyOpen={true} onSelect={() => {}} onAddStarter={() => {}} />,
		);
		expect(html).toContain("Add a starter…");
		expect(html).toContain("Debug: reproduce, then fix");
		expect(html).toContain("Prove failure before repair");
	});

	it("omits Evaluation group when eval plug-in is not loaded", () => {
		const html = renderToStaticMarkup(
			<WorkflowSelector
				workflows={workflows.filter((w) => w.id !== "verilog-compare")}
				selectedId="vivado-feature"
				evalLoaded={false}
				initiallyOpen={true}
				onSelect={() => {}}
			/>,
		);
		expect(html).not.toContain("Evaluation");
	});
});
