import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { CloudConfig } from "../shared/cloud.ts";
import type { Exec } from "../types.ts";
import { realExec } from "../tools/exec.ts";

const timeoutMs = 90_000;

export interface ProviderDeps {
	signal?: AbortSignal;
	fetch?: typeof fetch;
	runner?: Exec;
}

export async function sendCloud(config: CloudConfig, prompt: string, options: ProviderDeps = {}): Promise<string> {
	const http = options.fetch ?? fetch;
	if (config.provider === "copilot-cli") {
		// Copilot expands @file references before sending the prompt.
		if (/@["']?(?:[a-z]:|[~/\\]|(?:\.[/\\])*\.\.[/\\])/i.test(prompt)) throw new Error("Copilot attachments are disabled.");
		const cwd = await mkdtemp(path.join(tmpdir(), "agentbench-cloud-"));
		try {
			// An empty allowlist enables every tool in Copilot CLI 1.0.105.
			const args = [...(config.copilot?.args ?? []), "--silent", "--available-tools=__none__", "--no-custom-instructions", "--disable-builtin-mcps", "--prompt=" + prompt];
			const result = await (options.runner ?? realExec)(config.copilot?.command ?? "copilot", args, { cwd, timeoutMs, signal: options.signal });
			if (result.code !== 0 || result.timedOut || !result.stdout.trim()) throw new Error();
			return result.stdout.trim();
		} catch {
			throw new Error("Copilot CLI failed.");
		} finally {
			await rm(cwd, { recursive: true, force: true, maxRetries: 3 });
		}
	}
	const gemini = config.provider === "gemini";
	const model = gemini ? config.gemini?.model : config.githubModels?.model;
	const key = process.env[gemini ? config.gemini?.apiKeyEnv ?? "GEMINI_API_KEY" : config.githubModels?.tokenEnv ?? "GITHUB_TOKEN"];
	if (!key || !model) throw new Error("Cloud model or credentials missing.");
	try {
		const timeout = AbortSignal.timeout(timeoutMs);
		const response = await http(gemini
			? `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`
			: "https://models.github.ai/inference/chat/completions", {
			method: "POST",
			redirect: "error",
			signal: options.signal ? AbortSignal.any([timeout, options.signal]) : timeout,
			headers: { "Content-Type": "application/json", ...(gemini ? { "x-goog-api-key": key } : { Authorization: `Bearer ${key}` }) },
			body: JSON.stringify(gemini ? { contents: [{ role: "user", parts: [{ text: prompt }] }] } : { model, messages: [{ role: "user", content: prompt }] }),
		});
		if (!response.ok) throw new Error("Cloud request failed.");
		const data = await response.json() as {
			candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[];
			choices?: { message?: { content?: unknown } }[];
		};
		const reply = gemini
			? data.candidates?.[0]?.content?.parts?.filter(p => !p.thought).map(p => p.text ?? "").join("")
			: data.choices?.[0]?.message?.content;
		if (typeof reply !== "string" || !reply.trim()) throw new Error("Cloud answer was empty.");
		return reply.replaceAll(key, "[redacted]");
	} catch { throw new Error(gemini ? "Gemini request failed." : "GitHub Models request failed."); }
}
