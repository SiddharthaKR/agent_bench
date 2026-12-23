// IL3b: Vivado's "[Common 17-345] A valid license was not found" is the machine's licence. The first failure in a turn
// says so; the second ends the turn's tool calls with one final answer. Synthetic project and fake Vivado only.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSession, type ResumableSession as Session } from "../src/session.ts";
import type { SessionEvent } from "../src/shared/api.ts";
import { realExec } from "../src/tools/exec.ts";
import { vivadoBuild } from "../src/tools/vivado_build.ts";
import { buildProjectCommandTools } from "../src/project-tools.ts";
import { licenceNote, licenceStop, missingLicence } from "../src/tools/xilinx_digest.ts";
import type { ProjectConfig } from "../src/project.ts";
import type { ToolContext } from "../src/types.ts";

const LICENCE = "ERROR: [Common 17-345] A valid license was not found for feature 'Synthesis' and/or device 'xcfake1'. Please run the Vivado License Manager for assistance.";
const FAKE = "const fs=require('fs');process.stdout.write(fs.readFileSync(process.argv[process.argv.indexOf('--out')+1],'utf8'));process.exit(Number(process.argv[process.argv.indexOf('--code')+1]||0));\n";

let root: string;
beforeEach(async () => {
	root = await mkdtemp(path.join(os.tmpdir(), "il3b-"));
	await writeFile(path.join(root, "fake.cjs"), FAKE);
	await writeFile(path.join(root, "fail.txt"), `INFO: start synth_design\n${LICENCE}\nsynth_design failed\n`);
	await writeFile(path.join(root, "warn.txt"), `WARNING: [Common 17-345] A valid license was not found for feature 'Extra'.\nINFO: done\n`);
	await mkdir(path.join(root, "rtl"));
	await writeFile(path.join(root, "rtl", "top.v"), "module top; endmodule\n");
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); await rm(`${root}-runs`, { recursive: true, force: true }); delete process.env.AGENT_BENCH_VIVADO; });

const ctx = (): ToolContext => ({ workspace: root, exec: realExec, commands: { compile: [], simulate: [] } });

describe("IL3b the three Vivado tools carry the message the check matches", () => {
	it("run_shell, vivado_build and a project command", async () => {
		const { runShell } = await import("../src/tools/run_shell.ts");
		const shell = await runShell.run({ command: "node fake.cjs --out fail.txt --code 1" }, ctx());
		expect(missingLicence(shell.text, !shell.ok)).toBe(true);

		const bat = path.join(root, process.platform === "win32" ? "vivado.cmd" : "vivado");
		await writeFile(bat, process.platform === "win32" ? `@echo off\r\nnode "%~dp0fake.cjs" --out "%~dp0fail.txt" --code 1\r\n` : `#!/bin/sh\nexec node "$(dirname "$0")/fake.cjs" --out "$(dirname "$0")/fail.txt" --code 1\n`, { mode: 0o755 });
		process.env.AGENT_BENCH_VIVADO = bat;
		const build = await vivadoBuild.run({ top: "top", part: "xcku5p-ffvb676-2-e", sources: "rtl/top.v" }, ctx());
		expect(build.ok).toBe(false);
		expect(missingLicence(build.text, !build.ok)).toBe(true);

		const config = { commands: [{ name: "synth", label: "Synth", run: "node fake.cjs --out fail.txt --code 1", seconds: 30, agentTool: true }] } as unknown as ProjectConfig;
		const [tool] = buildProjectCommandTools(config);
		const project = await tool!.run({}, ctx());
		expect(missingLicence(project.text, !project.ok)).toBe(true);
	}, 60_000);
	it("matches the exact message only, and not a run that succeeded", () => {
		expect(missingLicence("ERROR: license check failed", true)).toBe(false);
		expect(missingLicence("WARNING: [Common 17-345] A valid license was not found for feature 'Extra'.", false)).toBe(false);
		expect(missingLicence(LICENCE, true)).toBe(true);
	});
});

describe("IL3b in a session", () => {
	const call = (name: string, args: Record<string, string>) => `@tool ${name}\n${Object.entries(args).map(([k, v]) => `${k}: ${v}`).join("\n")}\n@end`;
	function fakeModel(replies: string[]) {
		const requests: { messages: { role: string; content: string }[]; tools?: unknown }[] = [];
		const fetchFn = (async (_u: unknown, init?: { body?: unknown }) => {
			requests.push(JSON.parse(String(init?.body)));
			const content = replies[requests.length - 1] ?? "Done.";
			return new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop" }], usage: { prompt_tokens: 50, completion_tokens: 5 } }), { status: 200, headers: { "content-type": "application/json" } });
		}) as unknown as typeof fetch;
		return { fetchFn, requests };
	}
	function idleAfterWork(session: Session) {
		let worked = false;
		return new Promise<void>((resolve) => {
			const check = (e: SessionEvent) => { if (e.type !== "status") return; if (e.state !== "idle") worked = true; else if (worked) resolve(); };
			session.events.forEach(check); session.subscribe(check);
		});
	}
	async function run(replies: string[], ja = false) {
		const model = fakeModel(replies);
		const session = await createSession({
			id: "il3b", agentDir: path.resolve(import.meta.dirname, "../agents/fpga"), workspace: root, server: { baseUrl: "http://fake/v1", model: "fake" },
			commands: { compile: [], simulate: [] }, runsDir: `${root}-runs`, askFirst: false, exec: realExec, fetchFn: model.fetchFn, ...(ja ? { responseLanguage: "ja" as const } : {}),
		});
		const done = idleAfterWork(session);
		session.send("Synthesize the design.");
		await done;
		const results = model.requests.at(-1)!.messages.filter((m) => m.role === "user").map((m) => m.content).join("\n");
		const steps = session.events.filter((e): e is Extract<SessionEvent, { type: "step" }> => e.type === "step" && e.status !== "running" && e.status !== "waiting");
		return { model, results, steps };
	}
	const failing = call("run_shell", { command: "node fake.cjs --out fail.txt --code 1" });
	it.each([false, true])("first failure explains, second stops the turn's tool calls (ja=%s)", async (ja) => {
		const { results, steps, model } = await run([failing, failing, failing, "The machine has no Vivado licence."], ja);
		expect(results).toContain(licenceNote(ja));
		expect(results).toContain(licenceStop(ja));
		expect(steps.filter((s) => s.tool === "run_shell" && s.status === "error")).toHaveLength(2);
		expect(steps.filter((s) => s.status === "blocked").length).toBeGreaterThanOrEqual(1);
		expect(model.requests.length).toBeLessThanOrEqual(4);
	}, 60_000);
	it("a licence warning followed by success, and a later read after the first failure, are not stopped", async () => {
		const { results, steps } = await run([call("run_shell", { command: "node fake.cjs --out warn.txt --code 0" }), failing, call("read_file", { path: "rtl/top.v" }), "Licence missing; the file reads fine."]);
		expect(results.split(licenceNote(false)).length - 1).toBe(1);
		expect(results).not.toContain(licenceStop(false));
		expect(steps.map((s) => `${s.tool}:${s.status}`)).toEqual(["run_shell:ok", "run_shell:error", "read_file:ok"]);
	}, 60_000);
});
