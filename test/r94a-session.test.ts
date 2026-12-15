import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSession } from "../src/session.ts";
import type { SessionEvent } from "../src/shared/api.ts";
import type { Session } from "../src/shared/engine.ts";
import type { Exec } from "../src/types.ts";

function fakeModel(replies: string[]) {
	let n = 0;
	const fetchFn = (async () => {
		const content = replies[n++] ?? "Done.";
		return new Response(JSON.stringify({ choices: [{ message: { content, reasoning: "" }, finish_reason: "stop" }], usage: { prompt_tokens: 50, completion_tokens: 5 } }), { status: 200, headers: { "content-type": "application/json" } });
	}) as unknown as typeof fetch;
	return { fetchFn };
}

const passExec: Exec = async () => ({ code: 0, stdout: "PASS: a\nPASS: b\n", stderr: "", timedOut: false, notFound: false });
const BENCH = "module tb;\n\t// CHECKS BEGIN\n\t// CHECKS END\nendmodule\n";
const CALL_DUT = "@tool write_file\npath: dut.sv\n---\nmodule dut;\nendmodule\n@end";
const COMPILE = "@tool compile\nfiles: dut.sv tb.sv\n@end";
const SIM = "@tool run_sim\nfiles: dut.sv tb.sv\n@end";
const SIM_OTHER = "@tool run_sim\nfiles: dut.sv tb_other.sv\n@end";
const CHECKS = "@tool tb_checks\npath: tb.sv\n---\ncheck(1, 1, \"x\");\n@end";

let root: string;
let workspace: string;
beforeEach(async () => {
	root = await mkdtemp(path.join(os.tmpdir(), "agentbench-r94a-"));
	workspace = path.join(root, "work");
	await mkdir(path.join(root, "agents", "fpga"), { recursive: true });
	await mkdir(workspace, { recursive: true });
	await writeFile(path.join(root, "agents", "fpga", "agent.json"), JSON.stringify({ name: "FPGA agent", tools: ["read_file", "write_file", "replace_lines", "tb_checks", "tb_skeleton", "compile", "run_sim"] }));
	await writeFile(path.join(root, "agents", "fpga", "prompt.md"), "You are an FPGA engineer.\n");
	await writeFile(path.join(workspace, "tb.sv"), BENCH);
	await writeFile(path.join(workspace, "tb_other.sv"), "module tb_other; endmodule\n");
});
afterEach(() => rm(root, { recursive: true, force: true }));

async function open(replies: string[], askFirst: boolean) {
	return createSession({
		id: "r94a", agentDir: path.join(root, "agents", "fpga"), workspace,
		server: { baseUrl: "http://fake/v1", model: "fake" },
		commands: { compile: ["iverilog"], simulate: ["vvp"] },
		runsDir: path.join(root, "runs"), askFirst, verifyAfterEdit: true, exec: passExec, fetchFn: fakeModel(replies).fetchFn,
	});
}

/** Sends one message and waits for idle. `decide` answers each pending proposal by path (default accept). */
async function turn(session: Session, text: string, decide: (path: string) => boolean = () => true) {
	let worked = false;
	const done = new Promise<void>((resolve) => {
		const off = session.subscribe((e: SessionEvent) => {
			if (e.type === "proposal" && e.state === "pending") session.resolve(e.id, decide(e.path));
			if (e.type === "status" && e.state !== "idle") worked = true;
			if (e.type === "status" && e.state === "idle" && worked) { off(); resolve(); }
		});
	});
	session.send(text);
	await done;
}
const lastWalkthrough = (s: Session) => s.events.filter((e) => e.type === "walkthrough").at(-1) as Extract<SessionEvent, { type: "walkthrough" }> | undefined;

describe("R9.4a through a fake-model session", () => {
	it("1. a tb_checks write after a passing simulation makes the verdict stale and names the bench", async () => {
		const session = await open([CALL_DUT, COMPILE, SIM, CHECKS, "Verified.", "Verified.", "Verified."], false);
		await turn(session, "Create dut, simulate it, then add checks to tb.sv.");
		expect(await readFile(path.join(workspace, "tb.sv"), "utf8")).toContain("check(1, 1");
		const wt = lastWalkthrough(session);
		expect(wt?.verdict?.state).not.toBe("passed");
		expect(wt?.verification).not.toBe("passed");
		expect(JSON.stringify(wt?.verdict)).toContain("tb.sv");
	});

	it("3. simulating a different bench afterwards still leaves the changed bench uncovered", async () => {
		const session = await open([CALL_DUT, COMPILE, SIM, CHECKS, SIM_OTHER, "Verified.", "Verified.", "Verified."], false);
		await turn(session, "Create dut, simulate, change tb.sv, then simulate tb_other.");
		const wt = lastWalkthrough(session);
		expect(wt?.verdict?.state).not.toBe("passed");
		expect(wt?.verdict?.uncovered?.some((u) => u.files.includes("tb.sv"))).toBe(true);
	});

	it("4. a fresh rerun of the changed bench and the DUT passes", async () => {
		const session = await open([CALL_DUT, COMPILE, SIM, CHECKS, COMPILE, SIM, "Verified.", "Verified."], false);
		await turn(session, "Create dut, simulate, add checks, then rerun.");
		expect(lastWalkthrough(session)?.verdict).toMatchObject({ state: "passed", remaining: [] });
	});

	it("refusal: a denied tb_checks approval changes nothing and keeps the evidence", async () => {
		const session = await open([CALL_DUT, COMPILE, SIM, CHECKS, "Verified.", "Verified."], true);
		const proposed: string[] = [];
		session.subscribe((e) => { if (e.type === "proposal" && e.state === "pending") proposed.push(e.path); });
		await turn(session, "Create dut, simulate, add checks.", (p) => p !== "tb.sv");
		// The bench write must be gated by an approval card, as write_file is, and the denial must leave the file alone.
		expect(proposed).toContain("tb.sv");
		expect(await readFile(path.join(workspace, "tb.sv"), "utf8")).toBe(BENCH);
		expect(lastWalkthrough(session)?.verdict).toMatchObject({ state: "passed", remaining: [] });
	});

	it("restore: restoring the bench checkpoint brings the file back and reports it", async () => {
		const session = await open([CALL_DUT, COMPILE, SIM, "Verified.", "Verified.", CHECKS, "Done.", "Done."], false);
		await turn(session, "Create dut and simulate it.");
		expect(lastWalkthrough(session)?.verdict?.state).toBe("passed");
		await turn(session, "Add checks to tb.sv.");
		expect(await readFile(path.join(workspace, "tb.sv"), "utf8")).not.toBe(BENCH);
		// A bench change made by tb_checks must be checkpointed before the write like write_file is.
		const result = await session.restoreCheckpoint!(2, "files");
		expect(result.restored).toContain("tb.sv");
		expect(await readFile(path.join(workspace, "tb.sv"), "utf8")).toBe(BENCH);
		expect(session.events.some((e) => e.type === "file" && e.path === "tb.sv")).toBe(true);
	});
});
