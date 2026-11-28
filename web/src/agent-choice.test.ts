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
