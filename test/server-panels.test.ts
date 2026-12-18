import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Engine, Session, WorkflowRun } from "../src/shared/engine.ts";
import type { Workflow } from "../src/shared/api.ts";
import type { CloudSettings } from "../src/shared/cloud.ts";
import { createAppServer } from "../src/server/http.ts";
import { killTree as realKillTree } from "../src/tools/exec.ts";

const workflow: Workflow = { id: "build", name: "Build", task: "Compile", vars: {}, steps: [] };

function fakeEngine(): Engine {
	const session: Session = {
		id: "s1", events: [], subscribe: () => () => {},
		send: vi.fn(), stop: vi.fn(), resolve: vi.fn(), setAskFirst: vi.fn(),
	};
	const run: WorkflowRun = {
		id: "r1", events: [], state: { status: "idle", round: 1, current: null, steps: [], log: [] },
		subscribe: () => () => {}, start: vi.fn(), resume: vi.fn(), stop: vi.fn(),
	};
	return {
		config: vi.fn(async () => ({ agents: [], servers: [], defaultFolder: "project" })),
		createSession: vi.fn(async () => session),
		listWorkflows: vi.fn(async () => [workflow]),
		saveWorkflow: vi.fn(async () => {}),
		deleteWorkflow: vi.fn(async () => {}),
		createWorkflowRun: vi.fn(async () => run),
	};
}

let server: Server;
let base: string;
let folder: string;

beforeEach(async () => {
	folder = await fs.mkdtemp(path.join(os.tmpdir(), "server-panels-test-"));
	server = createAppServer(fakeEngine(), { runsDirs: [folder], root: folder, configLocalPath: path.join(folder, "local.json") });
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("Missing server address.");
	base = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
	await new Promise<void>((resolve, reject) => {
		server.close((error) => error ? reject(error) : resolve());
		server.closeAllConnections();
	});
	await fs.rm(folder, { recursive: true, force: true });
});

describe("cloud helper settings", () => {
	const put = (body: unknown) => fetch(base + "/api/cloud/settings", {
		method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
	});
	it("loads defaults and persists independent edits while preserving provider configuration", async () => {
		const local = path.join(folder, "local.json");
		await fs.writeFile(path.join(folder, "config.json"), JSON.stringify({ servers: {}, cloud: { provider: "gemini" } }));
		await fs.writeFile(local, JSON.stringify({ theme: "dark", cloud: { gemini: { model: "internal" } } }));
		const get = () => fetch(base + "/api/cloud/settings").then((r) => r.json() as Promise<CloudSettings>);
		const initial = await get();
		expect(initial).toMatchObject({ enabled: false, provider: "gemini", redaction: { kinds: { words: true }, keep: [], words: [] } });
		expect(initial).not.toHaveProperty("gemini");
		const redaction = { ...initial.redaction, kinds: { ...initial.redaction.kinds, hosts: false }, words: ["Board X"], keep: ["clk"] };
		const updates = await Promise.all([put({ enabled: true }), put({ provider: "github-models" }), put({ redaction })]);
		expect(updates.map((r) => r.status)).toEqual([200, 200, 200]);
		expect(await get()).toEqual({ enabled: true, provider: "github-models", redaction });
		expect(JSON.parse(await fs.readFile(local, "utf8"))).toMatchObject({ theme: "dark", cloud: { gemini: { model: "internal" } } });
		await put({ redaction: { ...redaction, words: [] } });
		expect((await get()).redaction.words).toEqual([]);
	});
	it("rejects invalid settings without replacing existing values", async () => {
		for (const body of [{ enabled: "yes" }, { provider: "other" }, { redaction: { words: 42 } }, { copilot: { command: "other" } }]) {
			expect((await put(body)).status).toBe(400);
		}
		expect((await fs.readdir(folder))).not.toContain("local.json");
	});
});

describe("SearXNG connector settings", () => {
	const put = (body: unknown) => fetch(base + "/api/connectors/searxng", {
		method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
	});
	const get = () => fetch(base + "/api/connectors/searxng").then((r) => r.json());
	it("shows the shipped URL and saves a local override without touching other settings", async () => {
		const local = path.join(folder, "local.json");
		await fs.writeFile(path.join(folder, "config.json"), JSON.stringify({ servers: {}, connectors: { searxng: { enabled: true, url: "http://10.0.0.1:8080" }, webFetch: { enabled: true } } }));
		await fs.writeFile(local, JSON.stringify({ theme: "dark", connectors: { webFetch: { enabled: false } } }));
		expect(await get()).toEqual({ enabled: true, url: "http://10.0.0.1:8080" });
		const saved = await put({ url: " http://10.0.0.1:8888 " });
		expect(saved.status).toBe(200);
		expect(await saved.json()).toEqual({ enabled: true, url: "http://10.0.0.1:8888" });
		expect(JSON.parse(await fs.readFile(local, "utf8"))).toEqual({ theme: "dark", connectors: { webFetch: { enabled: false }, searxng: { url: "http://10.0.0.1:8888" } } });
	});
	it("rejects a URL that is not http or https without writing local settings", async () => {
		for (const body of [{ url: "" }, { url: "172.20.1.157:8080" }, { url: "ftp://host" }, { url: 42 }, { enabled: true }]) {
			expect((await put(body)).status).toBe(400);
		}
		expect(await fs.readdir(folder)).not.toContain("local.json");
	});
});

describe("web_fetch proxy setting", () => {
	const put = (body: unknown) => fetch(base + "/api/connectors/web-fetch", {
		method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
	});
	const get = () => fetch(base + "/api/connectors/web-fetch").then((r) => r.json());
	it("saves and clears connectors.webFetch.proxy without touching other settings", async () => {
		const local = path.join(folder, "local.json");
		await fs.writeFile(path.join(folder, "config.json"), JSON.stringify({ servers: {}, connectors: { webFetch: { enabled: true, maxChars: 8000 } } }));
		await fs.writeFile(local, JSON.stringify({ theme: "dark", connectors: { searxng: { url: "http://10.0.0.1:8888" } } }));
		expect(await get()).toEqual({ proxy: "" });
		const saved = await put({ proxy: " http://proxy.office:3128 " });
		expect(saved.status).toBe(200);
		expect(await saved.json()).toEqual({ proxy: "http://proxy.office:3128" });
		expect(JSON.parse(await fs.readFile(local, "utf8"))).toEqual({ theme: "dark", connectors: { searxng: { url: "http://10.0.0.1:8888" }, webFetch: { proxy: "http://proxy.office:3128" } } });
		expect((await put({ proxy: "" })).status).toBe(200);
		expect(await get()).toEqual({ proxy: "" });
		expect(JSON.parse(await fs.readFile(local, "utf8")).connectors.webFetch).toEqual({});
	});
	it("rejects a proxy that is not http or https without writing local settings", async () => {
		for (const body of [{ proxy: "proxy.office:3128" }, { proxy: "socks5://p:1080" }, { proxy: 42 }, { enabled: true }]) {
			expect((await put(body)).status).toBe(400);
		}
		expect(await fs.readdir(folder)).not.toContain("local.json");
	});
});

describe("find in files (/api/search)", () => {
	it("finds plain string and regex matches, skips ignored folders and binaries, trims to 200 chars, and caps at 500", async () => {
		await fs.mkdir(path.join(folder, "rtl"), { recursive: true });
		await fs.mkdir(path.join(folder, "node_modules", "pkg"), { recursive: true });
		await fs.mkdir(path.join(folder, ".git"), { recursive: true });
		await fs.mkdir(path.join(folder, "runs"), { recursive: true });
		await fs.mkdir(path.join(folder, "dist"), { recursive: true });

		const longLine = "  module_hit " + "x".repeat(250);
		await fs.writeFile(path.join(folder, "rtl", "top.sv"), `first line\n${longLine}\n`);
		await fs.writeFile(path.join(folder, "node_modules", "pkg", "a.js"), "module_hit\n");
		await fs.writeFile(path.join(folder, ".git", "config"), "module_hit\n");
		await fs.writeFile(path.join(folder, "runs", "log.txt"), "module_hit\n");
		await fs.writeFile(path.join(folder, "dist", "out.js"), "module_hit\n");
		await fs.writeFile(path.join(folder, "bin.dat"), Buffer.from([0x6d, 0x6f, 0x64, 0x00, 0x68, 0x69, 0x74]));

		const plainRes = await fetch(`${base}/api/search?${new URLSearchParams({ folder, q: "module_hit" })}`);
		expect(plainRes.status).toBe(200);
		const plain = await plainRes.json() as Array<{ file: string; line: number; text: string }>;
		expect(plain).toHaveLength(1);
		expect(plain[0]!.file).toBe("rtl/top.sv");
		expect(plain[0]!.line).toBe(2);
		expect(plain[0]!.text.length).toBe(200);
		expect(plain[0]!.text.startsWith("module_hit ")).toBe(true);

		const regexRes = await fetch(`${base}/api/search?${new URLSearchParams({ folder, q: "^first\\s+line$", regex: "true" })}`);
		expect(regexRes.status).toBe(200);
		expect(await regexRes.json()).toEqual([{ file: "rtl/top.sv", line: 1, text: "first line" }]);

		const manyLines = Array.from({ length: 600 }, (_, i) => `cap_hit_${i}`).join("\n");
		await fs.writeFile(path.join(folder, "rtl", "many.sv"), manyLines);
		const capRes = await fetch(`${base}/api/search?${new URLSearchParams({ folder, q: "cap_hit_" })}`);
		expect(capRes.status).toBe(200);
		const capped = await capRes.json() as unknown[];
		expect(capped).toHaveLength(500);
	});

	it("refuses relative or missing folders and invalid regex", async () => {
		expect((await fetch(`${base}/api/search?${new URLSearchParams({ folder: "relative/dir", q: "x" })}`)).status).toBe(400);
		expect((await fetch(`${base}/api/search?${new URLSearchParams({ folder: path.join(folder, "missing"), q: "x" })}`)).status).toBe(400);
		expect((await fetch(`${base}/api/search?${new URLSearchParams({ folder, q: "[", regex: "true" })}`)).status).toBe(400);
	});
});

describe("terminal routes (/api/terminal)", () => {
	it("runs a command in the folder, streams stdout/stderr and exit code, and refuses missing folders", async () => {
		const bad = await fetch(`${base}/api/terminal`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ folder: path.join(folder, "nope"), command: "echo hi" }),
		});
		expect(bad.status).toBe(400);

		const cmd = `node -e "console.log('out-1'); console.error('err-1');"`;
		const start = await fetch(`${base}/api/terminal`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ folder, command: cmd }),
		});
		expect(start.status).toBe(200);
		const { id } = await start.json() as { id: string };

		const eventsRes = await fetch(`${base}/api/terminal/${id}/events`);
		expect(eventsRes.status).toBe(200);
		const reader = eventsRes.body!.getReader();
		const decoder = new TextDecoder();
		let buffer = "";
		const events: Array<{ type: string; stream?: string; text?: string; code?: number | null }> = [];
		while (true) {
			const { value, done } = await reader.read();
			if (done) break;
			buffer += decoder.decode(value, { stream: true });
			const parts = buffer.split("\n\n");
			buffer = parts.pop() ?? "";
			for (const part of parts) {
				const line = part.split("\n").find((l) => l.startsWith("data: "));
				if (line) events.push(JSON.parse(line.slice(6)));
			}
			if (events.some((e) => e.type === "exit")) break;
		}
		await reader.cancel();
		const stdout = events.filter((e) => e.type === "data" && e.stream === "stdout").map((e) => e.text).join("");
		const stderr = events.filter((e) => e.type === "data" && e.stream === "stderr").map((e) => e.text).join("");
		expect(stdout).toContain("out-1");
		expect(stderr).toContain("err-1");
		expect(events.at(-1)).toEqual({ type: "exit", code: 0 });
	});

	it("stops a running command", async () => {
		const cmd = `node -e "setTimeout(() => {}, 10000)"`;
		const start = await fetch(`${base}/api/terminal`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ folder, command: cmd }),
		});
		expect(start.status).toBe(200);
		const { id } = await start.json() as { id: string };
		await new Promise((resolve) => setTimeout(resolve, 1500)); // let the shell start its child first

		const stop = await fetch(`${base}/api/terminal/${id}/stop`, { method: "POST" });
		expect(stop.status).toBe(200);
		expect(await stop.json()).toEqual({ ok: true });

		// The child the shell started must die too: the run ends long before the 10 s timer.
		const began = Date.now();
		const reader = (await fetch(`${base}/api/terminal/${id}/events`)).body!.getReader();
		const decoder = new TextDecoder();
		let text = "";
		while (!text.includes('"type":"exit"')) {
			const { value, done } = await reader.read();
			if (done) break;
			text += decoder.decode(value, { stream: true });
		}
		await reader.cancel();
		expect(text).toContain('"type":"exit"');
		expect(Date.now() - began).toBeLessThan(5000);
	}, 15000);

	it("reports when stopping a terminal process tree fails and finishes within a bounded time", async () => {
		let captured: Parameters<typeof realKillTree>[0] | undefined;
		const localServer = createAppServer(fakeEngine(), {
			killTree: async (child) => {
				captured = child;
				return { ok: false, error: "ERROR: Access is denied." };
			},
			stopGraceMs: 100,
		});
		await new Promise<void>((resolve) => localServer.listen(0, "127.0.0.1", () => resolve()));
		try {
			const addr = localServer.address() as { port: number };
			const localBase = `http://127.0.0.1:${addr.port}`;
			const start = await fetch(`${localBase}/api/terminal`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ folder, command: `${process.execPath} -e "setTimeout(() => {}, 10000)"` }),
			});
			const { id } = await start.json() as { id: string };
			const started = Date.now();
			const stop = await fetch(`${localBase}/api/terminal/${id}/stop`, { method: "POST" });
			expect(Date.now() - started).toBeLessThan(3000);
			expect(stop.status).toBe(500);
			const body = await stop.json() as { ok?: boolean; error?: string };
			expect(body.error).toContain("Access is denied.");

			const reader = (await fetch(`${localBase}/api/terminal/${id}/events`)).body!.getReader();
			const decoder = new TextDecoder();
			let text = "";
			while (!text.includes('"type":"exit"')) {
				const { value, done } = await reader.read();
				if (done) break;
				text += decoder.decode(value, { stream: true });
			}
			await reader.cancel();
			expect(text).toContain("Access is denied.");
			expect(text).toContain('"type":"exit"');
		} finally {
			if (captured) await realKillTree(captured);
			await new Promise<void>((resolve) => localServer.close(() => resolve()));
		}
	}, 15000);
});
