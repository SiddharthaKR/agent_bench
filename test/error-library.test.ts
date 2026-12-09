import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	DEFAULT_LIBRARY_DIR, PROVENANCE, confirmEntry, deleteEntry, getEntry, libraryHints, loadEntries, makeLibraryContext, matchEntries,
	observeCheck, patternFromLine, queryLibrary, setStatus, storeCloudCandidate, validateEntry, writeEntry,
	type LibraryEntry,
} from "../src/error-library/index.ts";
import { compile } from "../src/tools/compile.ts";
import { runSim } from "../src/tools/run_sim.ts";
import { simHints } from "../src/tools/sim_hints.ts";
import { createWorkflowRun } from "../src/workflow.ts";
import type { Workflow, WorkflowStep } from "../src/shared/api.ts";
import type { WorkflowRun } from "../src/shared/engine.ts";
import type { ExecResult, ToolContext } from "../src/types.ts";

let dir: string;
let workspace: string;
beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "errlib-"));
	workspace = await mkdtemp(join(tmpdir(), "errlib-ws-"));
});
afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
	await rm(workspace, { recursive: true, force: true });
});

function entry(id: string, changes: Partial<LibraryEntry> = {}): LibraryEntry {
	return {
		id, title: id, check: "compile", tool: "any", language: "Verilog/SystemVerilog",
		pattern: { text: "frobnicate failed" }, cause: "cause", fix: `fix for ${id}`,
		source: { kind: "run", ref: "run r0", run: "r0" }, status: "confirmed", date: "2026-11-29", ...changes,
	};
}

describe("schema and store", () => {
	it("rejects missing provenance, bad status, bad id, bad or oversized patterns", () => {
		expect(validateEntry(entry("ok"))).toEqual([]);
		expect(validateEntry({ ...entry("ok"), source: undefined }).join(" ")).toContain("source");
		expect(validateEntry({ ...entry("ok"), source: { kind: "run", ref: " " } }).join(" ")).toContain("source.ref");
		expect(validateEntry({ ...entry("ok"), status: "seeded" }).join(" ")).toContain("status");
		expect(validateEntry(entry("../escape")).join(" ")).toContain("id");
		expect(validateEntry(entry("ok", { pattern: { text: "(" } })).join(" ")).toContain("regular expression");
		expect(validateEntry(entry("ok", { pattern: { text: "a".repeat(301) } })).join(" ")).toContain("longer");
		expect(validateEntry(entry("ok", { pattern: {} })).join(" ")).toContain("needs text");
		expect(() => writeEntry(entry("../escape"), dir)).toThrow();
		expect(() => deleteEntry("../x", dir)).toThrow(/Unsafe/);
	});

	it("persists only the intended files and skips broken ones", async () => {
		writeEntry(entry("one"), dir);
		writeEntry(entry("two"), dir);
		await writeFile(join(dir, "broken.json"), "{not json");
		await writeFile(join(dir, "wrong-name.json"), JSON.stringify(entry("other")));
		expect(loadEntries(dir).map((item) => item.id)).toEqual(["one", "two"]);
		expect(deleteEntry("one", dir)).toBe(true);
		expect(deleteEntry("one", dir)).toBe(false);
		expect((await readdir(dir)).sort()).toEqual(["broken.json", "two.json", "wrong-name.json"]);
	});

	it("uses the configured library directory when no directory is supplied", () => {
		const prior = process.env.AGENT_BENCH_LIBRARY_DIR;
		try {
			writeEntry(entry("configured"), dir);
			process.env.AGENT_BENCH_LIBRARY_DIR = dir;
			expect(loadEntries().map((item) => item.id)).toEqual(["configured"]);
		} finally {
			if (prior === undefined) delete process.env.AGENT_BENCH_LIBRARY_DIR;
			else process.env.AGENT_BENCH_LIBRARY_DIR = prior;
		}
	});
});

describe("matching and hints", () => {
	const obs = { check: "compile" as const, text: ["tb.v:3: frobnicate failed here"] };

	it("returns only confirmed entries, never candidates or rejected ones", () => {
		writeEntry(entry("a-confirmed"), dir);
		writeEntry(entry("b-candidate", { status: "candidate" }), dir);
		writeEntry(entry("c-rejected", { status: "rejected" }), dir);
		expect(matchEntries(loadEntries(dir), obs).map((item) => item.id)).toEqual(["a-confirmed"]);
		expect(queryLibrary(obs, { dir, statuses: ["candidate"] }).map((item) => item.id)).toEqual(["b-candidate"]);
	});

	it("never returns more than two hints, ranks stably, and uses the provenance wording", () => {
		for (const id of ["e", "d", "c", "b", "a"]) writeEntry(entry(id), dir);
		writeEntry(entry("best", { tool: "icarus" }), dir);
		const hints = libraryHints({ ...obs, tool: "icarus" }, makeLibraryContext({ hints: true, dir }));
		expect(hints).toEqual([`${PROVENANCE}fix for best`, `${PROVENANCE}fix for a`]);
		expect(PROVENANCE).toBe("Hint from the error library (a database of known error patterns and fixes collected from earlier runs; it may not apply to this design): ");
	});

	it("shortens a long hint and prefers the hint text over the fix", () => {
		writeEntry(entry("long", { fix: "x".repeat(1000) }), dir);
		writeEntry(entry("short", { hint: "short text", tool: "icarus" }), dir);
		const [first, second] = libraryHints({ ...obs, tool: "icarus" }, makeLibraryContext({ hints: true, dir }));
		expect(first).toBe(`${PROVENANCE}short text`);
		expect(second!.length).toBeLessThan(PROVENANCE.length + 330);
	});

	it("scopes by check kind, tool and language", () => {
		writeEntry(entry("sim-only", { check: "sim" }), dir);
		writeEntry(entry("vivado-only", { tool: "xilinx" }), dir);
		writeEntry(entry("hls-lang", { language: "Vitis" }), dir);
		expect(queryLibrary(obs, { dir }).map((item) => item.id)).toEqual(["hls-lang", "vivado-only"]);
		expect(queryLibrary({ ...obs, tool: "icarus" }, { dir }).map((item) => item.id)).toEqual(["hls-lang"]);
		expect(queryLibrary({ ...obs, language: "Verilog/SystemVerilog" }, { dir }).map((item) => item.id)).toEqual(["vivado-only"]);
	});

	it("matches a structured symptom without any check message", () => {
		writeEntry(entry("sat", { check: "symptom", pattern: { symptom: "stuck-at-max" } }), dir);
		expect(queryLibrary({ check: "symptom", symptoms: ["stuck-at-max"] }, { dir }).map((item) => item.id)).toEqual(["sat"]);
		expect(queryLibrary({ check: "symptom", symptoms: ["all-zero"] }, { dir })).toEqual([]);
	});

	it("gives no hints when the switch is off or there is no context", () => {
		writeEntry(entry("a"), dir);
		expect(libraryHints(obs, makeLibraryContext({ hints: false, collect: true, dir }))).toEqual([]);
		expect(libraryHints(obs, undefined)).toEqual([]);
	});
});

describe("shipped library", () => {
	const shipped = loadEntries(DEFAULT_LIBRARY_DIR);

	it("loads valid entries, each with a source, and covers the planned tools without VHDL", () => {
		expect(shipped.length).toBeGreaterThanOrEqual(35);
		const files = fs.readdirSync(DEFAULT_LIBRARY_DIR).filter((name) => name.endsWith(".json"));
		expect(shipped).toHaveLength(files.length);
		for (const item of shipped) expect(item.source.ref.trim()).not.toBe("");
		const tools = new Set(shipped.map((item) => item.tool));
		for (const tool of ["icarus", "verilator", "xilinx", "vitis-hls", "rfdc", "pyrpl", "dsp"]) expect(tools).toContain(tool);
		expect(JSON.stringify(shipped).toLowerCase()).not.toContain("vhdl");
	});

	it("holds the old built-in hints as confirmed entries and keeps every external seed a candidate", () => {
		const builtin = shipped.filter((item) => item.builtin);
		expect(builtin).toHaveLength(15);
		expect(builtin.every((item) => item.status === "confirmed")).toBe(true);
		// Runtime candidates may exist in a developer's working tree; this check is
		// about the shipped manual seed entries, not those untracked observations.
		const others = shipped.filter((item) => !item.builtin && item.source.kind === "manual");
		expect(others.every((item) => item.status === "candidate" && item.source.kind === "manual")).toBe(true);
		// No hint comes from them yet, whatever the failing text.
		const text = others.flatMap((item) => item.pattern.text ?? []);
		expect(libraryHints({ check: "command", text }, makeLibraryContext({ hints: true }))).toEqual([]);
	});

	it("never shows built-in entries as library hints (they keep their old wording)", () => {
		expect(libraryHints({ check: "compile", text: ["x.v:1: error: q is not a valid l-value in tb."] }, makeLibraryContext({ hints: true }))).toEqual([]);
	});
});

const DESIGN = "module a(input q, output y); assign y = q; endmodule";

describe("built-in hint parity", () => {
	async function compileText(stderr: string, source = DESIGN, extra?: Partial<ToolContext>) {
		await writeFile(join(workspace, "a.v"), source);
		const ctx: ToolContext = { workspace, commands: { compile: ["compiler"], simulate: [] }, exec: async () => ({ code: 1, stdout: "", stderr, notFound: false, timedOut: false }), ...extra };
		return (await compile.run({ files: "a.v" }, ctx)).text;
	}

	it.each([
		["a.v:1: error: Include file x.vh not found", DESIGN, "do not use `include. Give every file to compile or run_sim in the files argument instead."],
		["a.v:1: error: concatenation operand 14 has indefinite width", DESIGN, "inside { } every constant needs a size, for example 4'd14, not 14 or 'sd14."],
		["a.v:1: syntax error", "module a(input q); wire [13:0] x = 14'sd-8192; endmodule", "a sized constant cannot contain a minus sign. Write the value as a plain signed decimal, for example -8192."],
		["a.v:1: error: q is not a valid l-value in a.", DESIGN, "only a reg can be assigned in an always block; a wire needs assign."],
		["a.v:1: error: Unable to bind wire/reg/memory `q' in `a'", DESIGN, "this name is not declared in this module."],
		["a.v:1: error: Syntax in assignment statement l-value.", DESIGN, "check the line above for a missing semicolon or end."],
		["a.v:3: syntax error", "module a(input clk);\nalways @(posedge clk) begin\nwire t;\nend\nendmodule", "declare localparam, parameter, wire, reg and integer at module level, before the always block."],
	])("keeps the compile hint for %s", async (stderr, source, hint) => {
		expect(await compileText(stderr, source)).toContain(`Hint: ${hint}`);
	});

	it("keeps the simulation hints word for word", () => {
		const late = ["FAIL got 0 expected 1", "FAIL got 1 expected 2", "FAIL got 2 expected 3"];
		expect(simHints(late)).toEqual(["Hint: each result equals an earlier test's expected value, so the output is late by one or more clocks. Keep one registered stage: compute intermediate values with assign or in always @* using =, and assign only the output with <= in the clocked block."]);
		expect(simHints(["FAIL got x expected 1"])).toEqual(["Hint: x means a signal was read before it was assigned, has no driver, or has two drivers. Check reset and that every used signal is declared and driven once."]);
		expect(simHints(["FAIL got 7 expected 1", "FAIL got 7 expected 2", "FAIL got 7 expected 3"])).toEqual(["Hint: every result is 7. If that is a saturation limit, the comparison is probably unsigned or the limits are swapped; declare limits and compared values signed."]);
	});

	it("keeps the built-in hints when library hints are off, and library entries never replace them", async () => {
		writeEntry(entry("extra", { pattern: { text: "not a valid l-value" } }), dir);
		const off = await compileText("a.v:1: error: q is not a valid l-value in a.", DESIGN, { errorLibrary: makeLibraryContext({ hints: false, dir }) });
		const plain = await compileText("a.v:1: error: q is not a valid l-value in a.");
		expect(off).toBe(plain);
		expect(off).toContain("Hint: only a reg can be assigned");
		const on = await compileText("a.v:1: error: q is not a valid l-value in a.", DESIGN, { errorLibrary: makeLibraryContext({ hints: true, dir }) });
		expect(on).toBe(`${plain}\n${PROVENANCE}fix for extra`);
	});
});

describe("candidates", () => {
	const failure = (key = "compile a.v") => ({ check: "compile" as const, key, ok: false, lines: ["a.v:12: error: 'foo' is not declared in module 7."], tool: "icarus" });
	const pass = (key = "compile a.v") => ({ check: "compile" as const, key, ok: true, lines: [] });

	it("turns a failing message into a narrow pattern without file names, quoted names or numbers", () => {
		const pattern = patternFromLine("a.v:12: error: 'foo' is not declared in module 7. password=hunter2");
		const regex = new RegExp(pattern, "i");
		expect(regex.test("rtl/b.sv:99: error: 'bar_baz' is not declared in module 123. <redacted>")).toBe(true);
		expect(regex.test("a.v:12: warning: something else")).toBe(false);
		expect(pattern).not.toContain("hunter2");
	});

	it("proposes a candidate after a failed check is followed by a passing one", () => {
		const context = makeLibraryContext({ collect: true, dir, runId: "run-1" });
		observeCheck(context, failure());
		expect(loadEntries(dir)).toEqual([]);
		observeCheck(context, pass());
		const [created] = loadEntries(dir);
		expect(created).toMatchObject({ status: "candidate", check: "compile", tool: "icarus", source: { kind: "run", run: "run-1" } });
		expect(validateEntry(created)).toEqual([]);
		// A candidate is never shown as a hint.
		expect(libraryHints({ check: "compile", tool: "icarus", text: failure().lines }, makeLibraryContext({ hints: true, dir }))).toEqual([]);
	});

	it("does nothing when collection is off, and does not delete existing records", () => {
		writeEntry(entry("keep", { status: "candidate" }), dir);
		const context = makeLibraryContext({ hints: true, collect: false, dir, runId: "run-1" });
		observeCheck(context, failure());
		observeCheck(context, pass());
		expect(loadEntries(dir).map((item) => item.id)).toEqual(["keep"]);
	});

	it("ignores a pass of an unrelated check", () => {
		const context = makeLibraryContext({ collect: true, dir, runId: "run-1" });
		observeCheck(context, failure("compile a.v"));
		observeCheck(context, pass("compile b.v"));
		observeCheck(context, { ...pass("sim a.v"), check: "sim" });
		expect(loadEntries(dir)).toEqual([]);
	});

	it("confirms only on a fresh run: not the same run, not a failing rerun, not an unrelated pass", () => {
		const first = makeLibraryContext({ collect: true, dir, runId: "run-1" });
		observeCheck(first, failure());
		observeCheck(first, pass());
		const [candidate] = loadEntries(dir);
		const id = candidate!.id;

		// Same run again: still a candidate, and no duplicate.
		observeCheck(first, failure());
		observeCheck(first, pass());
		expect(loadEntries(dir)).toHaveLength(1);
		expect(getEntry(id, dir)!.status).toBe("candidate");
		expect(confirmEntry(id, "run-1", dir)).toBeUndefined();

		// Fresh run that fails and never passes, or passes something unrelated: unchanged.
		const second = makeLibraryContext({ collect: true, dir, runId: "run-2" });
		observeCheck(second, failure());
		observeCheck(second, pass("compile other.v"));
		expect(getEntry(id, dir)!.status).toBe("candidate");

		// Fresh run where the same check then passes: confirmed.
		observeCheck(second, pass());
		expect(getEntry(id, dir)).toMatchObject({ status: "confirmed", confirmedBy: "run-2" });
		expect(loadEntries(dir)).toHaveLength(1);
		// Now it is shown as a hint.
		expect(libraryHints({ check: "compile", tool: "icarus", text: failure().lines }, makeLibraryContext({ hints: true, dir }))).toHaveLength(1);
	});

	it("keeps rejected entries, never re-proposes them and never shows them", () => {
		const first = makeLibraryContext({ collect: true, dir, runId: "run-1" });
		observeCheck(first, failure());
		observeCheck(first, pass());
		const id = loadEntries(dir)[0]!.id;
		setStatus(id, "rejected", dir);
		const second = makeLibraryContext({ hints: true, collect: true, dir, runId: "run-2" });
		observeCheck(second, failure());
		observeCheck(second, pass());
		expect(loadEntries(dir)).toHaveLength(1);
		expect(getEntry(id, dir)!.status).toBe("rejected");
		expect(libraryHints({ check: "compile", tool: "icarus", text: failure().lines }, second)).toEqual([]);
	});

	it("stores a cloud-helper candidate only after approval, always as a candidate, scrubbed", () => {
		const draft = { ...entry("cloud-one"), status: undefined, date: undefined, source: { kind: "cloud" as const, ref: "cloud helper explanation" }, fix: "use token=abc123 to log in" } as never;
		expect(storeCloudCandidate(draft, { approved: false }, dir)).toMatchObject({ stored: false });
		expect(loadEntries(dir)).toEqual([]);
		expect(storeCloudCandidate(draft, { approved: true }, dir).stored).toBe(true);
		const stored = getEntry("cloud-one", dir)!;
		expect(stored.status).toBe("candidate");
		expect(stored.source.kind).toBe("cloud");
		expect(stored.fix).not.toContain("abc123");
	});
});

describe("check integration", () => {
	let calls: number;
	let outcomes: Partial<ExecResult>[];
	const exec = async (): Promise<ExecResult> => ({ code: 0, stdout: "", stderr: "", notFound: false, timedOut: false, ...outcomes[calls++] });
	beforeEach(() => { calls = 0; outcomes = []; });

	const ctx = (errorLibrary: ToolContext["errorLibrary"]): ToolContext => ({ workspace, commands: { compile: ["iverilog", "{files}"], simulate: ["vvp"] }, exec, errorLibrary });

	it("proposes a candidate from a failed compile followed by a passing one, with collection on and hints off", async () => {
		await writeFile(join(workspace, "a.v"), "module a; endmodule");
		outcomes = [{ code: 1, stderr: "a.v:1: error: 'zork' is not declared in a." }, { code: 0 }];
		const library = makeLibraryContext({ hints: false, collect: true, dir, runId: "s1" });
		const failed = await compile.run({ files: "a.v" }, ctx(library));
		expect(failed.ok).toBe(false);
		expect(failed.text).not.toContain("error library");
		const passed = await compile.run({ files: "a.v" }, ctx(library));
		expect(passed.ok).toBe(true);
		expect(loadEntries(dir)).toHaveLength(1);
		expect(loadEntries(dir)[0]).toMatchObject({ status: "candidate", tool: "icarus" });
	});

	it("collection off writes nothing while the checks keep running", async () => {
		await writeFile(join(workspace, "a.v"), "module a; endmodule");
		outcomes = [{ code: 1, stderr: "a.v:1: error: 'zork' is not declared in a." }, { code: 0 }];
		const library = makeLibraryContext({ hints: true, collect: false, dir, runId: "s1" });
		expect((await compile.run({ files: "a.v" }, ctx(library))).ok).toBe(false);
		expect((await compile.run({ files: "a.v" }, ctx(library))).ok).toBe(true);
		expect(await readdir(dir)).toEqual([]);
	});

	it("adds at most two library hints under a failing run_sim and none when off", async () => {
		await writeFile(join(workspace, "a.v"), "module a; endmodule");
		for (const id of ["h1", "h2", "h3"]) writeEntry(entry(id, { check: "sim", pattern: { text: "FAIL" }, tool: "any" }), dir);
		const run = async (hints: boolean) => {
			calls = 0;
			outcomes = [{ code: 0 }, { code: 1, stdout: "FAIL case 1" }];
			return (await runSim.run({ files: "a.v" }, ctx(makeLibraryContext({ hints, dir })))).text;
		};
		const on = await run(true);
		expect(on.split("\n").filter((line) => line.startsWith("Hint from the error library"))).toHaveLength(2);
		const off = await run(false);
		expect(off).not.toContain("error library");
		expect(on.startsWith(off)).toBe(true);
	});

	async function runWorkflow(library: ReturnType<typeof makeLibraryContext>, results: Partial<ExecResult>[]): Promise<string[]> {
		const agent: WorkflowStep = { id: "write", name: "Write", type: "agent", agent: "fpga", task: "t" };
		const check: WorkflowStep = { id: "check", name: "Check", type: "command", command: ["tool"], onFail: { goTo: "write", maxRounds: 2 } };
		const workflow: Workflow = { id: "w", name: "W", task: "", vars: {}, steps: [agent, check] };
		let index = 0;
		const run: WorkflowRun = createWorkflowRun("wf-1", workflow, "", {
			workspace, errorLibrary: library,
			exec: vi.fn(async () => ({ code: 0, stdout: "", stderr: "", notFound: false, timedOut: false, ...results[index++] })),
			runAgent: vi.fn(async () => ({ ok: true, text: "done" })),
		});
		await new Promise<void>((resolve) => {
			const stop = run.subscribe((event) => { if (event.type === "state" && event.state.status !== "running") { stop(); resolve(); } });
			run.start();
		});
		return run.events.flatMap((event) => event.type === "state" ? event.state.steps.map((step) => step.text ?? "") : []);
	}

	it("workflow command checks: a confirmed entry's hint appears under the failure", async () => {
		writeEntry(entry("wf", { check: "command", pattern: { text: "zork" } }), dir);
		const texts = await runWorkflow(makeLibraryContext({ hints: true, collect: true, dir, runId: "wf-1" }), [{ code: 1, stdout: "ERROR zork exploded" }, { code: 0, stdout: "PASS" }]);
		expect(texts.some((text) => text.includes(`${PROVENANCE}fix for wf`))).toBe(true);
		expect(loadEntries(dir).map((item) => item.id)).toEqual(["wf"]);
	});

	it("workflow command checks: hints off removes only the library hint; a failed then passing step proposes a candidate", async () => {
		writeEntry(entry("wf", { check: "command", pattern: { text: "zork" } }), dir);
		const off = await runWorkflow(makeLibraryContext({ hints: false, collect: true, dir, runId: "wf-1" }), [{ code: 1, stdout: "ERROR zork exploded" }, { code: 0, stdout: "PASS" }]);
		expect(off.some((text) => text.includes("error library"))).toBe(false);
		expect(off.some((text) => text.includes("ERROR zork exploded"))).toBe(true);
		const fresh = await mkdtemp(join(tmpdir(), "errlib-wf-"));
		try {
			await runWorkflow(makeLibraryContext({ hints: false, collect: true, dir: fresh, runId: "wf-2" }), [{ code: 1, stdout: "ERROR blorp 7 exploded" }, { code: 0, stdout: "PASS" }]);
			expect(loadEntries(fresh)).toHaveLength(1);
			expect(loadEntries(fresh)[0]).toMatchObject({ status: "candidate", check: "command" });
		} finally {
			await rm(fresh, { recursive: true, force: true });
		}
	});
});
