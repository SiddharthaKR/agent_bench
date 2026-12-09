import { expect, it } from "vitest";
import { changeStepType, setAgentRetrySetting, setAgentSetting, setStepSwitch, setStepTools, stepStatus } from "./logic.ts";
import type { AgentStep } from "../../../src/shared/api.ts";
const step: AgentStep = { id: "one", name: "One", type: "agent", agent: "fpga", task: "Work" };
it("stores only off switches and preserves the disabled state across step types", () => {
	const off = setStepSwitch(setStepSwitch(step, "ipPins", false), "enabled", false);
	expect(JSON.parse(JSON.stringify(off))).toMatchObject({ enabled: false, ipPins: false });
	const command = changeStepType(off, "command", "");
	expect(command).toHaveProperty("enabled", false);
	expect(command).not.toHaveProperty("ipPins");
	expect(setStepSwitch(command, "enabled", true)).not.toHaveProperty("enabled");
	expect(setStepSwitch(off, "ipPins", true)).not.toHaveProperty("ipPins");
});
it("stores compileAfterEdit only when false and clears it when turned back on", () => {
	const off = setStepSwitch(step, "compileAfterEdit", false);
	expect(JSON.parse(JSON.stringify(off))).toMatchObject({ compileAfterEdit: false });
	expect(setStepSwitch(off, "compileAfterEdit", true)).not.toHaveProperty("compileAfterEdit");
	expect(changeStepType(off, "command", "")).not.toHaveProperty("compileAfterEdit");
});
it("shows disabled steps distinctly from steps skipped by a partial run", () => {
	expect(stepStatus("skipped", false).text).toBe("Skipped (disabled)");
	expect(stepStatus("skipped").text).toBe("Skipped");
});
it("keeps retry task when editing settings and serializing the workflow step", () => {
	const retry = { task: "Repair {design}", protect: ["{design}"] };
	const edited = setStepTools(setAgentSetting({ ...step, protect: ["spec.md"], retry }, "model", "local"), ["read_file"]);
	expect(JSON.parse(JSON.stringify(edited)).retry).toEqual(retry);
	expect(JSON.parse(JSON.stringify(edited)).protect).toEqual(["spec.md"]);
});
it("sets overrides and removes empty values instead of storing defaults", () => {
	const model = setAgentSetting(step, "model", "local-model");
	expect(model.model).toBe("local-model");
	expect(setAgentSetting(model, "model", " ")).not.toHaveProperty("model");
	expect(setAgentSetting(step, "temperature", "0").temperature).toBe(0);
	expect(setAgentSetting(step, "maxTurns", "12").maxTurns).toBe(12);
	expect(setAgentSetting(step, "maxSeconds", "300").maxSeconds).toBe(300);
	expect(setAgentSetting({ ...step, maxSeconds: 120 }, "maxSeconds", "")).not.toHaveProperty("maxSeconds");
	expect(setAgentSetting({ ...step, temperature: 1 }, "temperature", "")).not.toHaveProperty("temperature");
});
it("saves and clears fallback settings independently of the primary route and other retry settings", () => {
	const primary = { ...step, server: "main", model: "small", retry: { task: "Repair {design}" } };
	const withServer = setAgentRetrySetting(primary, "server", " backup ");
	const withModel = setAgentRetrySetting(withServer, "model", "larger");
	const withTime = setAgentRetrySetting(withModel, "maxSeconds", "90");
	expect(JSON.parse(JSON.stringify(withTime))).toMatchObject({
		server: "main", model: "small",
		retry: { task: "Repair {design}", server: "backup", model: "larger", maxSeconds: 90 },
	});
	expect(setAgentRetrySetting(withTime, "model", "").retry).toEqual({ task: "Repair {design}", server: "backup", maxSeconds: 90 });
	expect(setAgentRetrySetting(withTime, "server", "").retry).toEqual({ task: "Repair {design}", model: "larger", maxSeconds: 90 });
	expect(setAgentRetrySetting(setAgentRetrySetting(step, "model", "larger"), "model", "")).not.toHaveProperty("retry");
});
it("removes tools for the agent default when all are unchecked", () => {
	expect(setStepTools(step, ["read_file"]).tools).toEqual(["read_file"]);
	expect(setStepTools({ ...step, tools: ["read_file"] }, [])).not.toHaveProperty("tools");
});
