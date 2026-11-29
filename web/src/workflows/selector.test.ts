import { describe, expect, it } from "vitest";
import type { WorkflowItem } from "./selector.ts";
import { groupWorkflows, lastWorkflow, nextHighlightIndex, pickInitialWorkflow, workflowGroup } from "./selector.ts";

function wf(id: string, name: string, description?: string, steps: WorkflowItem["steps"] = []): WorkflowItem {
	return { id, name, ...(description ? { description } : {}), task: "", vars: {}, steps };
}

describe("workflowGroup", () => {
	it("classifies user, daily starters, examples, and evaluation workflows", () => {
		expect(workflowGroup(wf("workflow-1", "My flow"), true)).toBe("user");
		expect(workflowGroup(wf("custom-rtl", "Custom RTL"), false)).toBe("user");
		expect(workflowGroup(wf("vivado-feature", "Vivado feature"), true)).toBe("starters");
		expect(workflowGroup(wf("tutorial-counter", "Tutorial"), true)).toBe("starters");
		expect(workflowGroup(wf("zcu208-update", "ZCU208 base"), true)).toBe("examples");
		expect(workflowGroup(wf("pyrpl-change", "PyRPL"), true)).toBe("examples");
		expect(workflowGroup(wf("verilog-compare", "VerilogEval"), true)).toBe("eval");
		expect(workflowGroup(wf("cheap-first", "Raw then repair"), true)).toBe("eval");
		expect(workflowGroup(wf("custom-eval", "Custom eval", undefined, [{ id: "j", name: "Judge", type: "judge" }]), true)).toBe("eval");
		expect(workflowGroup(wf("verilog-compare", "VerilogEval"), false)).toBe("user");
	});
});

describe("groupWorkflows", () => {
	const sample: WorkflowItem[] = [
		wf("vivado-feature", "Vivado feature: RTL, testbench, sim, synth, timing", "Write or update Vivado RTL and check timing."),
		wf("zcu208-update", "ZCU208 base design update", "Edit the ZCU208 block design Tcl and HDL."),
		wf("workflow-1", "My AXI checker", "Verify AXI-Lite handshake."),
		wf("verilog-compare", "VerilogEval: harness against raw"),
	];

	it("orders non-empty groups and omits empty ones", () => {
		const groups = groupWorkflows(sample, "", true);
		expect(groups.map((g) => g.label)).toEqual(["Your workflows", "Daily starters", "Examples", "Evaluation"]);
		expect(groups[0]!.items.map((w) => w.id)).toEqual(["workflow-1"]);

		const noEvalOrUser = groupWorkflows(sample.filter((w) => w.id !== "workflow-1" && w.id !== "verilog-compare"), "", false);
		expect(noEvalOrUser.map((g) => g.label)).toEqual(["Daily starters", "Examples"]);
	});

	it("filters by name and description case-insensitively", () => {
		const byName = groupWorkflows(sample, "zcu208", true);
		expect(byName).toHaveLength(1);
		expect(byName[0]!.label).toBe("Examples");
		expect(byName[0]!.items.map((w) => w.id)).toEqual(["zcu208-update"]);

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
