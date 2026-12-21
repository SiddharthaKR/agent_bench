import { expect, it } from "vitest";
import { pickAgent } from "./agent-choice.ts";

const agents = [{ id: "fpga" }, { id: "general" }, { id: "verifier" }];

it("keeps the user's saved agent, otherwise starts with General", () => {
	expect(pickAgent(agents, "fpga")).toBe("fpga");
	expect(pickAgent(agents, "")).toBe("general");
	expect(pickAgent(agents, "deleted-agent")).toBe("general");
	expect(pickAgent([{ id: "fpga" }], "")).toBe("fpga");
	expect(pickAgent([], "")).toBe("");
});

// REL3-F: FPGA Factory is one Work choice backed by the real fpga agent and a separate session flag.
import { FACTORY_CHOICE, sessionChoice, workChoices } from "./agent-choice.ts";
import { rememberedSession } from "./work/preferences.ts";

const withFactory = [{ id: "general", name: "General", tools: ["read_file"] }, { id: "fpga", name: "FPGA agent", tools: ["read_file", "run_workflow"] }];

it.each(["en", "ja"] as const)("offers FPGA Factory once, after the FPGA agent, when it can run (%s)", (language) => {
	const choices = workChoices(withFactory, FACTORY_CHOICE, language);
	expect(choices.map((c) => c.value)).toEqual(["general", "fpga", FACTORY_CHOICE]);
	expect(choices.at(-1)).toMatchObject({ label: language === "ja" ? "FPGA ファクトリー" : "FPGA Factory", disabled: false });
	expect(pickAgent(withFactory, FACTORY_CHOICE)).toBe(FACTORY_CHOICE);
});

it("maps the choice to the real agent and a factory flag, never a synthetic agent id", () => {
	expect(sessionChoice(FACTORY_CHOICE)).toEqual({ agent: "fpga", factory: true });
	expect(sessionChoice("fpga")).toEqual({ agent: "fpga" });
	expect(sessionChoice("general")).toEqual({ agent: "general" });
	// The value cannot be an agent folder name, so a custom agent cannot collide with it.
	expect(/^[A-Za-z0-9_-]+$/.test(FACTORY_CHOICE)).toBe(false);
});

it("keeps a saved Factory choice visible and disabled when it cannot run, instead of becoming an editing session", () => {
	const noWorkflow = [{ id: "general", name: "General", tools: [] }, { id: "fpga", name: "My FPGA", tools: ["read_file", "write_file"] }];
	expect(pickAgent(noWorkflow, FACTORY_CHOICE)).toBe(FACTORY_CHOICE);
	expect(workChoices(noWorkflow, FACTORY_CHOICE, "en").at(-1)).toMatchObject({ value: FACTORY_CHOICE, label: "FPGA Factory (unavailable)", disabled: true });
	expect(workChoices(noWorkflow, "general", "en").some((c) => c.value === FACTORY_CHOICE)).toBe(false);
	expect(workChoices(noWorkflow, FACTORY_CHOICE, "ja").at(-1)?.label).toBe("FPGA ファクトリー（利用不可）");
});

it("never restores a remembered ordinary session for a Factory choice, or the reverse", () => {
	const rows = [{ id: "plain", factory: undefined }, { id: "made", factory: true }];
	expect(rememberedSession(rows, "plain", true)).toBeNull();
	expect(rememberedSession(rows, "made", true)).toBe("made");
	expect(rememberedSession(rows, "made", false)).toBeNull();
	expect(rememberedSession(rows, "plain", false)).toBe("plain");
	expect(rememberedSession(rows, "plain")).toBe("plain");
});
