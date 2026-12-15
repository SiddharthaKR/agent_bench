import { describe, expect, it } from "vitest";
import type { SessionEvent } from "../src/shared/api.ts";
import { buildToolVerification, defaultRequiredChecks, turnVerdict } from "../src/fpga/evidence.ts";
import { buildWalkthrough } from "../src/walkthrough.ts";

const step = (id: string, tool: string, target: string, extra: { call?: string; result?: string; status?: "ok" | "error" } = {}): SessionEvent => ({
	type: "step", id, tool, target, status: extra.status ?? "ok", thinking: "", call: extra.call ?? "", result: extra.result ?? "ok",
});
/** An accepted edit: the step plus the proposal the session emits for it. */
const edit = (id: string, tool: string, file: string): SessionEvent[] => [
	step(id, tool, file),
	{ type: "proposal", id, path: file, isNew: false, diff: [{ kind: "add", text: "x", line: 1 }], state: "accepted" },
];
const vivado = (id: string, stage: string, extra: { result?: string; status?: "ok" | "error"; xdc?: string } = {}) => {
	const { xdc, ...rest } = extra;
	return step(id, "vivado_build", "", { call: `@tool vivado_build\nstage: ${stage}\n${xdc ? `xdc: ${xdc}\n` : ""}@end`, ...rest });
};
const walk = (events: SessionEvent[], extra: object = {}) => buildWalkthrough({ id: "w", events, modelCalls: 1, seconds: 1, ...extra })!;

describe("turnVerdict", () => {
	const summary = (checks: { tool: string; target?: string; passed: boolean; stale?: boolean }[], files = ["rtl/c.sv"]) =>
		buildToolVerification(true, checks.map((c) => ({ tool: c.tool, target: c.target ?? "", passed: c.passed, inputs: files, ...(c.stale ? { ranBeforeLastEdit: true } : {}) })), defaultRequiredChecks(files), { changedFiles: files });

	it("is not-applicable without edits or evidence, and not-run for edits with no checks", () => {
		expect(turnVerdict(undefined, { hasEdits: false }).state).toBe("not-applicable");
		expect(turnVerdict(undefined, { hasEdits: true }).state).toBe("not-run");
	});

	it("is passed only when every required kind passed", () => {
		const v = turnVerdict(summary([{ tool: "compile", passed: true }, { tool: "run_sim", passed: true }]), { hasEdits: true });
		expect(v).toMatchObject({ state: "passed", remaining: [] });
		expect(v.passed).toEqual(expect.arrayContaining(["compile", "simulation"]));
	});

	it("is incomplete when a required kind is missing", () => {
		const v = turnVerdict(summary([{ tool: "compile", passed: true }]), { hasEdits: true });
		expect(v.state).toBe("incomplete");
		expect(v.remaining).toEqual(["simulation"]);
		expect(v.passed).toContain("compile");
	});

	it("is failed when a fresh check failed, even if others passed", () => {
		expect(turnVerdict(summary([{ tool: "compile", passed: true }, { tool: "run_sim", passed: false }]), { hasEdits: true }).state).toBe("failed");
	});

	it("is stale when every check ran before the last edit", () => {
		expect(turnVerdict(summary([{ tool: "compile", passed: true, stale: true }, { tool: "run_sim", passed: true, stale: true }]), { hasEdits: true }).state).toBe("stale");
	});
});

describe("defaultRequiredChecks", () => {
	it("maps file types to required checks", () => {
		expect(defaultRequiredChecks(["rtl/a.sv"])).toEqual(["compile", "simulation"]);
		for (const f of ["a.v", "a.vh", "a.svh", "a.vhd", "a.vhdl"]) expect(defaultRequiredChecks([f])).toEqual(["compile", "simulation"]);
		expect(defaultRequiredChecks(["pins.xdc"])).toEqual(["implementation"]);
		expect(defaultRequiredChecks(["timing.sdc"])).toEqual(["implementation"]);
		expect([...defaultRequiredChecks(["rtl/a.sv", "pins.xdc"])].sort()).toEqual(["compile", "implementation", "simulation"]);
		expect(defaultRequiredChecks(["notes.txt"])).toEqual([]);
	});
});

describe("walkthrough verdict", () => {
	it("keeps the verdict and evidence unverified when there is no configured gate", () => {
		const wt = walk([...edit("e", "replace_lines", "src/a.ts"), step("c", "compile", "src/a.ts")]);
		expect(wt.evidence?.completion).toBe("unverified");
		expect(wt.verdict).toMatchObject({ state: "incomplete", remaining: [] });
	});

	it("RTL edit plus only a passing compile is incomplete, naming the missing simulation", () => {
		const wt = walk([...edit("e", "replace_lines", "rtl/c.sv"), step("c", "compile", "rtl/c.sv")]);
		expect(wt.verification).toBe("incomplete");
		expect(wt.verdict).toMatchObject({ state: "incomplete", remaining: ["simulation"] });
		expect(wt.verdict!.passed).toContain("compile");
		expect(wt.evidence?.completion).toBe("unverified");
	});

	it("RTL edit with compile and simulation is passed with nothing remaining", () => {
		const wt = walk([...edit("e", "replace_lines", "rtl/c.sv"), step("c", "compile", "rtl/c.sv"), step("s", "run_sim", "rtl/c.sv tb/tb.sv")]);
		expect(wt.verification).toBe("passed");
		expect(wt.verdict).toMatchObject({ state: "passed", remaining: [] });
	});

	it("a failing check is failed", () => {
		const wt = walk([...edit("e", "replace_lines", "rtl/c.sv"), step("c", "compile", "rtl/c.sv", { status: "error", result: "c.sv:1: error: bad" })]);
		expect(wt.verification).toBe("failed");
		expect(wt.verdict?.state).toBe("failed");
	});

	it("an edit after a passing check is stale and names the edited file", () => {
		const wt = walk([...edit("e1", "write_file", "rtl/c.sv"), step("c", "compile", "rtl/c.sv"), step("s", "run_sim", "tb/tb.sv"), ...edit("e2", "replace_lines", "rtl/d.sv")]);
		expect(wt.verification).toBe("stale");
		expect(wt.verdict).toMatchObject({ state: "stale", staleAfter: "rtl/d.sv" });
	});

	it("keeps a non-source page not-applicable", () => {
		const wt = walk(edit("e", "write_file", "index.html"));
		expect(wt.verification).toBe("not-applicable");
		expect(wt.verdict?.state ?? "not-applicable").toBe("not-applicable");
	});
});

describe("vivado_build as a check", () => {
	it("XDC-only edit: not-run without a check, passed after an impl build", () => {
		expect(walk(edit("e", "replace_lines", "pins.xdc")).verification).toBe("not-run");
		const wt = walk([...edit("e", "replace_lines", "pins.xdc"), vivado("b", "impl", { xdc: "pins.xdc" })]);
		expect(wt.verification).toBe("passed");
		expect(wt.verdict).toMatchObject({ state: "passed", remaining: [] });
		expect(wt.checks).toEqual([expect.objectContaining({ tool: "vivado_build", passed: true })]);
	});

	it("XDC-only edit followed only by vivado_report stays not-run, even if the host lists it as a check tool", () => {
		const events = [...edit("e", "replace_lines", "pins.xdc"), step("r", "vivado_report", "", { call: "@tool vivado_report\nreport: timing\n@end", result: "WNS 1.2" })];
		expect(walk(events).verification).toBe("not-run");
		const wt = walk(events, { checkTools: new Set(["vivado_report"]) });
		expect(wt.verification).toBe("not-run");
		expect(wt.checks).toEqual([]);
	});

	it("an XDC edit needs the build to name an xdc file before an impl build counts", () => {
		const without = walk([...edit("e", "replace_lines", "pins.xdc"), vivado("b", "impl")]);
		expect(without.verification).not.toBe("passed");
		expect(without.verdict?.remaining).toEqual(["implementation"]);
		expect(walk([...edit("e", "replace_lines", "pins.xdc"), vivado("b", "impl", { xdc: "pins.xdc" })]).verification).toBe("passed");
	});

	it("an RTL-only edit still counts an impl build without an xdc argument as implementation", () => {
		const wt = walk([...edit("e", "replace_lines", "rtl/c.sv"), vivado("b", "impl")], { requiredChecks: ["implementation"] });
		expect(wt.verification).toBe("passed");
		expect(wt.verdict?.passed).toContain("implementation");
	});

	it("a synth build alone does not satisfy an XDC edit", () => {
		const wt = walk([...edit("e", "replace_lines", "pins.xdc"), vivado("b", "synth")]);
		expect(wt.verification).not.toBe("passed");
		expect(wt.verdict?.remaining).toEqual(["implementation"]);
	});

	it("a failed vivado_build is a failed check", () => {
		const wt = walk([...edit("e", "replace_lines", "pins.xdc"), vivado("b", "impl", { xdc: "pins.xdc", status: "error", result: "ERROR: [Place 30-99] unroutable" })]);
		expect(wt.verification).toBe("failed");
		expect(wt.checks[0]).toMatchObject({ tool: "vivado_build", passed: false });
	});

	it("classifies the build kind from the stage", () => {
		const kinds = (stage: string) => walk([...edit("e", "replace_lines", "pins.xdc"), vivado("b", stage, { xdc: "pins.xdc" })]).evidence!.checks.map((c) => c.kind);
		expect(kinds("synth")).toEqual(["synthesis"]);
		expect(kinds("impl")).toEqual(["implementation"]);
		expect(kinds("bitstream")).toEqual(expect.arrayContaining(["implementation"]));
	});

	it("a successful bitstream build satisfies implementation and timing", () => {
		const wt = walk([...edit("e", "replace_lines", "pins.xdc"), vivado("b", "bitstream", { xdc: "pins.xdc", result: "Bitstream written: out/top.bit\nWNS 0.4 ns" })], { requiredChecks: ["implementation", "timing"] });
		expect(wt.verification).toBe("passed");
		expect(wt.verdict?.passed).toEqual(expect.arrayContaining(["implementation", "timing"]));
	});

	it("takes the stage from the result text when the call does not show it", () => {
		const wt = walk([...edit("e", "replace_lines", "pins.xdc"), step("b", "vivado_build", "", { call: "@tool vivado_build\nxdc: pins.xdc\n@end", result: "Implementation complete. WNS 0.8 ns" })]);
		expect(wt.verification).toBe("passed");
	});

	it("RTL edit then compile, simulation and a synth build passes the default RTL gate", () => {
		const wt = walk([...edit("e", "replace_lines", "rtl/c.sv"), step("c", "compile", "rtl/c.sv"), step("s", "run_sim", "rtl/c.sv tb/tb.sv"), vivado("b", "synth")]);
		expect(wt.verification).toBe("passed");
	});
});

describe("R9 input coverage", () => {
	const sim = (id: string, files: string) => step(id, "run_sim", files, { call: `@tool run_sim\nfiles: ${files}\n@end`, result: "Simulation passed: 1 pass lines, 0 failures." });

	it("does not verify an edit with another design's simulation", () => {
		const result = walk([...edit("e", "write_file", "dut.sv"), sim("s", "other.sv tb_other.sv")]);
		expect(result.verdict?.state).not.toBe("passed");
		expect(result.verdict?.remaining).toContain("simulation");
	});

	it("does not verify an edited XDC with a build that used a different XDC", () => {
		const result = walk([...edit("e", "write_file", "a.xdc"), vivado("v", "impl", { xdc: "b.xdc", result: "Implementation complete. WNS 0.8 ns WHS 0.1 ns" })]);
		expect(result.verdict?.state).not.toBe("passed");
	});

	it("still passes when the simulation includes the edited RTL", () => {
		const result = walk([...edit("e", "write_file", "dut.sv"), step("c", "compile", "dut.sv"), sim("s", "dut.sv tb_dut.sv")]);
		expect(result.verdict).toMatchObject({ state: "passed", remaining: [] });
	});

	it("still passes when the implementation build uses the edited XDC", () => {
		const result = walk([...edit("e", "write_file", "a.xdc"), vivado("v", "impl", { xdc: "a.xdc", result: "Implementation complete. WNS 0.8 ns WHS 0.1 ns" })]);
		expect(result.verdict).toMatchObject({ state: "passed", remaining: [] });
	});

	it("two edited modules with only one simulated is not passed", () => {
		const result = walk([...edit("e1", "write_file", "rtl/a.sv"), ...edit("e2", "write_file", "rtl/b.sv"), step("c", "compile", "rtl/a.sv rtl/b.sv"), sim("s", "rtl/a.sv tb/tb_a.sv")]);
		expect(result.verdict?.state).not.toBe("passed");
		expect(result.verdict?.remaining).toContain("simulation");
	});

	it("same basename in two folders: simulating the other folder's file is not passed", () => {
		const result = walk([...edit("e", "write_file", "rtl/a/dut.sv"), step("c", "compile", "rtl/a/dut.sv"), sim("s", "rtl/b/dut.sv tb/tb.sv")]);
		expect(result.verdict?.state).not.toBe("passed");
		expect(result.verdict?.remaining).toContain("simulation");
	});

	it("a rerun covering both edited modules is passed", () => {
		const result = walk([
			...edit("e1", "write_file", "rtl/a.sv"), ...edit("e2", "write_file", "rtl/b.sv"),
			step("c", "compile", "rtl/a.sv rtl/b.sv"), sim("s1", "rtl/a.sv tb/tb_a.sv"), sim("s2", "rtl/a.sv rtl/b.sv tb/tb_ab.sv")
		]);
		expect(result.verdict).toMatchObject({ state: "passed", remaining: [] });
	});
});

describe("R9.4a a bench changed by tb_checks or tb_skeleton", () => {
	const sim = (id: string, files: string, result = "Simulation passed: 1 pass lines, 0 failures.") => step(id, "run_sim", files, { call: `@tool run_sim\nfiles: ${files}\n@end`, result });
	const compile = (id: string, files: string) => step(id, "compile", files, { call: `@tool compile\nfiles: ${files}\n@end` });
	/** DUT edited, then compiled and simulated together with the bench: the passing baseline. */
	const baseline = () => [...edit("e", "write_file", "dut.sv"), compile("c", "dut.sv tb.sv"), sim("s", "dut.sv tb.sv")];
	/** A successful bench write by a bench-authoring tool, shaped like the session's accepted proposal. */
	const benchEdit = (id: string, tool: "tb_checks" | "tb_skeleton", file = "tb.sv") => edit(id, tool, file);
	const mentions = (v: unknown, file: string) => JSON.stringify(v).includes(file);

	it("sanity: the baseline passes before the bench changes", () => {
		expect(walk(baseline()).verdict).toMatchObject({ state: "passed", remaining: [] });
	});

	it.each(["tb_checks", "tb_skeleton"] as const)("1. a successful %s write makes the prior simulation stale and shows the bench", (tool) => {
		const wt = walk([...baseline(), ...benchEdit("t", tool)]);
		expect(wt.verdict?.state).not.toBe("passed");
		expect(wt.verification).not.toBe("passed");
		expect(["stale", "incomplete"]).toContain(wt.verdict?.state);
		expect(mentions(wt.verdict, "tb.sv")).toBe(true);
		expect(wt.evidence?.completion).not.toBe("verified");
	});

	it("2a. a rejected bench edit keeps the last valid result", () => {
		const rejected: SessionEvent[] = [
			step("t", "tb_checks", "tb.sv", { status: "error", result: "The user rejected this change." }),
			{ type: "proposal", id: "t", path: "tb.sv", isNew: false, diff: [{ kind: "add", text: "x", line: 1 }], state: "rejected" },
		];
		expect(walk([...baseline(), ...rejected]).verdict).toMatchObject({ state: "passed", remaining: [] });
	});

	it("2b. a failed bench tool that wrote nothing keeps the last valid result", () => {
		const failed = step("t", "tb_checks", "tb.sv", { status: "error", result: "tb.sv has no CHECKS BEGIN and CHECKS END lines." });
		expect(walk([...baseline(), failed]).verdict).toMatchObject({ state: "passed", remaining: [] });
	});

	it("2c. a read-only report keeps the last valid result", () => {
		const read = step("r", "read_file", "tb.sv");
		expect(walk([...baseline(), read]).verdict).toMatchObject({ state: "passed", remaining: [] });
	});

	it("3. simulating a different bench leaves the changed bench uncovered", () => {
		const wt = walk([...baseline(), ...benchEdit("t", "tb_checks"), compile("c2", "dut.sv tb_other.sv"), sim("s2", "dut.sv tb_other.sv")]);
		expect(wt.verdict?.state).not.toBe("passed");
		expect(wt.verdict?.remaining).toContain("simulation");
		expect(wt.verdict?.uncovered?.some((u) => u.files.includes("tb.sv"))).toBe(true);
	});

	it("4. a fresh rerun of the changed bench and the DUT can pass", () => {
		const wt = walk([...baseline(), ...benchEdit("t", "tb_checks"), compile("c2", "dut.sv tb.sv"), sim("s2", "dut.sv tb.sv")]);
		expect(wt.verdict).toMatchObject({ state: "passed", remaining: [] });
	});

	it("a partial write followed by an error still invalidates the file actually changed", () => {
		// The write landed (accepted proposal) but the tool then reported an error.
		const partial: SessionEvent[] = [
			step("t", "tb_checks", "tb.sv", { status: "error", result: "wrote 3 lines then failed: disk error" }),
			{ type: "proposal", id: "t", path: "tb.sv", isNew: false, diff: [{ kind: "add", text: "x", line: 1 }], state: "accepted" },
		];
		const wt = walk([...baseline(), ...partial]);
		expect(wt.verdict?.state).not.toBe("passed");
		expect(mentions(wt.verdict, "tb.sv")).toBe(true);
	});
});

describe("REL1.2 never Verified", () => {
	const sim = (id: string, files: string) => step(id, "run_sim", files, { call: `@tool run_sim\nfiles: ${files}\n@end`, result: "Simulation passed: 1 pass lines, 0 failures." });
	it("wrong inputs never produce Verified", () => {
		const wt = walk([...edit("e", "write_file", "dut.sv"), step("c", "compile", "other.sv", { call: "@tool compile\nfiles: other.sv\n@end" }), sim("s", "other.sv tb_other.sv")]);
		expect(wt.evidence?.completion).not.toBe("verified");
		expect(wt.verdict?.state).not.toBe("passed");
	});
	it("a changed bench never produces Verified", () => {
		const wt = walk([
			...edit("e", "write_file", "dut.sv"), step("c", "compile", "dut.sv tb.sv", { call: "@tool compile\nfiles: dut.sv tb.sv\n@end" }), sim("s", "dut.sv tb.sv"),
			...edit("t", "tb_checks", "tb.sv"),
		]);
		expect(wt.evidence?.completion).not.toBe("verified");
		expect(wt.verification).not.toBe("passed");
	});
});
