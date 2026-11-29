import { mkdir, open } from "node:fs/promises";
import path from "node:path";
import type { HostConfig } from "../config.ts";
import { loadProjectConfig } from "../project.ts";
import type { CloudConfig } from "../shared/cloud.ts";
import type { ToolSpec } from "../types.ts";
import { resolveInWorkspace } from "../tools/paths.ts";
import { collectRedactionTerms, redactMessage, unredactMessage } from "./redact.ts";
import { sendCloud } from "./providers.ts";

export const cloudToolInfo = { name: "ask_cloud", summary: "Ask the cloud helper a question with optional context." };

function scrub(text: string, config: CloudConfig): string {
	const names = [config.gemini?.apiKeyEnv ?? "GEMINI_API_KEY", config.githubModels?.tokenEnv ?? "GITHUB_TOKEN"];
	const secrets = names.map(name => process.env[name]).filter((v): v is string => !!v && v.length >= 6);
	return secrets.reduce((out, secret) => out.replaceAll(secret, "[redacted]"), text);
}

export function createCloudTool(config: CloudConfig, hosts?: Record<string, HostConfig>, send: typeof sendCloud = sendCloud): ToolSpec {
	return {
		...cloudToolInfo,
		args: [
			{ name: "question", type: "string", required: true, help: "Question for the cloud helper" },
			{ name: "context", type: "string", required: false, help: "Additional context" },
		],
		async run(args, ctx) {
			const project = await loadProjectConfig(ctx.workspace);
			if (project.error || project.config.cloudPolicy === "never") return { ok: false, text: "Project policy blocks cloud requests." };
			if (!String(args.question ?? "").trim()) return { ok: false, text: "Enter a cloud question." };
			const terms = await collectRedactionTerms(ctx.workspace, hosts);
			const { redacted, mapping } = redactMessage([args.question, args.context].filter(Boolean).join("\n\n"), terms, config.redaction);
			let text = scrub(redacted, config);
			if (project.config.cloudPolicy !== "auto") {
				const answer = await ctx.onQuestion?.({ kind: "cloud_preview", question: `Send to ${config.provider}?`, provider: config.provider, previewText: text }, ctx.signal);
				try {
					const choice = answer === "Send" ? { edit: text } : JSON.parse(answer ?? "null");
					if (typeof choice?.edit !== "string" || !choice.edit.trim()) throw new Error();
					text = scrub(choice.edit, config);
				} catch { return { ok: false, text: "Cloud request cancelled." }; }
			}
			if (ctx.signal?.aborted) return { ok: false, text: "Cloud request cancelled." };
			const log = resolveInWorkspace(ctx.workspace, ".agentbench/cloud-log.jsonl");
			if (!log.ok) return { ok: false, text: "Cloud log is unavailable." };
			await mkdir(path.dirname(log.abs), { recursive: true });
			const handle = await open(log.abs, "a");
			const time = new Date().toISOString();
			let reply = "";
			try {
				reply = await send(config, text, { signal: ctx.signal, runner: ctx.exec });
				return { ok: true, text: unredactMessage(reply, mapping) };
			} catch {
				return { ok: false, text: "Cloud request failed. Check the provider, model and credentials." };
			} finally {
				try { await handle.appendFile(JSON.stringify({ text, provider: config.provider, time, replyLength: reply.length }) + "\n"); }
				finally { await handle.close(); }
			}
		},
	};
}
