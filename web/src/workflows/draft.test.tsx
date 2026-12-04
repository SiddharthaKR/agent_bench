import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { DraftNewCommand, Workflow, WorkflowPlanMessage } from "../../../src/shared/api.ts";
import {
	BYO_DRAFT_TEMPLATES,
	DraftBanner,
	acceptDraftCommand,
	createDraftState,
	discardDraftState,
	recentPlanningMessages,
	removeDraftCommand,
	reviewedDraftGoal,
	saveDraftWorkflow,
} from "./draft.tsx";

it("carries user decisions into the draft and bounds planning history by whole exchanges", () => {
	const user: WorkflowPlanMessage = { role: "user", content: "x".repeat(6000) };
	const assistant: WorkflowPlanMessage = { role: "assistant", content: "y".repeat(6000) };
	const latest: WorkflowPlanMessage = { role: "user", content: "Keep lint ahead of simulation." };
	const recent = recentPlanningMessages([user, assistant, user, assistant, latest]);
	expect(recent).toEqual([user, assistant, latest]);
	expect(reviewedDraftGoal([{ role: "assistant", content: "Run synthesis." }, latest], "Skip synthesis.")).toContain(
		"AI suggestion: Run synthesis.\n\nUser: Keep lint ahead of simulation.\n\nLatest user instruction: Skip synthesis.",
	);
	expect(reviewedDraftGoal([], " Check RTL ")).toBe("Check RTL");
});

const sampleWorkflow: Workflow = {
	id: "draft-lint",
	name: "Draft lint",
	task: "Lint design",
	vars: {},
	steps: [
		{ id: "rtl", name: "Write RTL", type: "agent", agent: "fpga", task: "{task}" },
		{ id: "lint", name: "Lint", type: "command", projectCommand: "verilator_lint" },
	],
};

const sampleCommands: DraftNewCommand[] = [
	{ name: "verilator_lint", command: "verilator --lint-only top.sv", description: "Lint SV" },
	{ name: "extra_cmd", command: "echo hi", description: "Extra" },
];

describe("workflow draft UI", () => {
	it("renders Draft — not saved banner with Accept and Remove for each new command", () => {
		const draft = createDraftState(sampleWorkflow, sampleCommands);
		const html = renderToStaticMarkup(
			<DraftBanner
				draft={draft}
				busy={false}
				onAccept={() => {}}
				onRemove={() => {}}
				onSave={() => {}}
				onDiscard={() => {}}
			/>,
		);
		expect(html).toContain("Draft — not saved");
		expect(html).toContain("verilator_lint");
		expect(html).toContain("verilator --lint-only top.sv");
		expect(html).toContain("Accept");
		expect(html).toContain("Remove");
		expect(html).toContain("Save");
		expect(html).toContain("Discard");
	});

	it("accepts and removes new commands and updates step references on remove", () => {
		let draft = createDraftState(sampleWorkflow, sampleCommands);
		draft = acceptDraftCommand(draft, "verilator_lint");
		expect(draft.newCommands.find((c) => c.name === "verilator_lint")?.accepted).toBe(true);

		draft = removeDraftCommand(draft, "verilator_lint");
		expect(draft.newCommands.map((c) => c.name)).toEqual(["extra_cmd"]);
		expect(draft.workflow.steps[1]).toMatchObject({ type: "command", projectCommand: "" });
	});

	it("assigns a collision-free id to a new draft instead of replacing an existing workflow", () => {
		const workflow = { ...sampleWorkflow, id: "existing" };
		const draft = createDraftState(workflow, [], "", undefined, ["existing", "existing-2"]);
		expect(draft.workflow.id).toBe("existing-3");
	});

	it("keeps a suffixed id within the 64-character workflow id limit", () => {
		const id = "x".repeat(64);
		const draft = createDraftState({ ...sampleWorkflow, id }, [], "", undefined, [id]);
		expect(draft.workflow.id).not.toBe(id);
		expect(draft.workflow.id.length).toBeLessThanOrEqual(64);
	});

	it("writes nothing when discarded", () => {
		const draft = createDraftState(sampleWorkflow, sampleCommands);
		const saveWorkflow = vi.fn(async () => {});
		const addCommand = vi.fn(async () => {});
		const cleared = discardDraftState(draft);
		expect(cleared).toBeUndefined();
		expect(saveWorkflow).not.toHaveBeenCalled();
		expect(addCommand).not.toHaveBeenCalled();
	});

	it("writes only accepted commands to project.json and saves the workflow on Save", async () => {
		let draft = createDraftState(sampleWorkflow, sampleCommands);
		draft = acceptDraftCommand(draft, "verilator_lint");
		const saveWorkflow = vi.fn(async () => {});
		const addCommand = vi.fn(async () => {});

		await saveDraftWorkflow(draft, { saveWorkflow, addCommand });

		expect(addCommand).toHaveBeenCalledTimes(1);
		expect(addCommand).toHaveBeenCalledWith({
			name: "verilator_lint",
			run: "verilator --lint-only top.sv",
			label: "Lint SV",
		});
		expect(saveWorkflow).toHaveBeenCalledTimes(1);
		expect(saveWorkflow).toHaveBeenCalledWith(draft.workflow);
	});

	it("rejects a referenced command until it is accepted, before writing anything", async () => {
		const draft = createDraftState(sampleWorkflow, sampleCommands);
		const saveWorkflow = vi.fn(async () => {});
		const addCommand = vi.fn(async () => {});

		await expect(saveDraftWorkflow(draft, { saveWorkflow, addCommand })).rejects.toThrow(/accept or remove/i);
		expect(addCommand).not.toHaveBeenCalled();
		expect(saveWorkflow).not.toHaveBeenCalled();
	});

	it("rejects a command step left blank by Remove before writing anything", async () => {
		let draft = createDraftState(sampleWorkflow, sampleCommands);
		draft = acceptDraftCommand(draft, "verilator_lint");
		draft = removeDraftCommand(draft, "verilator_lint");
		const saveWorkflow = vi.fn(async () => {});
		const addCommand = vi.fn(async () => {});

		await expect(saveDraftWorkflow(draft, { saveWorkflow, addCommand })).rejects.toThrow(/command step.*command|command.*blank/i);
		expect(addCommand).not.toHaveBeenCalled();
		expect(saveWorkflow).not.toHaveBeenCalled();
	});

	it("provides bring-your-own workflow prompt templates for Draft with AI", () => {
		expect(BYO_DRAFT_TEMPLATES.length).toBeGreaterThanOrEqual(4);
		for (const tpl of BYO_DRAFT_TEMPLATES) {
			expect(tpl.label.trim().length).toBeGreaterThan(0);
			expect(tpl.prompt.trim().length).toBeGreaterThan(20);
		}
	});
});
