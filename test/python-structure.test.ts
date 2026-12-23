import { describe, expect, it } from "vitest";
import { pythonDefects, pythonStructureRefusal } from "../src/tools/python_structure.ts";

// t08 493466b-s1: replace_lines 55-63 removed a getter and half its setter, leaving an orphan else.
const DRIVER = [
	"class PacketGenerator(DefaultIP):",
	"    @property",
	"    def packetsize(self):",
	"        \"\"\"Samples per packet.",
	"        else: this docstring line is text\"\"\"",
	"        return self.read(0x00)",
	"",
	"    @packetsize.setter",
	"    def packetsize(self, packetsize):",
	"        if 2 <= packetsize <= 4096:",
	"            self.write(0x00, packetsize)",
	"        else:",
	"            raise ValueError('size # else: in a string')",
	"",
	"    @property",
	"    def transfer(self):",
	"        return self.read(0x04)",
	"",
	"    @transfer.setter",
	"    def transfer(self, transfer):",
	"        if transfer:",
	"            self.write(0x4, int(1))",
	"        else:",
	"            self.write(0x4, int(0))",
	"",
].join("\n");
const planned = (after: string, path = "rfsystem/receiver.py") => ({ path, before: DRIVER, after, isNew: false });
const lines = DRIVER.split("\n");

describe("pythonStructureRefusal", () => {
	it("refuses the t08 replace_lines that left an orphan else (EN/JA)", () => {
		const broken = [...lines.slice(0, 15), "    def send(self, packetsize):", "        self.packetsize = packetsize", "        self.transfer = 1", "        self.transfer = 0", ...lines.slice(22)].join("\n");
		expect(pythonStructureRefusal(planned(broken), false)).toContain("line 20, else:, would have no matching if, for, while or try at its indent");
		expect(pythonStructureRefusal(planned(broken), true)).toContain("20 行目の else: に対応する文");
	});
	it("refuses a decorator left without its def", () => {
		const broken = [...lines.slice(0, 14), "    @property", "", "    x = 1", ...lines.slice(17)].join("\n");
		expect(pythonStructureRefusal(planned(broken), false)).toContain("@property, would no longer be followed by a def or class");
	});
	it("keeps valid edits: a new method, stacked decorators, try/except/else/finally, for/else, nested defs", () => {
		const added = DRIVER + [
			"    @staticmethod",
			"    @cache",
			"    def send(packetsize):",
			"        try:",
			"            pass",
			"        except ValueError:",
			"            pass",
			"        else:",
			"            for i in range(2):",
			"                pass",
			"            else:",
			"                def inner():",
			"                    return 1 if i else 0",
			"        finally:",
			"            pass",
			"",
		].join("\n");
		expect(pythonDefects(added)).toEqual([]);
		expect(pythonStructureRefusal(planned(added), false)).toBeUndefined();
	});
	it("does not blame an existing defect, and ignores other files and new files", () => {
		const already = DRIVER.replace("        if transfer:\n", "");
		expect(pythonStructureRefusal({ path: "a.py", before: already, after: `${already}\nx = 1\n`, isNew: false }, false)).toBeUndefined();
		const broken = DRIVER.replace("        if transfer:\n", "");
		expect(pythonStructureRefusal(planned(broken, "notes.md"), false)).toBeUndefined();
		expect(pythonStructureRefusal({ path: "a.py", before: "", after: "else:\n", isNew: true }, false)).toBeUndefined();
	});
});

import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { createSession } from "../src/session.ts";
import type { SessionEvent } from "../src/shared/api.ts";

describe("a broken Python block edit in a session", { timeout: 30_000 }, () => {
	for (const ja of [false, true]) it(`is refused before any preview and the file is unchanged; a whole-block edit applies (${ja ? "JA" : "EN"})`, async () => {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), "py-structure-"));
		try {
			const workspace = path.join(root, "work");
			await fs.mkdir(path.join(root, "agents", "fpga"), { recursive: true });
			await fs.mkdir(workspace, { recursive: true });
			await fs.writeFile(path.join(root, "agents", "fpga", "agent.json"), JSON.stringify({ name: "FPGA agent", tools: ["read_file", "replace_lines", "edit_text"], smallFileLines: 0 }));
			await fs.writeFile(path.join(root, "agents", "fpga", "prompt.md"), "You are an engineer.\n");
			await fs.writeFile(path.join(workspace, "receiver.py"), DRIVER);
			const replies = [
				"@tool replace_lines\npath: receiver.py\nfrom: 16\nto: 22\n---\n    def send(self, packetsize):\n        self.packetsize = packetsize\n@end",
				"@tool edit_text\npath: receiver.py\n---\n    @property\n    def transfer(self):\n=======\n    def send(self, packetsize):\n        self.packetsize = packetsize\n        self.transfer = 1\n        self.transfer = 0\n\n    @property\n    def transfer(self):\n@end",
				ja ? "完了しました。" : "Done.",
			];
			let n = 0;
			const fetchFn = (async () => new Response(JSON.stringify({ choices: [{ message: { content: replies[n++] ?? "Done." }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 5 } }), { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
			const session = await createSession({ id: "s1", agentDir: path.join(root, "agents", "fpga"), workspace, server: { baseUrl: "http://fake/v1", model: "fake" }, commands: { compile: [], simulate: [] }, runsDir: path.join(root, "runs"), askFirst: false, exec: async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false }), fetchFn, ...(ja ? { responseLanguage: "ja" as const } : {}) });
			const done = new Promise<void>((resolve) => { let worked = false; const off = session.subscribe((e) => { if (e.type !== "status") return; if (e.state !== "idle") worked = true; else if (worked) { off(); resolve(); } }); });
			session.send(ja ? "receiver.py の PacketGenerator に send(packetsize) を追加してください。" : "Add send(packetsize) to PacketGenerator in receiver.py.");
			await done;
			const last = new Map<string, Extract<SessionEvent, { type: "step" }>>();
			for (const e of session.events) if (e.type === "step") last.set(e.id, e);
			const edits = [...last.values()].filter((s) => s.tool !== "read_file");
			expect(edits.map((s) => s.status)).toEqual(["blocked", "ok"]);
			expect(edits[0]!.result).toContain(ja ? "ファイルが壊れます" : "so the file would be broken");
			expect(session.events.filter((e) => e.type === "proposal").length).toBe(1);
			const text = await fs.readFile(path.join(workspace, "receiver.py"), "utf8");
			expect(pythonDefects(text)).toEqual([]);
			expect(text).toContain("    def send(self, packetsize):");
			expect(text).toContain("    @transfer.setter");
		} finally { await fs.rm(root, { recursive: true, force: true }); }
	});
});
