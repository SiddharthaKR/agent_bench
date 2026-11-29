import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { WorkflowItem } from "./selector.ts";
import { WorkflowSelector } from "./WorkflowSelector.tsx";

const workflows: WorkflowItem[] = [
	{ id: "workflow-1", name: "My flow", description: "Custom steps", task: "", vars: {}, steps: [] },
	{ id: "vivado-feature", name: "Vivado feature", description: "RTL, sim, synth", task: "", vars: {}, steps: [] },
	{ id: "zcu208-update", name: "ZCU208 base design update", description: "ZCU208 BD Tcl", task: "", vars: {}, steps: [] },
	{ id: "verilog-compare", name: "VerilogEval: harness against raw", task: "", vars: {}, steps: [] },
];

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
