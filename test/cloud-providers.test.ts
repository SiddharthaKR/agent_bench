import { access, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { sendCloud } from "../src/cloud/providers.ts";

afterEach(() => vi.unstubAllEnvs());

it("runs Copilot in a disposable empty folder with tools disabled and a time limit", async () => {
	let cwd = "";
	const text = "Review \"SIG_1\" & explain\nnext line";
	const answer = await sendCloud({ provider: "copilot-cli", copilot: { command: "copilot-local", args: ["--model", "test-model"] } }, text, {
		runner: async (command, args, options) => {
			cwd = options.cwd;
			expect(await readdir(cwd)).toEqual([]);
			expect(command).toBe("copilot-local");
			expect(args).toContain("--available-tools=__none__");
			expect(args).toContain("--no-custom-instructions");
			expect(args).toContain("--model");
			expect(args.at(-1)).toBe("--prompt=" + text);
			expect(options.timeoutMs).toBeGreaterThan(0);
			await writeFile(join(cwd, "scratch"), "");
			return { code: 0, stdout: "Answer\n", stderr: "", timedOut: false, notFound: false };
		},
	});
	expect(answer).toBe("Answer");
	await expect(access(cwd)).rejects.toMatchObject({ code: "ENOENT" });
});

it("cleans up after Copilot fails without exposing stderr", async () => {
	let cwd = "";
	await expect(sendCloud({ provider: "copilot-cli" }, "hello", {
		runner: async (_command, _args, options) => {
			cwd = options.cwd;
			throw new Error("sensitive stderr");
		},
	})).rejects.toThrow(/^Copilot CLI failed\.$/);
	expect(cwd).toBeTruthy();
	await expect(access(cwd)).rejects.toMatchObject({ code: "ENOENT" });
});

it("refuses implicit Copilot attachments outside its empty working folder", async () => {
	const runner = vi.fn();
	await expect(sendCloud({ provider: "copilot-cli" }, "Review @../outside", { runner })).rejects.toThrow(/attachment/i);
	expect(runner).not.toHaveBeenCalled();
});

it("sends a Gemini generateContent request and returns only the answer parts", async () => {
	vi.stubEnv("GEMINI_API_KEY", "sensitive-token");
	const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
		candidates: [{ content: { parts: [{ thought: true, text: "thinking" }, { text: "hello " }, { text: "sensitive-token" }] } }],
	}));
	expect(await sendCloud({ provider: "gemini", gemini: { model: "gemini-test" } }, "SIG_1?", { fetch: fetcher })).toBe("hello [redacted]");
	const [url, init] = fetcher.mock.calls[0]!;
	expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-test:generateContent");
	expect(init?.method).toBe("POST");
	expect(new Headers(init?.headers).get("x-goog-api-key")).toBe("sensitive-token");
	expect(JSON.parse(String(init?.body))).toEqual({ contents: [{ role: "user", parts: [{ text: "SIG_1?" }] }] });
	expect(init?.redirect).toBe("error");
});

it("sends GitHub Models a single chat message using the configured token", async () => {
	vi.stubEnv("CUSTOM_TOKEN", "test-token");
	const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ choices: [{ message: { content: "reply" } }] }));
	expect(await sendCloud({ provider: "github-models", githubModels: { model: "openai/test", tokenEnv: "CUSTOM_TOKEN" } }, "question", { fetch: fetcher })).toBe("reply");
	const [url, init] = fetcher.mock.calls[0]!;
	expect(url).toBe("https://models.github.ai/inference/chat/completions");
	expect(new Headers(init?.headers).get("authorization")).toBe("Bearer test-token");
	expect(JSON.parse(String(init?.body))).toEqual({ model: "openai/test", messages: [{ role: "user", content: "question" }] });
});

it.each(["http", "network", "json", "empty"])("keeps %s failure details out of errors", async (failure) => {
	vi.stubEnv("MY_KEY", "sensitive-token");
	const fetcher = vi.fn<typeof fetch>();
	if (failure === "http") fetcher.mockResolvedValue(new Response("sensitive-token", { status: 401 }));
	if (failure === "network") fetcher.mockRejectedValue(new Error("sensitive-token"));
	if (failure === "json") fetcher.mockResolvedValue(new Response("sensitive-token"));
	if (failure === "empty") fetcher.mockResolvedValue(Response.json({ blockReason: "sensitive-token" }));
	await expect(sendCloud({ provider: "gemini", gemini: { model: "test", apiKeyEnv: "MY_KEY" } }, "question", { fetch: fetcher }))
		.rejects.toThrow(/^(?!.*sensitive-token).*Gemini/i);
	expect(fetcher).toHaveBeenCalledTimes(1);
});

it("requires credentials before making a request", async () => {
	vi.stubEnv("GEMINI_API_KEY", "");
	const fetcher = vi.fn();
	await expect(sendCloud({ provider: "gemini", gemini: { model: "test" } }, "q", { fetch: fetcher })).rejects.toThrow(/credential/i);
	expect(fetcher).not.toHaveBeenCalled();
});
