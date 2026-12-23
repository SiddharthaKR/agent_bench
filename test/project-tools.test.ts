import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildProjectCommandTools } from "../src/project-tools.ts";
import { loadProjectConfig } from "../src/project.ts";
import { createSession } from "../src/session.ts";
import { buildWalkthrough } from "../src/walkthrough.ts";
import { realExec } from "../src/tools/index.ts";
import type { ToolContext } from "../src/types.ts";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
	const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(async () => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		// chain-7 suite (7b3894d): under load a process tree killed on Windows can still hold its folder for a moment
		// (EBUSY). Node retries such errors; a process that survived the kill keeps the folder and still fails here.
		await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
	}
});

/** Waits for the model call a session makes after send, instead of a fixed delay that load can outlast (chain-7 suite). */
async function until(check: () => boolean, ms = 10_000): Promise<void> {
	const start = Date.now();
	while (!check() && Date.now() - start < ms) await new Promise((r) => setTimeout(r, 20));
}

function makeCtx(workspace: string): ToolContext {
	return {
		workspace,
		exec: realExec,
		commands: { compile: [], simulate: [] },
	};
}

describe("project command agent tools", () => {
	it("creates tools only for commands listed in agentTools with no arguments", async () => {
		const dir = await makeTempDir("proj-tools-");
		await writeFile(path.join(dir, "project.json"), JSON.stringify({
			commands: {
				sim: { run: "echo sim-ok", label: "Sim", seconds: 60 },
				build: { run: "echo build-ok", label: "Full build", seconds: 3600 },
			},
			agentTools: ["sim"],
		}));
		const loaded = await loadProjectConfig(dir);
		const tools = buildProjectCommandTools(loaded.config);
		expect(tools.map((t) => t.name)).toEqual(["sim"]);
		expect(tools[0]!.summary).toBe("Runs the project's Sim command: echo sim-ok.");
		expect(tools[0]!.args).toEqual([]);
		expect(tools[0]!.body).toBeUndefined();

		const rejected = await tools[0]!.run({ extra: "rm -rf /" }, makeCtx(dir));
		expect(rejected.ok).toBe(false);
		expect(rejected.text).toMatch(/no arguments/i);
	});

	it("returns no tools when project.json is missing", async () => {
		const dir = await makeTempDir("proj-missing-");
		const loaded = await loadProjectConfig(dir);
		expect(loaded.exists).toBe(false);
		expect(buildProjectCommandTools(loaded.config)).toEqual([]);
	});

	it("trims output to the last 80 lines and caps parsed problems at 10 with hints", async () => {
		const dir = await makeTempDir("proj-trim-");
		const script = [
			"for (let i = 1; i <= 100; i++) console.log('line-' + i);",
			"for (let i = 1; i <= 12; i++) console.error(`ERROR: [VRFC 10-2989] Unable to bind wire/reg/memory 's${i}' [ip/a.sv:${i}]`);",
			"process.exit(1);",
		].join(" ");
		const scriptFile = path.join(dir, "diagnostics.cjs");
		await writeFile(scriptFile, script);
		await writeFile(path.join(dir, "project.json"), JSON.stringify({
			commands: {
				sim: { run: `node "${scriptFile}"`, label: "Sim", seconds: 30 },
			},
			agentTools: ["sim"],
		}));
		const loaded = await loadProjectConfig(dir);
		const [tool] = buildProjectCommandTools(loaded.config);
		const out = await tool!.run({}, makeCtx(dir));
		expect(out.ok).toBe(false);
		expect(out.text).toContain("Exit code: 1");
		expect(out.text).not.toContain("line-1\n");
		expect(out.text).toContain("line-100");
		const problemsSection = out.text.split("\nProblems:\n")[1] ?? "";
		const problemMatches = problemsSection.match(/\[VRFC 10-2989\]/g) ?? [];
		expect(problemMatches.length).toBe(10);
		expect(problemsSection).toContain("this name is not declared in this module.");
	});

	it("marks ok false when an error appears after 10 warnings even with exit code 0", async () => {
		const dir = await makeTempDir("proj-11th-");
		const script = [
			"for (let i = 1; i <= 10; i++) console.log(`a.v:${i}: warning: w${i}`);",
			"console.log('a.v:11: error: fatal');",
		].join(" ");
		const scriptFile = path.join(dir, "diagnostics.cjs");
		await writeFile(scriptFile, script);
		await writeFile(path.join(dir, "project.json"), JSON.stringify({
			commands: {
				sim: { run: `node "${scriptFile}"`, label: "Sim", seconds: 30 },
			},
			agentTools: ["sim"],
		}));
		const loaded = await loadProjectConfig(dir);
		const [tool] = buildProjectCommandTools(loaded.config);
		const out = await tool!.run({}, makeCtx(dir));
		expect(out.ok).toBe(false);
		const problemsSection = out.text.split("\nProblems:\n")[1] ?? "";
		expect(problemsSection.match(/^- (?:warning|error):/gm)?.length).toBe(10);
	});

	it("kills the whole process tree when the command exceeds its seconds limit", async () => {
		const dir = await makeTempDir("proj-timeout-");
		const childCmd = "const { spawn } = require('node:child_process'); spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' }); setInterval(()=>{},1000);";
		await writeFile(path.join(dir, "project.json"), JSON.stringify({
			commands: {
				hang: { run: `node -e "${childCmd}"`, label: "Hang", seconds: 1 },
			},
			agentTools: ["hang"],
		}));
		const loaded = await loadProjectConfig(dir);
		const [tool] = buildProjectCommandTools(loaded.config);
		const started = Date.now();
		const out = await tool!.run({}, makeCtx(dir));
		const elapsed = Date.now() - started;
		expect(out.ok).toBe(false);
		expect(out.text).toMatch(/timed out/i);
		expect(elapsed).toBeLessThan(8000);
	}, 15000);

	it("excludes project command tools in plan mode and includes them in act mode", async () => {
		const dir = await makeTempDir("proj-session-");
		const agentDir = await makeTempDir("proj-agent-");
		const runsDir = await makeTempDir("proj-runs-");
		await writeFile(path.join(dir, "project.json"), JSON.stringify({
			commands: {
				sim: { run: "echo ok", label: "Sim", seconds: 60 },
			},
			agentTools: ["sim"],
		}));
		await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "Test", tools: ["read_file"] }));
		await writeFile(path.join(agentDir, "prompt.md"), "You are a test agent.");

		const seenPrompts: string[] = [];
		const fetchFn: typeof fetch = async (_url, init) => {
			const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: { role: string; content: string }[] };
			const sys = body.messages?.find((m) => m.role === "system")?.content ?? "";
			seenPrompts.push(sys);
			const stream = new ReadableStream({
				start(controller) {
					controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: "Done." }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 2 } })}\n\n`));
					controller.enqueue(new TextEncoder().encode("data: [DONE]\n\n"));
					controller.close();
				},
			});
			return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
		};

		const planSession = await createSession({
			id: "s-plan",
			agentDir,
			workspace: dir,
			server: { baseUrl: "http://127.0.0.1:1/v1", model: "m" },
			commands: { compile: [], simulate: [] },
			runsDir,
			askFirst: false,
			mode: "plan",
			fetchFn,
		});
		planSession.send("hello");
		await until(() => seenPrompts.length >= 1);
		planSession.close();
		expect(seenPrompts[0]).not.toContain("- sim:");

		const actSession = await createSession({
			id: "s-act",
			agentDir,
			workspace: dir,
			server: { baseUrl: "http://127.0.0.1:1/v1", model: "m" },
			commands: { compile: [], simulate: [] },
			runsDir,
			askFirst: false,
			mode: "act",
			fetchFn,
		});
		actSession.send("hello");
		await until(() => seenPrompts.length >= 2);
		actSession.close();
		expect(seenPrompts[1]).toContain("- sim: Runs the project's Sim command: echo ok.");
	});

	it("lists project command tool steps as checks in the walkthrough", () => {
		const wt = buildWalkthrough({
			id: "w1",
			events: [
				{ type: "step", id: "1", tool: "sim", target: "", status: "error", thinking: "", call: "@tool sim\n@end", result: "Exit code: 1\nERROR: [VRFC 10-2989] bad" },
				{ type: "step", id: "2", tool: "sim", target: "", status: "ok", thinking: "", call: "@tool sim\n@end", result: "Exit code: 0" },
			],
			modelCalls: 2,
			seconds: 1.5,
			checkTools: new Set(["sim"]),
		});
		expect(wt?.checks).toEqual([
			{ tool: "sim", target: "", passed: false, error: "ERROR: [VRFC 10-2989] bad" },
			{ tool: "sim", target: "", passed: true },
		]);
	});

	it("keeps the end of very long output, where the errors are", async () => {
		const dir = await makeTempDir("pt-long-");
		const script = path.join(dir, "long.cjs");
		await writeFile(script, "process.stdout.write('x'.repeat(300000) + '\\nERROR: [VRFC 10-2989] the last error [a.sv:3]\\n')");
		const [tool] = buildProjectCommandTools({ commands: [{ name: "sim", run: `node "${script}"`, label: "Sim", seconds: 30, agentTool: true }], agentTools: ["sim"] });
		const result = await tool!.run({}, makeCtx(dir));
		expect(result.text).toContain("the last error");
	});
});
