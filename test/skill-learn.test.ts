import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SessionEvent } from "../src/shared/api.ts";
import {
	buildSkillDraftPrompt,
	extractTurnLearningContext,
	hasRecoveredCheck,
	proposeSkillFromTurn,
	saveLearnedSkill,
} from "../src/skill-learn.ts";
import { loadAgent } from "../src/agent.ts";

let tmpDir: string;
let agentDir: string;

beforeEach(async () => {
	tmpDir = await mkdtemp(path.join(os.tmpdir(), "skill-learn-test-"));
	agentDir = path.join(tmpDir, "agent");
	await mkdir(agentDir, { recursive: true });
	await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "Coder", tools: ["read_file"] }));
	await writeFile(path.join(agentDir, "prompt.md"), "Prompt.");
});

afterEach(async () => {
	await rm(tmpDir, { recursive: true, force: true });
});

describe("hasRecoveredCheck", () => {
	it("returns true only when a check failed and later passed", () => {
		expect(hasRecoveredCheck([])).toBe(false);
		expect(hasRecoveredCheck([{ tool: "compile", target: "a.v", passed: true }])).toBe(false);
		expect(hasRecoveredCheck([{ tool: "compile", target: "a.v", passed: false, error: "err" }])).toBe(false);
		expect(hasRecoveredCheck([
			{ tool: "compile", target: "a.v", passed: true },
			{ tool: "lint", target: "a.v", passed: false, error: "warn" },
		])).toBe(false);
		expect(hasRecoveredCheck([
			{ tool: "compile", target: "a.v", passed: false, error: "err" },
			{ tool: "compile", target: "a.v", passed: true },
		])).toBe(true);
	});
});

describe("proposeSkillFromTurn and saveLearnedSkill", () => {
	const events: SessionEvent[] = [
		{ type: "user", id: "u1", text: "Fix counter" },
		{ type: "step", id: "s1", tool: "compile", target: "cnt.v", status: "error", thinking: "", call: "compile cnt.v", result: "cnt.v:4: syntax error near always_ff" },
		{ type: "step", id: "s2", tool: "replace_lines", target: "cnt.v", status: "ok", thinking: "", call: "replace_lines cnt.v", result: "Updated cnt.v" },
		{ type: "proposal", id: "s2", path: "cnt.v", isNew: false, diff: [{ kind: "del", text: "always_ff", line: 4 }, { kind: "add", text: "always @(posedge clk)", line: 4 }], state: "accepted" },
		{ type: "step", id: "s3", tool: "compile", target: "cnt.v", status: "ok", thinking: "", call: "compile cnt.v", result: "0 errors" },
		{ type: "step", id: "s4", tool: "run_sim", target: "cnt.v tb.v", status: "ok", thinking: "", call: "run_sim cnt.v tb.v", result: "PASS: 3 checks" },
		{ type: "walkthrough", id: "w1", turn: 1, files: [{ path: "cnt.v", added: 1, removed: 1 }],
			checks: [{ tool: "compile", target: "cnt.v", passed: false }, { tool: "compile", target: "cnt.v", passed: true }, { tool: "run_sim", target: "cnt.v tb.v", passed: true }],
			verification: "passed", modelCalls: 1, toolCalls: 4, seconds: 1 },
	];

	it("builds a draft prompt containing the failing output, the fix, and the passing check", () => {
		const ctx = extractTurnLearningContext(events);
		expect(ctx).not.toBeNull();
		const prompt = buildSkillDraftPrompt(ctx!);
		expect(prompt).toContain("syntax error near always_ff");
		expect(prompt).toContain("always @(posedge clk)");
		expect(prompt).toContain("0 errors");
	});

	it("makes one model call, parses the draft, and saves it turned off with session/turn provenance", async () => {
		let calls = 0;
		const fetchFn: typeof fetch = async () => {
			calls++;
			return new Response(JSON.stringify({
				choices: [{
					message: {
						content: JSON.stringify({
							name: "iverilog-always-ff",
							description: "Load when using Icarus Verilog without -g2012.",
							rule: "Use always @(posedge clk) instead of always_ff when targeting plain Verilog-2001.",
						}),
					},
				}],
			}), { status: 200, headers: { "content-type": "application/json" } });
		};

		const draft = await proposeSkillFromTurn({
			events,
			sessionId: "sess-42",
			turn: 1,
			server: { baseUrl: "http://127.0.0.1:9999/v1", model: "test-model" },
			fetchFn,
		});
		expect(calls).toBe(1);
		expect(draft.name).toBe("iverilog-always-ff");
		expect(draft.description).toContain("Icarus Verilog");
		expect(draft.text).toContain("sess-42");
		expect(draft.text).toContain("turn 1");

		const shared = path.join(tmpDir, "home-skills");
		await saveLearnedSkill(agentDir, draft, shared);
		const saved = await readFile(path.join(shared, "iverilog-always-ff.md"), "utf8");
		expect(saved).toContain("always: false");
		const loaded = await loadAgent(agentDir, { globalSkillDirs: [shared] });
		// Must be turned off for the agent until the user turns it on.
		expect(loaded.specs.some((s) => s.name === "use_skill")).toBe(false);
	});

	it("throws on a failed model call and writes nothing", async () => {
		const fetchFn: typeof fetch = async () => new Response("Model down", { status: 503 });
		await expect(proposeSkillFromTurn({
			events,
			sessionId: "sess-42",
			turn: 1,
			server: { baseUrl: "http://127.0.0.1:9999/v1", model: "test-model" },
			fetchFn,
		})).rejects.toThrow(/503/);
		await expect(readFile(path.join(agentDir, "skills", "iverilog-always-ff.md"), "utf8")).rejects.toThrow();
	});
});
