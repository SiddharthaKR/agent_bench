import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { checkKnowledgeName, deleteKnowledge, hasKnowledge, knowledgeAgents, knowledgeDir, knowledgeTokens, listKnowledge, readKnowledge, saveKnowledge, searchKnowledge, seedKnowledge, setKnowledgeAgents } from "../src/knowledge/library.ts";
import { createAppServer } from "../src/server/http.ts";
import type { Engine } from "../src/shared/engine.ts";
import { buildResearchTools, isResearchToolEnabled } from "../src/tools/research/index.ts";
import type { ToolContext } from "../src/types.ts";

// Synthetic documents only: a debug-core note, an unrelated note and a Japanese note.
const CORE = "# Adding a debug core\n\nUse the stream monitor core with one slot per stream. Read the design first and list the streams and their clocks; never guess names. One core per clock domain, and every slot on a core shares that clock and its active-low reset. Validate and save the design after every change, and keep a copy of the original.\n\n## Connect a slot\n\nConnect the stream master pin to SLOT_0_AXIS with connect_bd_intf_net, then clk and resetn.\n";
const UART = "# UART notes\n\nA UART sends one start bit, eight data bits and one stop bit. Baud rate sets the bit time.\n";
const JA = "# ハンドシェイク\n\nAXI-Stream では TVALID と TREADY が両方 1 のクロックでデータが転送されます。\n";

let dir: string;
beforeEach(async () => { dir = path.join(await mkdtemp(path.join(os.tmpdir(), "kl-")), "knowledge"); });
afterEach(async () => { await rm(path.dirname(dir), { recursive: true, force: true }); });

describe("knowledge library store", () => {
	it("saves, lists, reads and deletes plain-text documents", async () => {
		expect(hasKnowledge(dir)).toBe(false);
		await saveKnowledge(dir, "debug-core.md", CORE);
		await saveKnowledge(dir, "uart.txt", UART);
		expect(hasKnowledge(dir)).toBe(true);
		const docs = await listKnowledge(dir);
		expect(docs.map((d) => d.name)).toEqual(["debug-core.md", "uart.txt"]);
		expect(docs[0]!.preview).toBe("Adding a debug core");
		expect(await readKnowledge(dir, "uart.txt")).toBe(UART);
		await saveKnowledge(dir, "uart.txt", "# UART\n\nedited\n");
		expect(await readKnowledge(dir, "uart.txt")).toContain("edited");
		await deleteKnowledge(dir, "uart.txt");
		expect((await listKnowledge(dir)).map((d) => d.name)).toEqual(["debug-core.md"]);
	});

	it("refuses folders, hidden files, unknown types, binary text and documents over 1 MB", async () => {
		for (const bad of ["../x.md", "a/b.md", "..\\x.md", ".hidden.md", "C:x.md", "photo.png", "noext", ""]) expect(() => checkKnowledgeName(bad), bad).toThrow();
		await expect(saveKnowledge(dir, "big.txt", "x".repeat(1_000_001))).rejects.toThrow(/larger than 1 MB/);
		await expect(saveKnowledge(dir, "bin.txt", "a\u0000b")).rejects.toThrow(/not a text file/);
		await expect(deleteKnowledge(dir, "missing.md")).rejects.toThrow(/No document named/);
	});

	it("copies shipped starter documents into an empty user-data library once, never over the user's list", async () => {
		const root = path.join(path.dirname(dir), "app");
		const data = path.join(path.dirname(dir), "user");
		await saveKnowledge(path.join(root, "knowledge"), "starter.md", "# Starter\n\ntext\n");
		await seedKnowledge(root, data);
		expect((await listKnowledge(path.join(data, "knowledge"))).map((d) => d.name)).toEqual(["starter.md"]);
		await deleteKnowledge(path.join(data, "knowledge"), "starter.md");
		await seedKnowledge(root, data);
		expect(await listKnowledge(path.join(data, "knowledge"))).toEqual([]);
		await seedKnowledge(root, root);
		expect((await listKnowledge(path.join(root, "knowledge"))).map((d) => d.name)).toEqual(["starter.md"]);
	});

	it("puts the library beside config.local.json", () => {
		expect(knowledgeDir("/repo")).toBe(path.join("/repo", "knowledge"));
		expect(knowledgeDir("/repo", path.join("/data", "config.local.json"))).toBe(path.join("/data", "knowledge"));
	});
});

describe("knowledge search", () => {
	it("splits identifiers and reads Japanese as character pairs", () => {
		expect(knowledgeTokens("SLOT_0_AXIS clk")).toEqual(expect.arrayContaining(["slot_0_axis", "slot", "axis", "clk"]));
		expect(knowledgeTokens("転送")).toEqual(["転送"]);
		expect(knowledgeTokens("ハンドシェイク")).toContain("ハン");
	});

	it("finds the passage that answers an English question, with its heading", async () => {
		await saveKnowledge(dir, "debug-core.md", CORE);
		await saveKnowledge(dir, "uart.txt", UART);
		const hits = await searchKnowledge(dir, "how do I connect a slot of the debug core?");
		expect(hits[0]).toMatchObject({ name: "debug-core.md", heading: "Connect a slot" });
		expect(hits[0]!.text).toContain("connect_bd_intf_net");
		expect(hits.some((h) => h.name === "uart.txt")).toBe(false);
		expect(await searchKnowledge(dir, "zzzz")).toEqual([]);
	});

	it.each(["en", "ja"])("returns a guide's steps with its opening section, even when the steps match no word (%s)", async (lang) => {
		const ja = lang === "ja";
		const guide = ja
			? "# ウィジェットの取り付け\n\n使う場面: ウィジェットを取り付けるとき。\n\n## 概要\n\n" + "背景の説明。".repeat(60) + "\n\n## 手順\n\n1. ねじを締める。\n2. 電源を入れる。\n"
			: "# Fit a widget\n\nUse this when: the user asks to fit a widget.\n\n## Background\n\n" + "Some history of the part. ".repeat(40) + "\n\n## Steps\n\n1. Tighten the screws.\n2. Power it on.\n";
		await saveKnowledge(dir, "widget.md", guide);
		await saveKnowledge(dir, "uart.txt", UART);
		for (let i = 0; i < 6; i++) await saveKnowledge(dir, `noise-${i}.md`, ja ? `# ウィジェット ${i}\n\nウィジェットの色 ${i}。` : `# Widget note ${i}\n\nThe widget colour ${i}.`);
		const hits = await searchKnowledge(dir, ja ? "ウィジェットを取り付ける" : "fit a widget", 5);
		const at = hits.findIndex((h) => h.name === "widget.md" && /Use this when|使う場面/.test(h.text));
		expect(at).toBeGreaterThanOrEqual(0);
		expect(hits[at + 1]).toMatchObject({ name: "widget.md", heading: ja ? "手順" : "Steps" });
		expect(hits).toHaveLength(5);
		// A question that matches no guide's opening adds nothing.
		expect((await searchKnowledge(dir, "baud rate", 5)).map((h) => h.name)).toEqual(["uart.txt"]);
	});

	it("finds a Japanese passage from a Japanese question", async () => {
		await saveKnowledge(dir, "uart.txt", UART);
		await saveKnowledge(dir, "handshake-ja.md", JA);
		const hits = await searchKnowledge(dir, "TREADY のハンドシェイクで転送されるのはいつ？");
		expect(hits[0]?.name).toBe("handshake-ja.md");
	});
});

describe("knowledge_search over the library", () => {
	const ctx = { workspace: os.tmpdir() } as ToolContext;

	it("is offered only once the library holds a document, and answers from it with sources", async () => {
		const connectors = { library: { dir } };
		expect(isResearchToolEnabled("knowledge_search", connectors)).toBe(false);
		expect(buildResearchTools(connectors).map((t) => t.name)).not.toContain("knowledge_search");
		await saveKnowledge(dir, "debug-core.md", CORE);
		expect(isResearchToolEnabled("knowledge_search", connectors)).toBe(true);
		const tool = buildResearchTools(connectors).find((t) => t.name === "knowledge_search")!;
		expect(tool.summary).toMatch(/knowledge library/);
		const result = await tool.run({ query: "connect slot debug core" }, ctx);
		expect(result.ok).toBe(true);
		expect(result.text).toContain("[library: debug-core.md § Connect a slot]");
		expect(result.text).toContain("SLOT_0_AXIS");
		// A document added after the tool was built counts straight away.
		await saveKnowledge(dir, "uart.txt", UART);
		expect((await tool.run({ query: "baud rate stop bit" }, ctx)).text).toContain("library: uart.txt");
		expect((await tool.run({ query: "debug", source: "nope" }, ctx)).ok).toBe(false);
	});

	it("still searches HTTP sources beside the library", async () => {
		await saveKnowledge(dir, "uart.txt", UART);
		const fetchFn = (async () => new Response(JSON.stringify({ results: [{ text: "Office answer about baud rate", source: "wiki" }] }), { status: 200 })) as typeof fetch;
		const tool = buildResearchTools({ library: { dir }, knowledge: [{ name: "office", enabled: true, kind: "search", url: "http://example.invalid/search" }] }, fetchFn).find((t) => t.name === "knowledge_search")!;
		const text = (await tool.run({ query: "baud rate" }, ctx)).text;
		expect(text).toContain("library: uart.txt");
		expect(text).toContain("[office: wiki]");
	});

	it("loadConfig points the connectors at the library beside config.local.json", async () => {
		const root = path.dirname(dir);
		await writeFile(path.join(root, "config.json"), JSON.stringify({ servers: {}, commands: {} }));
		expect((await loadConfig(root)).connectors?.library).toEqual({ dir: path.join(root, "knowledge") });
	});
});

describe("knowledge agent tags", () => {
	it("an untagged document is for every agent; a tagged one only for its agents", async () => {
		await saveKnowledge(dir, "debug-core.md", CORE);
		await saveKnowledge(dir, "uart.txt", UART);
		expect((await listKnowledge(dir)).map((d) => [d.name, d.agents])).toEqual([["debug-core.md", []], ["uart.txt", []]]);
		expect(await setKnowledgeAgents(dir, "debug-core.md", ["fpga", "fpga-cocotb", "fpga"])).toEqual(["fpga", "fpga-cocotb"]);
		expect((await listKnowledge(dir)).find((d) => d.name === "debug-core.md")!.agents).toEqual(["fpga", "fpga-cocotb"]);
		// Hidden from the list, and kept beside the documents.
		expect((await listKnowledge(dir)).map((d) => d.name)).not.toContain(".agents.json");
		expect(JSON.parse(await readFile(path.join(dir, ".agents.json"), "utf8"))).toEqual({ "debug-core.md": ["fpga", "fpga-cocotb"] });
		expect((await searchKnowledge(dir, "connect slot debug core", 5, "fpga"))[0]?.name).toBe("debug-core.md");
		expect((await searchKnowledge(dir, "connect slot debug core", 5, "general")).map((h) => h.name)).not.toContain("debug-core.md");
		expect((await searchKnowledge(dir, "baud rate", 5, "general"))[0]?.name).toBe("uart.txt");
		expect((await searchKnowledge(dir, "connect slot debug core"))[0]?.name).toBe("debug-core.md");
		// No agents again: every agent; the file goes once nothing is tagged.
		expect(await setKnowledgeAgents(dir, "debug-core.md", [])).toEqual([]);
		expect(existsSync(path.join(dir, ".agents.json"))).toBe(false);
		expect((await searchKnowledge(dir, "connect slot debug core", 5, "general"))[0]?.name).toBe("debug-core.md");
	});
	it("refuses bad names, drops the tag of a deleted document and ignores a broken tag file", async () => {
		await saveKnowledge(dir, "uart.txt", UART);
		await expect(setKnowledgeAgents(dir, "uart.txt", ["../x"])).rejects.toThrow('"../x" is not an agent name.');
		await expect(setKnowledgeAgents(dir, "missing.md", ["fpga"])).rejects.toThrow('No document named "missing.md".');
		await setKnowledgeAgents(dir, "uart.txt", ["fpga"]);
		await deleteKnowledge(dir, "uart.txt");
		expect(await knowledgeAgents(dir)).toEqual({});
		await saveKnowledge(dir, "uart.txt", UART);
		expect((await listKnowledge(dir))[0]!.agents).toEqual([]);
		await writeFile(path.join(dir, ".agents.json"), "{ not json");
		expect((await listKnowledge(dir))[0]!.agents).toEqual([]);
		await writeFile(path.join(dir, ".agents.json"), JSON.stringify({ "uart.txt": ["fpga", 3, "bad id!"] }));
		expect((await listKnowledge(dir))[0]!.agents).toEqual(["fpga"]);
	});
	it("knowledge_search searches as the agent it belongs to", async () => {
		await saveKnowledge(dir, "debug-core.md", CORE);
		await setKnowledgeAgents(dir, "debug-core.md", ["fpga"]);
		const ctx = { workspace: os.tmpdir() } as ToolContext;
		const toolFor = (agent: string) => buildResearchTools({ library: { dir } }, undefined, agent).find((t) => t.name === "knowledge_search")!;
		expect((await toolFor("fpga").run({ query: "connect slot debug core" }, ctx)).text).toContain("library: debug-core.md");
		expect((await toolFor("general").run({ query: "connect slot debug core" }, ctx)).text).not.toContain("debug-core.md");
	});
});

describe("knowledge routes", () => {
	it("list, save, read, search and delete documents, with clear errors", async () => {
		const root = path.dirname(dir);
		const server = createAppServer({} as Engine, { root, configLocalPath: path.join(root, "config.local.json") });
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		try {
			const addr = server.address();
			if (!addr || typeof addr === "string") throw new Error("Missing address");
			const base = `http://127.0.0.1:${addr.port}/api/knowledge`;
			type Body = { name: string; text: string; heading: string; error: string } & { name: string }[] & { heading: string }[];
			const json = async (response: Response | Promise<Response>) => (await (await response).json()) as Body;
			expect(await (await fetch(base)).json()).toEqual([]);
			const put = await fetch(`${base}/${encodeURIComponent("debug core.md")}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: CORE }) });
			expect(put.status).toBe(200);
			expect((await json(put)).name).toBe("debug core.md");
			expect((await json(fetch(base))).map((d) => d.name)).toEqual(["debug core.md"]);
			expect((await json(fetch(`${base}/${encodeURIComponent("debug core.md")}`))).text).toBe(CORE);
			const found = await (await fetch(`${base}/search?q=${encodeURIComponent("connect slot")}`)).json() as { mode: string; hits: { heading: string }[] };
			expect(found.mode).toBe("keyword");
			expect(found.hits[0]?.heading).toBe("Connect a slot");
			const bad = await fetch(`${base}/${encodeURIComponent("image.png")}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "x" }) });
			expect(bad.status).toBe(400);
			expect((await json(bad)).error).toMatch(/not a text document/);
			const tag = await fetch(`${base}/agents`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "debug core.md", agents: ["fpga"] }) });
			expect(await tag.json()).toEqual({ name: "debug core.md", agents: ["fpga"] });
			expect((await (await fetch(base)).json() as { agents: string[] }[])[0]!.agents).toEqual(["fpga"]);
			const asGeneral = await (await fetch(`${base}/search?q=${encodeURIComponent("connect slot")}&agent=general`)).json() as { hits: unknown[] };
			expect(asGeneral.hits).toEqual([]);
			const asFpga = await (await fetch(`${base}/search?q=${encodeURIComponent("connect slot")}&agent=fpga`)).json() as { hits: { heading: string }[] };
			expect(asFpga.hits[0]?.heading).toBe("Connect a slot");
			const badTag = await fetch(`${base}/agents`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "debug core.md", agents: "fpga" }) });
			expect(badTag.status).toBe(400);
			expect((await json(badTag)).error).toBe("Give a document name and a list of agents.");
			expect((await fetch(`${base}/${encodeURIComponent("debug core.md")}`, { method: "DELETE" })).status).toBe(200);
			expect(await (await fetch(base)).json()).toEqual([]);
			expect((await fetch(`${base}/${encodeURIComponent("debug core.md")}`, { method: "DELETE" })).status).toBe(400);
		} finally {
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	});
});
