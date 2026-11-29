import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadAgent } from "../src/agent.ts";
import { questionReader } from "../src/cli-question.ts";
import { createQuestionHandler } from "../src/tools/ask_user.ts";
import type { Question, ToolContext } from "../src/types.ts";

let workspace: string;
beforeEach(async () => { workspace = await mkdtemp(path.join(os.tmpdir(), "cloud-tool-")); });
afterEach(async () => { await rm(workspace, { recursive: true, force: true }); });

async function setup(policy?: string) {
	if (policy) await writeFile(path.join(workspace, "project.json"), JSON.stringify({ cloudPolicy: policy }));
	const send = vi.fn(async (_config: unknown, text: string) => text);
	const config = { enabled: true, provider: "gemini" as const, redaction: { words: ["Customer"] } };
	const { specs } = await loadAgent(path.resolve("agents/general"), { cloud: config, sendCloud: send });
	const spec = specs.find(tool => tool.name === "ask_cloud");
	expect(spec).toBeDefined();
	const run = (answer?: (q: Question) => Promise<string | undefined>) => spec!.run({ question: "Help Customer", context: "at 0x123" }, { workspace, onQuestion: answer } as ToolContext);
	const log = () => readFile(path.join(workspace, ".agentbench/cloud-log.jsonl"), "utf8");
	return { send, run, log };
}
it("offers the helper only to enabled and selected agents", async () => {
	for (const agent of ["general", "dpu", "fpga"]) {
		const dir = path.resolve("agents", agent);
		expect((await loadAgent(dir)).specs.map(s => s.name)).not.toContain("ask_cloud");
		expect((await loadAgent(dir, { cloud: { enabled: true, provider: "gemini" } })).specs.map(s => s.name)).toContain("ask_cloud");
	}
	expect((await loadAgent(path.resolve("agents/general"), { cloud: { enabled: true, provider: "gemini" }, overrides: { tools: ["read_file"] } })).specs.map(s => s.name)).not.toContain("ask_cloud");
});
it.each([undefined, "ask"])("previews the exact request and restores the reply under %s", async policy => {
	const { send, run, log } = await setup(policy);
	const result = await run(async q => {
		expect(q.previewText).toBe("Help WORD_1\n\nat ADDR_1");
		expect(send).not.toHaveBeenCalled();
		return "Send";
	});
	expect(result).toEqual({ ok: true, text: "Help Customer\n\nat 0x123" });
	const record = JSON.parse(await log());
	expect(record).toMatchObject({ provider: "gemini", text: send.mock.calls[0]![1], replyLength: send.mock.calls[0]![1].length });
	expect(Date.parse(record.time)).toBeGreaterThan(0);
	expect(await log()).not.toContain("Customer");
});
it("sends the exact edited preview and logs the edit", async () => {
	const { run, log } = await setup();
	const edited = "  Only WORD_1?\n";
	expect(await run(async () => JSON.stringify({ edit: edited }))).toEqual({ ok: true, text: "  Only Customer?\n" });
	expect(JSON.parse(await log()).text).toBe(edited);
});
it.each(["Cancel", undefined, "yes"])("fails closed for %s", async answer => {
	const { send, run, log } = await setup();
	expect((await run(async () => answer)).ok).toBe(false);
	expect(send).not.toHaveBeenCalled();
	await expect(log()).rejects.toMatchObject({ code: "ENOENT" });
});
it.each(["never", "invalid"])("refuses before preview or send for policy %s", async policy => {
	const { send, run } = await setup(policy);
	const preview = vi.fn();
	expect((await run(preview)).ok).toBe(false);
	expect(send).not.toHaveBeenCalled();
	expect(preview).not.toHaveBeenCalled();
});
it("logs automatic sends and failed provider attempts", async () => {
	const { send, run, log } = await setup("auto");
	const preview = vi.fn();
	expect((await run(preview)).ok).toBe(true);
	send.mockRejectedValueOnce(new Error("transport failure"));
	expect((await run(preview)).ok).toBe(false);
	expect(preview).not.toHaveBeenCalled();
	expect((await log()).trim().split("\n").map(line => JSON.parse(line).replyLength)).toEqual([send.mock.calls[0]![1].length, 0]);
});
it("previews even after the ordinary question budget is exhausted", async () => {
	const q = { kind: "cloud_preview" as const, question: "Send?", previewText: "Hidden as WORD_1" };
	const reader = vi.fn().mockResolvedValueOnce("edit").mockResolvedValueOnce("Revised WORD_1");
	const handler = createQuestionHandler({ maxQuestions: 0, onQuestion: questionReader(true, reader) });
	expect(await handler.ask(q)).toBe(JSON.stringify({ edit: "Revised WORD_1" }));
	expect(reader.mock.calls[0]![0]).toContain(q.previewText);
});
