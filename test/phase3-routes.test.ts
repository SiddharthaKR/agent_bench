import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAppServer } from "../src/server/http.ts";
import { createAgent, listAgentDetails } from "../src/agent-store.ts";
import type { Engine, Session } from "../src/shared/engine.ts";
import type { ResumableSession } from "../src/session.ts";

let dir: string;
let server: Server;
let base: string;
let localConfigPath: string;
// Saved learned skills go to ~/.agents/skills, read by every agent. Point the home folder at the temp
// dir so this test never writes into the real one (it leaked into General/FPGA on the qualification host).
const realHome = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };

beforeEach(async () => {
	dir = await mkdtemp(path.join(os.tmpdir(), "phase3-routes-"));
	localConfigPath = path.join(dir, "config.local.json");
	process.env.HOME = process.env.USERPROFILE = dir;
	const agentsDir = path.join(dir, "agents");
	await createAgent(agentsDir, "one", "One");

	const fakeSession: Partial<ResumableSession> & Session = {
		id: "s1",
		events: [],
		subscribe: () => () => {},
		send: () => {},
		stop: () => {},
		resolve: () => true,
		setAskFirst: () => {},
		snapshot: () => ({ events: [], messages: [], counter: 0 }),
		restore: () => {},
		async proposeSkill(walkthroughId: string, turn: number) {
			if (walkthroughId === "fail") throw new Error("Model server answered 500.");
			return {
				name: "learned-rule",
				description: "Load when fixing syntax.",
				text: `<!-- learned: session s1, turn ${turn} -->\n\nCheck syntax first.`,
			};
		},
	};

	const engine: Partial<Engine> = {
		config: async () => ({
			agents: (await listAgentDetails(agentsDir)).map(({ id, name, tools }) => ({
				id,
				name,
				tools: tools.filter((t) => t.enabled).map((t) => t.name),
			})),
			servers: [],
			defaultFolder: dir,
		}),
		createSession: async () => fakeSession,
	};

	server = createAppServer(engine as Engine, {
		agentsDirs: [agentsDir],
		runsDirs: [path.join(dir, "runs")],
		configLocalPath: localConfigPath,
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const addr = server.address();
	if (!addr || typeof addr === "string") throw new Error("Missing address");
	base = `http://127.0.0.1:${addr.port}`;
});

afterEach(async () => {
	for (const [key, value] of Object.entries(realHome)) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	await new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); });
	await rm(dir, { recursive: true, force: true });
});

function call(url: string, method = "GET", body?: unknown) {
	return fetch(base + url, {
		method,
		headers: { "content-type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
}

describe("Phase 3 server routes", () => {
	it("previews, imports, reads, and edits skills for an agent", async () => {
		const srcDir = path.join(dir, "src-skill");
		await mkdir(srcDir);
		await writeFile(path.join(srcDir, "SKILL.md"), "---\nname: rtl-check\ndescription: Check RTL\nlicense: MIT\n---\nRun lint.");

		const prevRes = await call("/api/agents/one/skills/preview", "POST", { sourceType: "path", source: srcDir });
		expect(prevRes.status).toBe(200);
		const prev = await prevRes.json() as { previewId: string; candidates: { name: string }[] };
		expect(prev.candidates).toHaveLength(1);
		expect(prev.candidates[0]!.name).toBe("rtl-check");

		const impRes = await call("/api/agents/one/skills/import", "POST", {
			previewId: prev.previewId,
			selections: [{ index: 0, name: "rtl-check" }],
		});
		expect(impRes.status).toBe(200);
		expect(await impRes.json()).toEqual({ imported: ["rtl-check"] });

		const getRes = await call("/api/agents/one/skills/rtl-check");
		expect(getRes.status).toBe(200);
		const skill = await getRes.json() as { name: string; description: string; always: boolean; text: string };
		expect(skill.name).toBe("rtl-check");
		expect(skill.always).toBe(false);

		const putRes = await call("/api/agents/one/skills/rtl-check", "PUT", {
			description: "Updated description",
			always: true,
			text: "Updated body.",
		});
		expect(putRes.status).toBe(200);
		const savedText = await readFile(path.join(dir, "agents", "one", "skills", "rtl-check.md"), "utf8");
		expect(savedText).toContain("Updated description");
		expect(savedText).toContain("always: true");
	});

	it("parses MCP JSON, saves env to config.local.json, and tests connection", async () => {
		const parseRes = await call("/api/agents/one/mcp/parse", "POST", {
			text: JSON.stringify({
				mcpServers: {
					docs: { command: process.execPath, args: [path.resolve("test/fixtures/mcp-echo-server.mjs")], env: { SECRET: "val" } },
					http_srv: { url: "https://example.com" },
					sse_srv: { type: "sse", url: "https://example.com/sse" },
				},
			}),
		});
		expect(parseRes.status).toBe(200);
		const parsed = await parseRes.json() as { servers: unknown[]; rejected: { name: string; reason: string }[] };
		expect(parsed.servers).toHaveLength(2);
		expect(parsed.rejected).toEqual([{ name: "sse_srv", reason: "SSE is not supported; use the server's HTTP address" }]);

		const saveRes = await call("/api/agents/one", "PUT", {
			name: "One",
			prompt: "Prompt.",
			tools: ["read_file"],
			skills: [],
			subagents: [],
			mcp: parsed.servers,
			maxTurns: 40,
			maxSeconds: null,
			smallFileLines: 150,
			trimContext: true,
		});
		expect(saveRes.status).toBe(200);
		const localRaw = JSON.parse(await readFile(localConfigPath, "utf8"));
		expect(localRaw.mcpEnv.one.docs).toEqual({ SECRET: "val" });
		const agentRaw = await readFile(path.join(dir, "agents", "one", "agent.json"), "utf8");
		// The secret's value must stay in config.local.json; agent.json keeps only the key names (envKeys).
		// Look for the quoted value: a bare "val" would also match folder names in the stored server path
		// (for example a checkout called "Harness-noeval").
		expect(agentRaw).not.toContain('"val"');
		expect(agentRaw).toContain('"SECRET"');

		const testRes = await call("/api/agents/one/mcp/test", "POST", {
			name: "docs",
			command: process.execPath,
			args: [path.resolve("test/fixtures/mcp-echo-server.mjs")],
		});
		expect(testRes.status).toBe(200);
		const tested = await testRes.json() as { tools: { name: string; description: string }[] };
		expect(tested.tools.map((t) => t.name)).toContain("echo");
	}, 20_000);

	it("proposes a learned skill from a session turn and saves it turned off", async () => {
		const sessRes = await call("/api/sessions", "POST", {
			agent: "one",
			folder: dir,
			server: "local",
			askFirst: false,
		});
		expect(sessRes.status).toBe(200);
		const { id } = await sessRes.json() as { id: string };

		const failRes = await call(`/api/sessions/${id}/propose-skill`, "POST", { walkthroughId: "fail", turn: 1 });
		expect(failRes.status).toBe(502);

		const okRes = await call(`/api/sessions/${id}/propose-skill`, "POST", { walkthroughId: "w1", turn: 1 });
		expect(okRes.status).toBe(200);
		const draft = await okRes.json() as { name: string; description: string; text: string };
		expect(draft.name).toBe("learned-rule");

		const saveRes = await call("/api/agents/one/skills/learned", "POST", draft);
		expect(saveRes.status).toBe(200);
		const agentRes = await call("/api/agents/one");
		const agentDetail = await agentRes.json() as { skills: { name: string; enabled: boolean }[] };
		expect(agentDetail.skills.find((s) => s.name === "learned-rule")?.enabled).toBe(false);
		expect((await readFile(path.join(dir, ".agents", "skills", "learned-rule.md"), "utf8"))).toContain("name: learned-rule");
	});
});
