import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { guardCheck, guardRepair, interfaceProblems, loadBest, restoreOwned, saveBest } from "../src/factory/best.ts";
import { candidateRevision, missingFactoryChecks } from "../src/factory/supervisor.ts";
import { createWorkflowRun, type WorkflowDeps } from "../src/workflow.ts";
import type { Workflow, WorkflowStep } from "../src/shared/api.ts";
import type { FactoryRunState } from "../src/shared/factory.ts";

const good = "module top(input clk, input rst_n, output [3:0] led);\n  reg [3:0] c;\n  always @(posedge clk) c <= c + 1;\n  assign led = c;\nendmodule\n";
const damaged = "module top(input rst_n, output [3:0] led);\n  assign led = 4'd0;\nendmodule\n";
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

let workspace: string;
let store: string;
beforeEach(async () => {
	workspace = await mkdtemp(join(tmpdir(), "factory-best-ws-"));
	store = await mkdtemp(join(tmpdir(), "factory-best-store-"));
	await mkdir(join(workspace, "rtl"));
	await writeFile(join(workspace, "rtl", "top.v"), good);
	await writeFile(join(workspace, "notes.txt"), "user notes\n");
});
afterEach(async () => {
	await rm(workspace, { recursive: true, force: true });
	await rm(store, { recursive: true, force: true });
});

const revisionOf = () => candidateRevision(workspace);

it("rejects a wrapper rewrite that removes the clock port and keeps the best revision", async () => {
	await saveBest(store, workspace, ["rtl/top.v"], await revisionOf(), ["sim"]);
	await writeFile(join(workspace, "rtl", "top.v"), damaged);
	const verdict = await guardRepair(store, workspace, ["rtl/top.v"]);
	expect(verdict.ok).toBe(false);
	if (verdict.ok) return;
	expect(verdict.problems.join(" ")).toMatch(/clk/);
	expect(await readFile(join(workspace, "rtl", "top.v"), "utf8")).toBe(good);
	expect(sha(good)).toBe((await loadBest(store))!.files["rtl/top.v"]);
});

it("accepts a repair that keeps every declared port, direction, width and parameter", async () => {
	await saveBest(store, workspace, ["rtl/top.v"], await revisionOf(), ["sim"]);
	await writeFile(join(workspace, "rtl", "top.v"), good.replace("c + 1", "c + 4'd2"));
	expect((await guardRepair(store, workspace, ["rtl/top.v"])).ok).toBe(true);
	expect(await readFile(join(workspace, "rtl", "top.v"), "utf8")).toContain("4'd2");
});

it("compares directions, widths, parameters and non-ANSI headers lexically", () => {
	const base = "module m #(parameter W = 4, parameter D = 2) (input clk, input [W-1:0] a, output reg [7:0] y);\nendmodule";
	expect(interfaceProblems([base], [base])).toEqual([]);
	// A symbolic width is not compared lexically; a literal width change is.
	expect(interfaceProblems([base], [base.replace("input [W-1:0] a", "input [3:0] a")])).toEqual([]);
	expect(interfaceProblems([base], [base.replace("output reg [7:0] y", "output reg [3:0] y")]).join()).toMatch(/\by\b.*width/);
	expect(interfaceProblems([base], [base.replace("output reg [7:0] y", "input [7:0] y")]).join()).toMatch(/\by\b.*direction/);
	expect(interfaceProblems([base], [base.replace(", parameter D = 2", "")]).join()).toMatch(/parameter D/);
	expect(interfaceProblems([base], [base.replace(", input [W-1:0] a", "")]).join()).toMatch(/port a removed/);
	expect(interfaceProblems([base], ["// gone\nmodule other(input clk); endmodule"]).join()).toMatch(/module m removed/);
	// Adding a port is not damage; integration checks catch a real mismatch.
	expect(interfaceProblems([base], [base.replace("input clk", "input clk, input extra")])).toEqual([]);
	const old = "module n(a, y);\n  input [3:0] a;\n  output y;\nendmodule";
	expect(interfaceProblems([old], [old])).toEqual([]);
	expect(interfaceProblems([old], [old.replace("[3:0] ", "")]).join()).toMatch(/\ba\b.*width/);
	// Text inside comments and strings is not an interface.
	expect(interfaceProblems([base], [base + "\n// module m(input z);\n"])).toEqual([]);
});

it("keeps the previous complete checkpoint when a save is interrupted, and restores it after a restart", async () => {
	const first = await revisionOf();
	await saveBest(store, workspace, ["rtl/top.v"], first, ["sim"]);
	await writeFile(join(workspace, "rtl", "top.v"), damaged);
	await mkdir(join(workspace, "rtl", "dir.v"));
	// Reading a directory as a file fails after the first blob was written: the save is cut off midway.
	await expect(saveBest(store, workspace, ["rtl/top.v", "rtl/dir.v"], await revisionOf(), ["sim", "board"])).rejects.toThrow();
	// A "restart" is a fresh load from disk only.
	const best = await loadBest(store);
	expect(best?.revision).toBe(first);
	expect(best?.passed).toEqual(["sim"]);
	await rm(join(workspace, "rtl", "dir.v"), { recursive: true });
	expect(await restoreOwned(store, workspace, best!, ["rtl/top.v"])).toEqual(["rtl/top.v"]);
	expect(await readFile(join(workspace, "rtl", "top.v"), "utf8")).toBe(good);
	expect(await revisionOf()).toBe(first);
});

it("ignores a torn manifest and never restores a blob whose hash differs", async () => {
	await saveBest(store, workspace, ["rtl/top.v"], await revisionOf(), ["sim"]);
	await writeFile(join(store, "best.json.tmp"), "{\"revision\": \"torn");
	expect((await loadBest(store))?.passed).toEqual(["sim"]);
	const best = (await loadBest(store))!;
	await writeFile(join(store, "blobs", best.files["rtl/top.v"]!), "corrupt");
	await expect(restoreOwned(store, workspace, best, ["rtl/top.v"])).rejects.toThrow(/hash/);
});

it("restores additions and deletions of owned files and leaves unrelated user edits alone", async () => {
	await writeFile(join(workspace, "rtl", "helper.v"), "module helper(input a); endmodule\n");
	await saveBest(store, workspace, ["rtl/top.v", "rtl/helper.v", "rtl/new.v"], await revisionOf(), ["sim"]);
	await rm(join(workspace, "rtl", "helper.v"));
	await writeFile(join(workspace, "rtl", "new.v"), "module new(input a); endmodule\n");
	await writeFile(join(workspace, "rtl", "top.v"), damaged);
	await writeFile(join(workspace, "notes.txt"), "user edited while the worker ran\n");
	await writeFile(join(workspace, "user.v"), "// brand new user file\n");
	const best = (await loadBest(store))!;
	await restoreOwned(store, workspace, best, ["rtl/top.v", "rtl/helper.v", "rtl/new.v"]);
	expect(await readFile(join(workspace, "rtl", "helper.v"), "utf8")).toContain("helper");
	expect(readFileSync(join(workspace, "rtl", "top.v"), "utf8")).toBe(good);
	await expect(readFile(join(workspace, "rtl", "new.v"))).rejects.toThrow();
	expect(await readFile(join(workspace, "notes.txt"), "utf8")).toBe("user edited while the worker ran\n");
	expect(await readFile(join(workspace, "user.v"), "utf8")).toContain("brand new");
});

it("rolls back only the damaged owner when two owners have disjoint files", async () => {
	await writeFile(join(workspace, "rtl", "core.v"), "module core(input clk, output q); assign q = clk; endmodule\n");
	const both = ["rtl/top.v", "rtl/core.v"];
	await saveBest(store, workspace, both, await revisionOf(), ["sim"]);
	// The core owner makes a legitimate change; the wrapper owner damages its own file.
	const improved = "module core(input clk, output q); assign q = ~clk; endmodule\n";
	await writeFile(join(workspace, "rtl", "core.v"), improved);
	await writeFile(join(workspace, "rtl", "top.v"), damaged);
	const verdict = await guardRepair(store, workspace, ["rtl/top.v"]);
	expect(verdict.ok).toBe(false);
	expect(await readFile(join(workspace, "rtl", "top.v"), "utf8")).toBe(good);
	expect(await readFile(join(workspace, "rtl", "core.v"), "utf8")).toBe(improved);
});

it("rolls back after a lost passing check but not after a new pass or an unrelated failure", async () => {
	const best = await revisionOf();
	await saveBest(store, workspace, ["rtl/top.v"], best, ["sim"]);
	await writeFile(join(workspace, "rtl", "top.v"), good.replace("c + 1", "c + 2"));
	const next = await revisionOf();
	// A different check failing on a new revision loses nothing the best revision passed.
	expect((await guardCheck(store, workspace, ["rtl/top.v"], { stepId: "board", passed: false, revision: next, passedHere: [] })).rolledBack).toBe(false);
	expect(await readFile(join(workspace, "rtl", "top.v"), "utf8")).toContain("c + 2");
	// sim passed on the best revision and now fails: restore.
	const lost = await guardCheck(store, workspace, ["rtl/top.v"], { stepId: "sim", passed: false, revision: next, passedHere: [] });
	expect(lost.rolledBack).toBe(true);
	expect(await readFile(join(workspace, "rtl", "top.v"), "utf8")).toBe(good);
	expect(await revisionOf()).toBe(best);
});

it("replaces the best revision only with one that passes at least as many checks", async () => {
	const first = await revisionOf();
	await saveBest(store, workspace, ["rtl/top.v"], first, ["sim", "lint"]);
	await writeFile(join(workspace, "rtl", "top.v"), good.replace("c + 1", "c + 2"));
	const next = await revisionOf();
	await guardCheck(store, workspace, ["rtl/top.v"], { stepId: "sim", passed: true, revision: next, passedHere: ["sim"] });
	expect((await loadBest(store))!.revision).toBe(first);
	await guardCheck(store, workspace, ["rtl/top.v"], { stepId: "lint", passed: true, revision: next, passedHere: ["sim", "lint"] });
	const promoted = (await loadBest(store))!;
	expect(promoted.revision).toBe(next);
	expect(promoted.passed).toEqual(["sim", "lint"]);
});

it("does not let a pass on an older revision certify a new one", () => {
	const factory = {
		revision: "c".repeat(64), requiredChecks: ["sim"],
		checks: [{ stepId: "sim", round: 1, command: "sim", revision: "a".repeat(64), passed: true, finishedAt: "" }],
	} as unknown as FactoryRunState;
	expect(missingFactoryChecks(factory, 1)).toEqual(["sim"]);
	factory.revision = "a".repeat(64);
	expect(missingFactoryChecks(factory, 1)).toEqual([]);
});

// Workflow level: the same guard through the shared runner.
const goal = { requirements: [{ id: "led", text: "LED follows the counter", checks: ["sim"] }] };
const port = { name: "top", kind: "hdl_source" as const, path: "rtl/top.v" };
function build(steps: WorkflowStep[], runAgent: WorkflowDeps["runAgent"]) {
	const workflow: Workflow = { id: "factory", name: "Factory", task: "test", vars: {}, factory: { version: 1, mode: "yolo", goal: "goal.json" }, steps };
	const exec: WorkflowDeps["exec"] = async () => {
		const text = readFileSync(join(workspace, "rtl", "top.v"), "utf8");
		return { code: /assign led/.test(text) ? 0 : 1, stdout: "sim", stderr: "", timedOut: false, notFound: false };
	};
	return createWorkflowRun("test", workflow, "test", { workspace, factoryCandidate: true, factoryCheckpointDir: store, workerOutputs: step => (step.outputs ?? []).flatMap(p => p.path ? [p.path] : []), knownServers: ["primary"], defaultServer: "primary", serverEndpoints: { primary: "one" }, runAgent, exec });
}
async function finish(run: ReturnType<typeof build>) {
	run.start();
	await vi.waitFor(() => expect(["done", "failed"]).toContain(run.state.status), { timeout: 5000 });
	return run.state;
}

it("a wrapper rewrite that removes the clock cannot replace the passing LED assignment", async () => {
	await writeFile(join(workspace, "goal.json"), JSON.stringify(goal));
	await writeFile(join(workspace, "project.json"), JSON.stringify({}));
	await rm(join(workspace, "rtl", "top.v"));
	const led: WorkflowStep = { id: "led", type: "agent", name: "LED", agent: "fpga", task: "assign led", outputs: [port] };
	const wrap: WorkflowStep = { id: "wrap", type: "agent", name: "Wrapper", agent: "fpga", task: "rewrite wrapper", outputs: [port] };
	const sim: WorkflowStep = { id: "sim", type: "command", name: "Simulate", command: ["sim"] };
	const state = await finish(build([led, sim, wrap], async step => {
		await mkdir(join(workspace, "rtl"), { recursive: true });
		await writeFile(join(workspace, "rtl", "top.v"), step.id === "led" ? good : damaged);
		return { ok: true, text: "written" };
	}));
	expect(state.status).toBe("failed");
	expect(await readFile(join(workspace, "rtl", "top.v"), "utf8")).toBe(good);
	expect(state.log.join("\n")).toMatch(/clk/);
	const rejected = state.factory?.rejectedRevisions ?? [];
	expect(rejected).toHaveLength(1);
	expect(rejected[0]!.revision).not.toBe(state.factory?.revision);
	expect(state.factory?.revision).toBe(await revisionOf());
	expect(state.factory?.checks.some(check => check.revision === rejected[0]!.revision)).toBe(false);
	expect(state.factory?.promotedWorkspace).toBeUndefined();
	expect((await loadBest(store))?.passed).toEqual(["sim"]);
});

const wrapper = [
	"module top (input clk_p, input clk_n, input btn, output [3:0] led);",
	"  wire clk;",
	"  IBUFDS #(.DIFF_TERM(\"FALSE\")) clock_input (.I(clk_p), .IB(clk_n), .O(clk));",
	"  BUFG gbuf (.I(clk), .O());",
	"  press_counter #(.STABLE_CYCLES(8)) core (.clk(clk), .rst(1'b0), .pressed(btn), .count(led));",
	"  // IBUFDS in a comment is not an instance",
	"endmodule",
	"",
].join("\n");

it("rejects a repair that removes a primitive or module instance the best revision had, whatever its name", () => {
	expect(interfaceProblems([wrapper], [wrapper])).toEqual([]);
	const replaced = wrapper.replace(/ {2}IBUFDS .*\n/, "  assign clk = clk_p;\n");
	expect(interfaceProblems([wrapper], [replaced]).join()).toMatch(/module top: instance of IBUFDS removed/);
	const dropped = wrapper.replace(/ {2}press_counter .*\n/, "  assign led = 4'd0;\n");
	expect(interfaceProblems([wrapper], [dropped]).join()).toMatch(/instance of press_counter removed/);
	// Renaming the instance, changing parameters or adding another instance is fine.
	expect(interfaceProblems([wrapper], [wrapper.replace("clock_input", "ibuf0").replace('"FALSE"', '"TRUE"')])).toEqual([]);
	expect(interfaceProblems([wrapper], [wrapper.replace("endmodule", "  BUFG extra (.I(clk), .O());\nendmodule")])).toEqual([]);
	// Keywords, control flow and function calls are not instances.
	const logic = "module m(input clk, output reg q);\n  always @(posedge clk or negedge clk) if (clk) q <= f(q); else q <= 0;\n  assign #1 z = 1;\nendmodule";
	expect(interfaceProblems([logic], [logic.replace("f(q)", "1")])).toEqual([]);
});

it("restores the wrapper when a worker swaps the clock buffer for an assign", async () => {
	await writeFile(join(workspace, "rtl", "top.v"), wrapper);
	await saveBest(store, workspace, ["rtl/top.v"], await revisionOf(), ["sim"]);
	await writeFile(join(workspace, "rtl", "top.v"), wrapper.replace(/ {2}IBUFDS .*\n/, "  assign clk = clk_p;\n"));
	const verdict = await guardRepair(store, workspace, ["rtl/top.v"]);
	expect(verdict.ok).toBe(false);
	expect(await readFile(join(workspace, "rtl", "top.v"), "utf8")).toBe(wrapper);
});
