import { expect, it } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createSession } from "../src/session.ts";

it.each([undefined, "ja"] as const)("keeps a single opt-in prose preference across execution and session snapshots (%s)", async responseLanguage => {
	const root = await mkdtemp(path.join(os.tmpdir(), "session-language-"));
	const agentDir = path.join(root, "agent");
	await mkdir(agentDir);
	await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "fixture", tools: ["read_file"] }));
	await writeFile(path.join(agentDir, "prompt.md"), "Answer project questions.");
	const prompts: string[] = [];
	const session = await createSession({
		id: "language", agentDir, workspace: root, runsDir: path.join(root, "runs"), askFirst: true, commands: { compile: [], simulate: [] }, responseLanguage,
		server: { baseUrl: "http://fake", model: "fixture" },
		fetchFn: async (_url, init) => {
			const body = JSON.parse(String(init?.body));
			prompts.push(body.messages.filter((message: { role: string }) => message.role === "system").map((message: { content: string }) => message.content).join("\n"));
			return Response.json({ choices: [{ message: { content: "回答です。" }, finish_reason: "stop" }], usage: { prompt_tokens: 50, completion_tokens: 10 } });
		},
	});
	try {
		const done = new Promise<void>(resolve => session.subscribe(event => { if (event.type === "status" && event.state === "idle") resolve(); }));
		session.send("Explain rtl/design.sv");
		await done;
		expect(prompts.length).toBeGreaterThan(0);
		for (const prompt of prompts) {
			expect(prompt.includes("Respond to the user in Japanese.")).toBe(responseLanguage === "ja");
			if (responseLanguage === "ja") expect(prompt.match(/Respond to the user in Japanese\./g)).toHaveLength(1);
		}
		expect(session.snapshot().events.some(event => event.type === "user" && event.text === "Explain rtl/design.sv")).toBe(true);
	} finally { session.close(); await rm(root, { recursive: true, force: true }); }
});
