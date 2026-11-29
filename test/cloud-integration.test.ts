import path from "node:path";
import { expect, it } from "vitest";
import { loadAgent } from "../src/agent.ts";
import { redactMessage, unredactMessage } from "../src/cloud/redact.ts";

it("offers cloud only when enabled and listed by the agent", async () => {
	for (const id of ["fpga", "general", "dpu", "testbench"]) {
		const dir = path.resolve("agents", id);
		expect((await loadAgent(dir)).specs.some(t => t.name === "ask_cloud")).toBe(false);
		const enabled = await loadAgent(dir, { cloud: { enabled: true, provider: "gemini" } });
		expect(enabled.specs.some(t => t.name === "ask_cloud")).toBe(id !== "testbench");
	}
});
it("protects dotted hosts, IPv6, root paths and literal placeholders", () => {
	const source = "HOST_1 build.lab.example fd00::123 /private";
	const result = redactMessage(source, { hosts: [], folders: [], signals: [], modules: [] });
	expect(result.redacted).toBe("HOST_1 HOST_2 HOST_3 PATH_1");
	expect(unredactMessage(result.redacted, result.mapping)).toBe(source);
});
