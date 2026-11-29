import { afterEach, expect, it, vi } from "vitest";
// @ts-expect-error Existing JavaScript benchmark module.
import { streamChatCompletion } from "../scripts/perf/llm_perf.mjs";

afterEach(() => vi.unstubAllGlobals());
const request = () => streamChatCompletion({ baseUrl: "http://fixture/v1", model: "fixture", messages: [{ role: "user", content: "test" }], maxTokens: 10, timeoutMs: 100 });
it("rejects successful HTTP responses without generated stream content", async () => {
	vi.stubGlobal("fetch", vi.fn(async () => new Response('{"error":"bad endpoint"}')));
	await expect(request()).rejects.toThrow(/content|stream/i);
});
it("rejects model errors inside an SSE response", async () => {
	vi.stubGlobal("fetch", vi.fn(async () => new Response('data: {"error":{"message":"model unavailable"}}\n\n')));
	await expect(request()).rejects.toThrow(/model unavailable/);
});
it("does not invent decode speed from a single content chunk", async () => {
	vi.stubGlobal("fetch", vi.fn(async () => new Response('data: {"choices":[{"delta":{"content":"hello"}}],"usage":{"completion_tokens":20}}\n\ndata: [DONE]\n\n')));
	const result = await request();
	expect(result.ttftMs).toBeGreaterThanOrEqual(0);
	expect(result.tokPerSec).toBeNull();
});
