import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createCloudTool } from "../src/cloud/tool.ts";
import { sendCloud } from "../src/cloud/providers.ts";
import type { ToolContext } from "../src/types.ts";
import type { CloudConfig } from "../src/shared/cloud.ts";

let workspace: string;
const answer = vi.fn<NonNullable<ToolContext["onQuestion"]>>();
const exec = vi.fn<ToolContext["exec"]>();
const http = vi.fn<typeof fetch>();
let config: CloudConfig;
let ctx: ToolContext;
const ask = () => createCloudTool(config, undefined, (cfg, text, options) => sendCloud(cfg, text, { ...options, fetch: http, runner: exec })).run({ question: "Check 0x1234", context: "Why?" }, ctx);
const log = () => readFile(path.join(workspace, ".agentbench/cloud-log.jsonl"), "utf8");
const policy = (cloudPolicy: string) => writeFile(path.join(workspace, "project.json"), JSON.stringify({ cloudPolicy }));
beforeEach(async () => {
	vi.resetAllMocks();
	workspace = await mkdtemp(path.join(tmpdir(), "cloud-test-"));
	config = { provider: "copilot-cli" };
	ctx = { workspace, commands: { compile: [], simulate: [] }, exec, onQuestion: answer };
});
afterEach(async () => { vi.unstubAllEnvs(); await rm(workspace, { recursive: true, force: true }); });

it("shows the exact preview, sends the edit from an empty temporary directory, restores and logs", async () => {
	answer.mockImplementation(async q => {
		expect(q.previewText).toBe("Check ADDR_1\n\nWhy?");
		return JSON.stringify({ edit: q.previewText + " edited " });
	});
	let cwd = "";
	exec.mockImplementation(async (command, args, options) => {
		cwd = options.cwd;
		expect(command).toBe("copilot");
		expect(await readdir(cwd)).toEqual([]);
		expect(args).toContain("--prompt=Check ADDR_1\n\nWhy? edited ");
		expect(options.timeoutMs).toBeGreaterThan(0);
		return { code: 0, stdout: "Use ADDR_1", stderr: "", notFound: false, timedOut: false };
	});
	expect(await ask()).toMatchObject({ ok: true, text: "Use 0x1234" });
	await expect(stat(cwd)).rejects.toMatchObject({ code: "ENOENT" });
	expect(JSON.parse(await log())).toMatchObject({ text: "Check ADDR_1\n\nWhy? edited ", replyLength: 10, provider: "copilot-cli", time: expect.any(String) });
});
it.each(["cancel", "never"])("sends nothing on %s", async action => {
	if (action === "never") await policy("never");
	answer.mockResolvedValue("Cancel");
	expect((await ask()).ok).toBe(false);
	expect(answer).toHaveBeenCalledTimes(action === "never" ? 0 : 1);
	expect(exec).not.toHaveBeenCalled();
	await expect(log()).rejects.toMatchObject({ code: "ENOENT" });
});
it.each(["gemini", "github-models"] as const)("uses the %s HTTP contract under auto policy", async provider => {
	config = { provider, gemini: { model: "gem-test" }, githubModels: { model: "test/model", tokenEnv: "TEST_KEY" } };
	vi.stubEnv("GEMINI_API_KEY", "private-key");
	vi.stubEnv("TEST_KEY", "private-key");
	await policy("auto");
	const prompt = "Check ADDR_1\n\nWhy?";
	http.mockImplementation(async (url, init) => {
		const headers = new Headers(init?.headers);
		const body = JSON.parse(String(init?.body));
		if (provider === "gemini") {
			expect(String(url)).toMatch(/models\/gem-test:generateContent$/);
			expect(headers.get("x-goog-api-key")).toBe("private-key");
			expect(body.contents[0].parts).toEqual([{ text: prompt }]);
			return Response.json({ candidates: [{ content: { parts: [{ text: "ADDR_1" }] } }] });
		}
		expect(headers.get("authorization")).toBe("Bearer private-key");
		expect(body).toMatchObject({ model: "test/model", messages: [{ role: "user", content: prompt }] });
		return Response.json({ choices: [{ message: { content: "ADDR_1" } }] });
	});
	expect(await ask()).toMatchObject({ ok: true, text: "0x1234" });
	expect(answer).not.toHaveBeenCalled();
	http.mockRejectedValue(new Error("private-key"));
	expect(await ask()).toMatchObject({ ok: false, text: expect.not.stringContaining("private-key") });
	expect(await log()).not.toContain("private-key");
	expect((await log()).trim().split("\n")).toHaveLength(2);
});

it.each(["auto", "ask"])("keeps pasted provider credentials out of the cloud log under %s", async mode => {
	vi.stubEnv("GEMINI_API_KEY", "private-credential");
	config = { provider: "gemini", gemini: { model: "test" } };
	await policy(mode);
	answer.mockResolvedValue(JSON.stringify({ edit: "edited private-credential" }));
	const tool = createCloudTool(config, undefined, async (_cfg, text) => text);
	await tool.run({ question: mode === "auto" ? "check private-credential" : "check" }, ctx);
	const contents = await log().catch(error => { if (error.code === "ENOENT") return ""; throw error; });
	expect(contents).not.toContain("private-credential");
});
