import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadAgent } from "../src/agent.ts";
import { loadProjectConfig } from "../src/project.ts";
import { buildProjectCommandTools } from "../src/project-tools.ts";
import { createSession } from "../src/session.ts";
import { realExec } from "../src/tools/index.ts";
import { runPython } from "../src/tools/run_python.ts";
import type { ToolContext } from "../src/types.ts";

const tempDirs: string[] = [];
async function makeTempDir(prefix: string): Promise<string> {
	const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}
afterEach(async () => {
	while (tempDirs.length) await rm(tempDirs.pop()!, { recursive: true, force: true });
});

const ctx = (workspace: string): ToolContext => ({ workspace, exec: realExec, commands: { compile: [], simulate: [] } });

function pythonWorks(): boolean {
	const candidates = process.env.AGENT_BENCH_PYTHON
		? [[process.env.AGENT_BENCH_PYTHON]]
		: [["python3"], ["python"], ...(process.platform === "win32" ? [["py", "-3"]] : [])];
	return candidates.some(([cmd, ...rest]) => {
		const r = spawnSync(cmd!, [...rest, "--version"], { encoding: "utf8" });
		return r.status === 0 && `${r.stdout}${r.stderr}`.trim().length > 0;
	});
}
const pythonAvailable = pythonWorks();

describe("run_python path checks", () => {
	it("rejects scripts outside the workspace, non-.py files and missing files", async () => {
		const dir = await makeTempDir("py-paths-");
		await writeFile(path.join(dir, "notes.txt"), "x");
		const outside = await runPython.run({ script: "../evil.py" }, ctx(dir));
		expect(outside.ok).toBe(false);
		expect(outside.text).toMatch(/outside/i);
		const absolute = await runPython.run({ script: path.join(os.tmpdir(), "evil.py") }, ctx(dir));
		expect(absolute.ok).toBe(false);
		const wrongType = await runPython.run({ script: "notes.txt" }, ctx(dir));
		expect(wrongType.ok).toBe(false);
		expect(wrongType.text).toMatch(/\.py/);
		const missing = await runPython.run({ script: "nope.py" }, ctx(dir));
		expect(missing.ok).toBe(false);
		expect(missing.text).toMatch(/does not exist/);
	});

	it("says Python was not found when AGENT_BENCH_PYTHON points nowhere", async () => {
		const dir = await makeTempDir("py-nf-");
		await writeFile(path.join(dir, "a.py"), "print(1)\n");
		const saved = process.env.AGENT_BENCH_PYTHON;
		process.env.AGENT_BENCH_PYTHON = path.join(dir, "no-such-python.exe");
		try {
			const out = await runPython.run({ script: "a.py" }, ctx(dir));
			expect(out.ok).toBe(false);
			expect(out.text).toMatch(/Python not found; set AGENT_BENCH_PYTHON/);
		} finally {
			if (saved === undefined) delete process.env.AGENT_BENCH_PYTHON;
			else process.env.AGENT_BENCH_PYTHON = saved;
		}
	});
});

describe.skipIf(!pythonAvailable)("run_python with a real interpreter", () => {
	it("passes args as argv entries", async () => {
		const dir = await makeTempDir("py-argv-");
		await mkdir(path.join(dir, "sub"));
		await writeFile(path.join(dir, "sub", "argv.py"), "import sys\nprint(sys.argv[1:])\n");
		const out = await runPython.run({ script: "sub/argv.py", args: 'one "two words" ; echo hi' }, ctx(dir));
		expect(out.ok).toBe(true);
		expect(out.text).toContain("Exit code: 0");
		expect(out.text).toContain("['one', 'two words', ';', 'echo', 'hi']");
	});

	it("reports a nonzero exit as not ok", async () => {
		const dir = await makeTempDir("py-fail-");
		await writeFile(path.join(dir, "bad.py"), "import sys\nprint('boom')\nsys.exit(3)\n");
		const out = await runPython.run({ script: "bad.py" }, ctx(dir));
		expect(out.ok).toBe(false);
		expect(out.text).toContain("Exit code: 3");
		expect(out.text).toContain("boom");
	});
});

describe("python subagent wiring", () => {
	it("fpga offers python only in chat and agents/python loads with run_python", async () => {
		const fpga = JSON.parse(await readFile(path.resolve("agents/fpga/agent.json"), "utf8")) as { subagents: string[]; chatSubagents: string[]; tools: string[] };
		expect(fpga.subagents).not.toContain("python");
		expect(fpga.chatSubagents).toEqual(["python"]);
		expect(fpga.tools).not.toContain("run_python");
		const workflow = await loadAgent(path.resolve("agents/fpga"));
		expect(workflow.systemPrompt).not.toMatch(/python/i);
		expect(workflow.systemPrompt).not.toContain("synthesis or implementation tools");
		const chat = await loadAgent(path.resolve("agents/fpga"), { chat: true });
		expect(chat.specs.map((s) => s.name)).toContain("ask_agent");
		expect(chat.systemPrompt).toContain("Ask python to write or run a Python script");
		expect(chat.systemPrompt).toContain("synthesis or implementation tools");
		const python = await loadAgent(path.resolve("agents/python"));
		expect(python.specs.map((s) => s.name)).toContain("run_python");
		expect(python.agentFile.name).toBe("Python helper");
	});
});

describe("chatTools", () => {
	it("loadAgent for fpga adds run_shell only when chat is set", async () => {
		const fpga = path.resolve("agents/fpga");
		const file = JSON.parse(await readFile(path.join(fpga, "agent.json"), "utf8")) as { tools: string[]; chatTools: string[] };
		expect(file.chatTools).toEqual(["run_shell", "vivado_build", "vivado_job", "vivado_report"]);
		expect(file.tools).not.toContain("run_shell");
		const workflow = await loadAgent(fpga);
		expect(workflow.specs.map((s) => s.name)).not.toContain("run_shell");
		expect(workflow.systemPrompt).not.toContain("Use run_shell");
		const chat = await loadAgent(fpga, { chat: true });
		expect(chat.specs.map((s) => s.name)).toContain("run_shell");
		expect(chat.systemPrompt).toContain("Use run_shell");
	});
});

describe("chat path with project tools", () => {
	it("exposes a project agentTools command to the model in an fpga chat session", async () => {
		const dir = await makeTempDir("py-chat-");
		const runsDir = await makeTempDir("py-runs-");
		await writeFile(path.join(dir, "project.json"), JSON.stringify({
			commands: { synthesis: { run: 'node -e "process.exit(0)"', label: "Synthesis", seconds: 60 } },
			agentTools: ["synthesis"],
		}));
		expect(buildProjectCommandTools((await loadProjectConfig(dir)).config).map((t) => t.name)).toEqual(["synthesis"]);
		const seen: string[] = [];
		const fetchFn: typeof fetch = async (_url, init) => {
			const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: { role: string; content: string }[] };
			seen.push(body.messages?.find((m) => m.role === "system")?.content ?? "");
			const stream = new ReadableStream({
				start(controller) {
					controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: "Done." }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 2 } })}\n\n`));
					controller.enqueue(new TextEncoder().encode("data: [DONE]\n\n"));
					controller.close();
				},
			});
			return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
		};
		const session = await createSession({
			id: "s-fpga-chat",
			agentDir: path.resolve("agents/fpga"),
			workspace: dir,
			server: { baseUrl: "http://127.0.0.1:1/v1", model: "m" },
			commands: { compile: [], simulate: [] },
			runsDir,
			askFirst: false,
			mode: "act",
			// IP pins scan a locally installed Vivado catalog on the first turn
			// (~2 s); this test is about project tools, not IP pins.
			ipPins: false,
			fetchFn,
		});
		session.send("hello");
		for (let waited = 0; seen.length === 0 && waited < 5000; waited += 25) await new Promise((r) => setTimeout(r, 25));
		await session.close();
		expect(seen[0]).toContain("- synthesis: Runs the project's Synthesis command");
		expect(seen[0]).toContain("- run_shell:");
		expect(seen[0]).toContain("Use run_shell for build, git and tool commands");
	});
});
