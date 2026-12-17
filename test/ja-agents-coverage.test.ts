import { expect, test } from "vitest";
import { readAgentDetail } from "../src/agent-store.ts";
import { jaAgentText } from "../web/src/ja-agents.ts";

test("every tool summary and skill description of General and FPGA has a Japanese entry", async () => {
	const missing: string[] = [];
	for (const id of ["general", "fpga"]) {
		const agent = await readAgentDetail("agents", id);
		const listed = agent.tools.filter((tool) => tool.enabled || ["vivado_build", "vivado_job", "vivado_report", "run_shell"].includes(tool.name));
		for (const tool of listed) if (!jaAgentText[tool.summary]) missing.push(`${id} tool ${tool.name}`);
		for (const skill of agent.skills) if (!jaAgentText[skill.description]) missing.push(`${id} skill ${skill.name}`);
	}
	expect(missing).toEqual([]);
});
