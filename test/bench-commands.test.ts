import { describe, expect, it } from "vitest";
import { answerProposal, parseCommand, parseProposalAnswer, pick } from "../src/bench/commands.ts";
import { parseBenchArgs } from "../src/bench.ts";
import { benchEnv } from "../src/pty.ts";

describe("slash commands", () => {
	it("treats plain text as a message and // as a literal slash", () => {
		expect(parseCommand("  add a counter ")).toEqual({ kind: "say", text: "add a counter" });
		expect(parseCommand("//new is a word")).toEqual({ kind: "say", text: "/new is a word" });
		expect(parseCommand("")).toEqual({ kind: "say", text: "" });
	});

	it("knows every command, ignoring case, with aliases", () => {
		for (const name of ["new", "plan", "act", "compact", "stop", "sessions", "exit", "help"]) {
			expect(parseCommand("/" + name.toUpperCase())).toEqual({ kind: name });
		}
		expect(parseCommand("/quit")).toEqual({ kind: "exit" });
		expect(parseCommand("/agent")).toEqual({ kind: "agent", choice: undefined });
		expect(parseCommand("/Server  Local Fast ")).toEqual({ kind: "server", choice: "Local Fast" });
		expect(parseCommand("/continue 2")).toEqual({ kind: "continue", choice: "2" });
	});

	it("explains an unknown command without failing", () => {
		const cmd = parseCommand("/frobnicate");
		expect(cmd.kind).toBe("error");
		expect(cmd.kind === "error" && cmd.text).toContain("/continue");
	});
});

describe("pick", () => {
	const options = ["general", "fpga", "gpu"];
	it("takes a number, a name in any case, or a unique prefix", () => {
		expect(pick("2", options, "agent")).toEqual({ ok: true, value: "fpga" });
		expect(pick("GPU", options, "agent")).toEqual({ ok: true, value: "gpu" });
		expect(pick("gen", options, "agent")).toEqual({ ok: true, value: "general" });
	});
	it("lists the valid choices on a wrong or ambiguous pick", () => {
		for (const bad of ["9", "0", "x", "g"]) {
			const result = pick(bad, options, "agent");
			expect(result.ok).toBe(false);
			expect(!result.ok && result.text).toContain("1 general, 2 fpga, 3 gpu");
		}
	});
});

describe("edit approval answers", () => {
	it("understands y, n and d in any case", () => {
		expect(["y", "YES", " n ", "No", "d", "Diff", "", "maybe"].map(parseProposalAnswer)).toEqual(["yes", "yes", "no", "no", "diff", "diff", "invalid", "invalid"]);
	});
	it("always resolves the waiting proposal, never an id from the typed text", () => {
		expect(answerProposal({ id: "p1" }, "y")).toEqual({ action: "resolve", proposalId: "p1", accept: true });
		expect(answerProposal({ id: "p2" }, "n")).toEqual({ action: "resolve", proposalId: "p2", accept: false });
		expect(answerProposal({ id: "p2" }, "yes p1")).toMatchObject({ action: "invalid" });
		expect(answerProposal({ id: "p1" }, "d")).toEqual({ action: "diff" });
	});
});

describe("launch", () => {
	it("parses options and rejects unknown ones", () => {
		expect(parseBenchArgs(["--folder", "C:/my project", "--agent", "fpga", "--no-ask"])).toMatchObject({ folder: "C:/my project", agent: "fpga", noAsk: true });
		expect(() => parseBenchArgs(["--bogus"])).toThrow(/Unknown option/);
		expect(() => parseBenchArgs(["--server"])).toThrow(/needs a value/);
	});
	it("gives the app terminal the app address and a per-terminal PATH shim, in the PATH key's own spelling", () => {
		const env = benchEnv({ Path: "C:\\Windows", HOME: "x" }, "C:\\my app\\bin", "http://127.0.0.1:5555");
		expect(env.AGENT_BENCH_URL).toBe("http://127.0.0.1:5555");
		expect(env.Path!.startsWith("C:\\my app\\bin")).toBe(true);
		expect(env.Path).toContain("C:\\Windows");
		expect(env.PATH).toBeUndefined();
		expect(env.AGENT_BENCH_NODE).toBe(process.execPath);
		expect(benchEnv({}, undefined, undefined)).toEqual({});
	});
});
