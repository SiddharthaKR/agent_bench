import { expect, it } from "vitest";
import { proposeSkillFromTurn } from "../src/skill-learn.ts";
import type { SessionEvent } from "../src/shared/api.ts";

// Same turn as in skill-learn.test.ts: a failing compile, an edit, then the compile passing.
const events: SessionEvent[] = [
	{ type: "user", id: "u1", text: "Fix counter" },
	{ type: "step", id: "s1", tool: "compile", target: "cnt.v", status: "error", thinking: "", call: "compile cnt.v", result: "cnt.v:4: syntax error near always_ff" },
	{ type: "step", id: "s2", tool: "replace_lines", target: "cnt.v", status: "ok", thinking: "", call: "replace_lines cnt.v", result: "Updated cnt.v" },
	{ type: "proposal", id: "s2", path: "cnt.v", isNew: false, diff: [{ kind: "del", text: "always_ff", line: 4 }, { kind: "add", text: "always @(posedge clk)", line: 4 }], state: "accepted" },
	{ type: "step", id: "s3", tool: "compile", target: "cnt.v", status: "ok", thinking: "", call: "compile cnt.v", result: "0 errors" },
];

it("reads a draft when a thinking model puts <think> before the JSON (Qwen style)", async () => {
	const json = JSON.stringify({ name: "no-always-ff", description: "Load for plain Verilog.", rule: "Use always @(posedge clk)." });
	const fetchFn: typeof fetch = async () => new Response(JSON.stringify({
		choices: [{ message: { content: `<think>The rule {maybe} is about always_ff.</think>\n${json}` } }],
	}), { headers: { "content-type": "application/json" } });
	const draft = await proposeSkillFromTurn({ events, sessionId: "s", turn: 1, server: { baseUrl: "http://x/v1", model: "m" }, fetchFn });
	expect(draft.name).toBe("no-always-ff");
});
