import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSession } from "../src/session.ts";
import type { SessionEvent } from "../src/shared/api.ts";
import type { Session } from "../src/shared/engine.ts";
import type { Exec } from "../src/types.ts";

// Codex review 8 (CR-15): every synchronous file access the session makes, to show that choosing named files reads no
// contents and touches nothing outside the workspace.
const touched = vi.hoisted(() => [] as string[]);
vi.mock("node:fs", async (original) => {
	const real = await original<typeof import("node:fs")>();
	const record = <T extends (...args: never[]) => unknown>(name: string, fn: T) => ((...args: Parameters<T>) => { touched.push(`${name} ${String(args[0])}`); return fn(...args); }) as T;
	return { ...real, default: real, readFileSync: record("read", real.readFileSync), statSync: record("stat", real.statSync), existsSync: record("exists", real.existsSync) };
});

// RFSoC board t09 (0/6 graded rounds): "check_timing.tcl only prints pass or fail. Make it also print WNS and WHS..." The model
// loaded a Vivado skill, tried vivado_build and run_shell on the block design, and never opened the 19-line script. A change
// request that names small project files now has them read by the harness first, through the normal tool path.
describe("a change request that names small project files", { timeout: 30_000 }, () => {
	let root: string;
	const okExec: Exec = async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false });
	const script = "set rpt [lindex $argv 0]\nif {[string match *VIOLATED* [read [open $rpt]]]} { puts FAIL; exit 1 }\nputs PASS\n";
	const open = async (replies: string[], ja = false) => {
		root = await fs.mkdtemp(path.join(os.tmpdir(), "named-read-"));
		const workspace = path.join(root, "work");
		await fs.mkdir(path.join(root, "agents", "fpga"), { recursive: true });
		await fs.mkdir(path.join(workspace, "base"), { recursive: true });
		await fs.writeFile(path.join(root, "agents", "fpga", "agent.json"), JSON.stringify({ name: "FPGA agent", tools: ["read_file", "edit_text", "search_code"], smallFileLines: 0 }));
		await fs.writeFile(path.join(root, "agents", "fpga", "prompt.md"), "You are an engineer.\n");
		await fs.writeFile(path.join(workspace, "base", "check.tcl"), script);
		await fs.writeFile(path.join(workspace, "base", "big.tcl"), Array.from({ length: 400 }, (_, i) => `set value_number_${i} ${i}`).join("\n"));
		for (const name of ["a.tcl", "b.tcl", "c.tcl"]) await fs.writeFile(path.join(workspace, "base", name), "puts PASS\n");
		// Outside the workspace: a file beside it, and a folder linked into it.
		await fs.mkdir(path.join(root, "outside"));
		await fs.writeFile(path.join(root, "outside", "secret.tcl"), "puts secret\n");
		await fs.writeFile(path.join(root, "beside.tcl"), "puts beside\n");
		await fs.symlink(path.join(root, "outside"), path.join(workspace, "ext"), "junction");
		const bodies: string[] = [];
		let n = 0;
		const fetchFn = (async (_url: unknown, init: { body: string }) => {
			bodies.push(init.body);
			return new Response(JSON.stringify({ choices: [{ message: { content: replies[n++] ?? "Done." }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 5 } }), { status: 200, headers: { "content-type": "application/json" } });
		}) as unknown as typeof fetch;
		const session = await createSession({ id: "s1", agentDir: path.join(root, "agents", "fpga"), workspace, server: { baseUrl: "http://fake/v1", model: "fake" }, commands: { compile: ["iverilog", "-o", "{out}", "{files}"], simulate: ["vvp", "{out}"] }, runsDir: path.join(root, "runs"), askFirst: false, exec: okExec, fetchFn, ...(ja ? { responseLanguage: "ja" as const } : {}) });
		return { session, bodies, workspace };
	};
	afterEach(() => fs.rm(root, { recursive: true, force: true }));
	const idle = (session: Session) => new Promise<void>((resolve) => {
		let worked = false;
		const off = session.subscribe((e) => { if (e.type !== "status") return; if (e.state !== "idle") worked = true; else if (worked) { off(); resolve(); } });
	});
	const steps = (session: Session) => {
		const last = new Map<string, Extract<SessionEvent, { type: "step" }>>();
		for (const e of session.events) if (e.type === "step") last.set(e.id, e);
		return [...last.values()];
	};
	const edit = "@tool edit_text\npath: base/check.tcl\n---\nputs PASS\n=======\nputs \"WNS ok\"\nputs PASS\n@end";

	for (const ja of [false, true]) it(`reads the named file before the first model call, which then sees it (${ja ? "JA" : "EN"})`, async () => {
		const { session, bodies, workspace } = await open([edit, ja ? "変更しました。" : "Changed."], ja);
		const done = idle(session);
		session.send(ja ? "base/check.tcl は PASS か FAIL しか表示しません。WNS も表示するようにしてください。" : "base/check.tcl only prints pass or fail. Make it also print WNS.");
		await done;
		const all = steps(session);
		expect(all.map((s) => `${s.tool} ${s.target} ${s.status}`)).toEqual(["read_file base/check.tcl ok", "edit_text base/check.tcl ok"]);
		// The read cost no model call: the first request already carries the file.
		expect(bodies).toHaveLength(2);
		expect(bodies[0]).toContain("lines 1-3 of 3");
		expect(await fs.readFile(path.join(workspace, "base", "check.tcl"), "utf8")).toContain("WNS ok");
	});

	it("does not read for a question, a file too long to read whole, or a file that does not exist", async () => {
		for (const request of ["What does base/check.tcl print?", "Make base/big.tcl also set v400.", "Make base/missing.tcl print WNS."]) {
			const { session, bodies } = await open(["Answer."]);
			const done = idle(session);
			session.send(request);
			await done;
			expect(steps(session).filter((s) => s.tool === "read_file" && s.id.startsWith("named-read")), request).toEqual([]);
			expect(bodies.length, request).toBeGreaterThan(0);
			await fs.rm(root, { recursive: true, force: true });
		}
	});

	for (const ja of [false, true]) it(`skips a link out of the workspace and a path outside it without touching them, and stops at two files (${ja ? "JA" : "EN"})`, async () => {
		const { session, bodies } = await open([ja ? "完了しました。" : "Done."], ja);
		touched.length = 0;
		const done = idle(session);
		session.send(ja ? "ext/secret.tcl、../beside.tcl、base/a.tcl、base/b.tcl、base/c.tcl に WNS も表示するようにしてください。" : "Make ext/secret.tcl, ../beside.tcl, base/a.tcl, base/b.tcl and base/c.tcl also print WNS.");
		await done;
		expect(steps(session).filter((s) => s.tool === "read_file").map((s) => s.target)).toEqual(["base/a.tcl", "base/b.tcl"]);
		expect(bodies.join("\n")).not.toContain("puts secret");
		expect(bodies.join("\n")).not.toContain("puts beside");
		// The session never read, statted or checked anything outside the workspace, and read no named file's contents itself.
		const outside = touched.filter((t) => /outside|beside/.test(t) && !/[\\/]work[\\/]ext/.test(t));
		expect(outside).toEqual([]);
		expect(touched.filter((t) => t.startsWith("read ") && /base[\\/][abc]\.tcl/.test(t))).toEqual([]);
	});

	it("reads once per request: a reminder or a later turn does not read again", async () => {
		const { session } = await open(["I will now change base/check.tcl.", edit, "Changed.", "Nothing else to do."]);
		let done = idle(session);
		session.send("base/check.tcl only prints pass or fail. Make it also print WNS.");
		await done;
		expect(steps(session).filter((s) => s.tool === "read_file")).toHaveLength(1);
		done = idle(session);
		session.send("Thanks, that is all.");
		await done;
		expect(steps(session).filter((s) => s.tool === "read_file")).toHaveLength(1);
	});
});
