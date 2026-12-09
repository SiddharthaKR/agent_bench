import { describe, expect, it } from "vitest";
import { defaultAnswersForStarter, pickInitialStarter, summarizeDryRun, type StarterInfo } from "./starters.ts";

const sampleStarters: StarterInfo[] = [
	{
		id: "vivado-new",
		label: "New Vivado project",
		summary: "New project",
		fields: [
			{ name: "name", label: "Project name", kind: "text", defaultValue: "fpga_proj" },
			{ name: "top", label: "Top module", kind: "text", defaultValue: "fpga_top" },
		],
	},
	{
		id: "git-hdl-repo",
		label: "Git HDL repository",
		summary: "Git HDL",
		fields: [{ name: "module", label: "Module", kind: "text", defaultValue: "top" }],
	},
];

describe("starters UI helpers", () => {
	it("picks suggested starter when present, otherwise first starter", () => {
		expect(pickInitialStarter(sampleStarters, "git-hdl-repo")).toBe("git-hdl-repo");
		expect(pickInitialStarter(sampleStarters, null)).toBe("vivado-new");
		expect(pickInitialStarter(sampleStarters, "unknown")).toBe("vivado-new");
	});

	it("builds default answers and applies detected overrides", () => {
		expect(defaultAnswersForStarter(sampleStarters[0]!, { top: "my_top" })).toEqual({
			name: "fpga_proj",
			top: "my_top",
		});
		expect(defaultAnswersForStarter(sampleStarters[1]!, { hdlModules: ["fifo_sync"] })).toEqual({
			module: "fifo_sync",
		});
	});

	it("defaults the factory project part select to the blank placeholder choice", () => {
		const factory: StarterInfo = {
			id: "factory-project",
			label: "Factory project",
			summary: "Empty",
			fields: [{ name: "part", label: "Part preset", kind: "select", defaultValue: "" }],
		};
		expect(pickInitialStarter([factory], "factory-project")).toBe("factory-project");
		expect(defaultAnswersForStarter(factory)).toEqual({ part: "" });
	});

	it("summarizes dry run file counts", () => {
		expect(summarizeDryRun([
			{ path: "a", status: "create" },
			{ path: "b", status: "exists" },
			{ path: "c", status: "create" },
		])).toEqual({ toCreate: 2, existing: 1 });
	});
});
