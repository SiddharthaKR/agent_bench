import { describe, expect, it } from "vitest";
import type { Workflow } from "../../../src/shared/api.ts";
import { groupWorkflows, lastWorkflow, nextHighlightIndex, pickInitialWorkflow, workflowGroup } from "./selector.ts";

function wf(id: string, name: string, group?: Workflow["group"], description?: string): Workflow {
	return { id, name, ...(group ? { group } : {}), ...(description ? { description } : {}), task: "", vars: {}, steps: [] };
}

describe("workflowGroup", () => {
	it("reads workflow.group and defaults missing group to yours", () => {
		expect(workflowGroup(wf("workflow-1", "My flow"))).toBe("yours");
		expect(workflowGroup(wf("custom-rtl", "Custom RTL", "yours"))).toBe("yours");
		expect(workflowGroup(wf("vivado-feature", "Vivado feature", "starters"))).toBe("starters");
		expect(workflowGroup(wf("rfsoc-update", "RFSoC board base", "examples"))).toBe("examples");
		expect(workflowGroup(wf("verilog-compare", "VerilogEval", "evaluation"))).toBe("evaluation");
	});
});

describe("groupWorkflows", () => {
	const sample: Workflow[] = [
		wf("vivado-feature", "Vivado feature: RTL, testbench, sim, synth, timing", "starters", "Write or update Vivado RTL and check timing."),
		wf("rfsoc-update", "RFSoC board base design update", "examples", "Edit the RFSoC board block design Tcl and HDL."),
		wf("workflow-1", "My AXI checker", "yours", "Verify AXI-Lite handshake."),
		wf("unclassified", "No group yet"),
		wf("verilog-compare", "VerilogEval: harness against raw", "evaluation"),
	];

	it("orders non-empty groups and omits empty ones", () => {
		const groups = groupWorkflows(sample, "", true);
		expect(groups.map((g) => g.label)).toEqual(["Your workflows", "Daily starters", "Examples", "Evaluation"]);
		expect(groups[0]!.items.map((w) => w.id)).toEqual(["workflow-1", "unclassified"]);

		const noEval = groupWorkflows(sample, "", false);
		expect(noEval.map((g) => g.label)).toEqual(["Your workflows", "Daily starters", "Examples"]);
	});

	it("filters by name and description case-insensitively", () => {
		const byName = groupWorkflows(sample, "rfsoc", true);
		expect(byName).toHaveLength(1);
		expect(byName[0]!.label).toBe("Examples");
		expect(byName[0]!.items.map((w) => w.id)).toEqual(["rfsoc-update"]);

		const byDesc = groupWorkflows(sample, "handshake", true);
		expect(byDesc).toHaveLength(1);
		expect(byDesc[0]!.label).toBe("Your workflows");
		expect(byDesc[0]!.items.map((w) => w.id)).toEqual(["workflow-1"]);
	});
});

describe("nextHighlightIndex", () => {
	it("cycles through items with ArrowDown and ArrowUp", () => {
		expect(nextHighlightIndex(-1, 0, "ArrowDown")).toBe(-1);
		expect(nextHighlightIndex(-1, 3, "ArrowDown")).toBe(0);
		expect(nextHighlightIndex(2, 3, "ArrowDown")).toBe(0);
		expect(nextHighlightIndex(-1, 3, "ArrowUp")).toBe(2);
		expect(nextHighlightIndex(0, 3, "ArrowUp")).toBe(2);
		expect(nextHighlightIndex(2, 3, "ArrowUp")).toBe(1);
	});
});

describe("pickInitialWorkflow and lastWorkflow", () => {
	it("picks remembered workflow if present, otherwise falls back to first", () => {
		const list = [{ id: "a" }, { id: "b" }];
		expect(pickInitialWorkflow(list, "b")).toBe("b");
		expect(pickInitialWorkflow(list, "missing")).toBe("a");
		expect(pickInitialWorkflow([], "b")).toBe("");
	});

	it("stores and retrieves per-project workflow in localStorage and tolerates errors", () => {
		const store = new Map<string, string>();
		const prev = (globalThis as { localStorage?: unknown }).localStorage;
		(globalThis as { localStorage?: unknown }).localStorage = {
			getItem: (k: string) => store.get(k) ?? null,
			setItem: (k: string, v: string) => { store.set(k, v); },
		};
		try {
			expect(lastWorkflow("/proj/a", "vivado-feature")).toBe("vivado-feature");
			expect(lastWorkflow("/proj/a")).toBe("vivado-feature");
			expect(lastWorkflow("/proj/b")).toBeNull();
		} finally {
			(globalThis as { localStorage?: unknown }).localStorage = prev;
		}

		(globalThis as { localStorage?: unknown }).localStorage = {
			getItem: () => { throw new Error("blocked"); },
			setItem: () => { throw new Error("blocked"); },
		};
		try {
			expect(lastWorkflow("/proj/a", "x")).toBeNull();
			expect(lastWorkflow("/proj/a")).toBeNull();
		} finally {
			(globalThis as { localStorage?: unknown }).localStorage = prev;
		}
	});
});
