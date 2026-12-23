import { spawnSync } from "node:child_process";
import { outsideRuns } from "./fixture-copy.ts";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { guardRepair, interfaceProblems, loadBest, saveBaseline, saveBest } from "../src/factory/best.ts";
import { structureProblems } from "../src/factory/structure.ts";
import { candidateRevision } from "../src/factory/supervisor.ts";
import type { Workflow, WorkflowStep } from "../src/shared/api.ts";
import { compileAfterEdit } from "../src/tools/edit_compile.ts";
import { realExec } from "../src/tools/index.ts";
import { createWorkflowRun, type WorkflowDeps } from "../src/workflow.ts";

const repo = path.resolve(import.meta.dirname, "..");
const ICARUS = [path.join("C:", "iverilog", "bin", "iverilog.exe"), "iverilog"].find(c => (path.isAbsolute(c) ? existsSync(c) : spawnSync(c, ["-V"]).status === 0));
const real = ICARUS ? it : it.skip;

let root: string;
let store: string;
beforeEach(async () => {
	root = await mkdtemp(path.join(tmpdir(), "structure-"));
	store = await mkdtemp(path.join(tmpdir(), "structure-store-"));
});
afterEach(async () => {
	await rm(root, { recursive: true, force: true });
	await rm(store, { recursive: true, force: true });
});

async function copyFixture(name: string): Promise<string> {
	const target = path.join(root, name);
	await cp(path.join(repo, "examples", "factory", name), target, { recursive: true, filter: outsideRuns(path.join(repo, "examples", "factory", name)) });
	return target;
}
const read = (workspace: string, rel: string) => readFile(path.join(workspace, rel), "utf8");
const write = (workspace: string, rel: string, text: string) => writeFile(path.join(workspace, rel), text);

/** The public board simulation: the check the workflow runs before implementation. Exit status only. */
function boardSimulation(workspace: string, files: string[], top: string, tb: string) {
	return spawnSync(ICARUS!, ["-g2012", "-s", top, "-o", path.join(root, `${top}.vvp`), ...files, tb], { cwd: workspace, encoding: "utf8" }).status;
}

const KCU = { core: "rtl/press_counter.sv", top: "board/top.sv" };
async function kcu() {
	const workspace = await copyFixture("kcu116-press-counter-dev");
	const owned = [KCU.core, KCU.top];
	await saveBest(store, workspace, owned, await candidateRevision(workspace), ["core_simulation"]);
	return { workspace, owned, top: await read(workspace, KCU.top) };
}
const verdictText = async (workspace: string, owned: string[]) => {
	const verdict = await guardRepair(store, workspace, owned);
	return verdict.ok ? "ok" : verdict.problems.join("\n");
};

describe("R4 protected board structure (KCU116 development copy)", () => {
	real("accepts an LED-only edit, and the public board simulation passes on it", async () => {
		const { workspace, owned, top } = await kcu();
		await write(workspace, KCU.top, top.replace("assign led = 4'd0;", "assign led = press_count;"));
		expect(await verdictText(workspace, owned)).toBe("ok");
		expect(boardSimulation(workspace, [KCU.core, KCU.top], "board_tb", "checks/board_tb.sv")).toBe(0);
	});

	real("rejects a clock bypass that the public board simulation cannot see, and restores the wrapper", async () => {
		const { workspace, owned, top } = await kcu();
		const bypass = top.replace("assign led = 4'd0;", "assign led = press_count;").replace(/ {4}IBUFDS .*\n/, "    assign clk = clk_p;\n");
		expect(bypass).toContain("assign clk = clk_p;");
		await write(workspace, KCU.top, bypass);
		// The public IBUFDS model is a wire, so the simulation passes on the damaged wrapper.
		expect(boardSimulation(workspace, [KCU.core, KCU.top], "board_tb", "checks/board_tb.sv")).toBe(0);
		const text = await verdictText(workspace, owned);
		expect(text).toMatch(/instance of IBUFDS removed/);
		expect(text).toMatch(/press_counter\.clk no longer has the same source: was .*IBUFDS output.*; now clk_p/);
		expect(await read(workspace, KCU.top)).toBe(top);
	});

	real("rejects a buffer left in place with its output disconnected", async () => {
		const { workspace, owned, top } = await kcu();
		await write(workspace, KCU.top, top.replace(/ {4}IBUFDS .*\n/, "    IBUFDS clock_input (.I(clk_p), .IB(clk_n), .O());\n    assign clk = clk_p;\n"));
		expect(boardSimulation(workspace, [KCU.core, KCU.top], "board_tb", "checks/board_tb.sv")).toBe(0);
		const text = await verdictText(workspace, owned);
		expect(text).toMatch(/IBUFDS clock_input output \.O drove clk.*unconnected/);
		expect(text).toMatch(/press_counter\.clk no longer has the same source/);
	});

	it("rejects a buffer whose input is no longer the board clock pair", async () => {
		const { workspace, owned, top } = await kcu();
		await write(workspace, KCU.top, top.replace(".IB(clk_n)", ".IB(1'b0)"));
		expect(await verdictText(workspace, owned)).toMatch(/IBUFDS clock_input input \.IB was clk_n.*now 1'b0/);
	});

	it("rejects a bypassed reset synchronizer and a reset tied off", async () => {
		const { workspace, owned, top } = await kcu();
		await write(workspace, KCU.top, top.replace(".rst(sync_second[1])", ".rst(reset_sw)"));
		expect(await verdictText(workspace, owned)).toMatch(/reset press_counter\.rst no longer has the same source: was .*reset_sw through 2 flops/);
		await write(workspace, KCU.top, top.replace(".rst(sync_second[1])", ".rst(1'b0)"));
		expect(await verdictText(workspace, owned)).toMatch(/reset press_counter\.rst .*now no source/);
		await write(workspace, KCU.top, top.replace(".pressed(sync_second[0])", ".pressed(button)"));
		expect(await verdictText(workspace, owned)).toMatch(/press_counter\.pressed/);
	});

	it("rejects a synchronizer clocked by something other than the buffered clock", async () => {
		const { workspace, owned, top } = await kcu();
		await write(workspace, KCU.top, top.replaceAll("posedge clk", "posedge clk_p"));
		expect(await verdictText(workspace, owned)).toMatch(/no longer has the same source/);
	});

	real("accepts an internal refactor: renamed nets and instances, split synchronizers, new logic", async () => {
		const { workspace, owned, top } = await kcu();
		const refactor = `module kcu116_press_counter #(
    parameter integer STABLE_CYCLES = 300000
) (
    input wire clk_p,
    input wire clk_n,
    input wire reset_sw,
    input wire button,
    output wire [3:0] led
);
    wire sys_clk;
    IBUFDS ibuf_sys (.I(clk_p), .IB(clk_n), .O(sys_clk));
    (* ASYNC_REG = "TRUE" *) reg [1:0] rst_meta = 0;
    (* ASYNC_REG = "TRUE" *) reg [1:0] btn_meta = 0;
    always @(posedge sys_clk) begin
        rst_meta <= {rst_meta[0], reset_sw};
        btn_meta <= {btn_meta[0], button};
    end
    wire [3:0] counted;
    press_counter #(.STABLE_CYCLES(STABLE_CYCLES)) u_filter (
        .clk(sys_clk), .rst(rst_meta[1]), .pressed(btn_meta[1]), .count(counted)
    );
    assign led = counted;
endmodule
`;
		expect(top).not.toContain("sys_clk");
		await write(workspace, KCU.top, refactor);
		expect(await verdictText(workspace, owned)).toBe("ok");
		expect(boardSimulation(workspace, [KCU.core, KCU.top], "board_tb", "checks/board_tb.sv")).toBe(0);
	});

	it("rejects dropping one of two required instances and accepts keeping both", async () => {
		const { workspace, owned, top } = await kcu();
		const two = top.replace("    wire [3:0] press_count;", "    wire spare;\n    IBUFDS spare_input (.I(clk_p), .IB(clk_n), .O(spare));\n    wire [3:0] press_count;");
		await write(workspace, KCU.top, two);
		await saveBest(store, workspace, owned, await candidateRevision(workspace), ["core_simulation"]);
		await write(workspace, KCU.top, two.replace("assign led = 4'd0;", "assign led = press_count;"));
		expect(await verdictText(workspace, owned)).toBe("ok");
		await write(workspace, KCU.top, two.replace(/ {4}IBUFDS spare_input.*\n/, ""));
		expect(await verdictText(workspace, owned)).toMatch(/1 of 2 instances of IBUFDS removed/);
		expect(await read(workspace, KCU.top)).toBe(two);
	});

	it("protects the core's clock but lets the owner restructure its logic", async () => {
		const { workspace, owned } = await kcu();
		const core = `module press_counter #(parameter integer STABLE_CYCLES = 300000) (input wire clk, input wire rst, input wire pressed, output reg [3:0] count);
    reg level;
    always @(posedge clk) begin
        if (rst) begin level <= 0; count <= 0; end
        else begin level <= pressed; if (pressed & ~level & count != 15) count <= count + 1'b1; end
    end
endmodule
`;
		await write(workspace, KCU.core, core);
		await saveBest(store, workspace, owned, await candidateRevision(workspace), ["core_simulation"]);
		await write(workspace, KCU.core, core.replace("level <= pressed;", "level <= pressed; // refactored").replace("count + 1'b1", "count + 4'd1"));
		expect(await verdictText(workspace, owned)).toBe("ok");
		await write(workspace, KCU.core, core.replace("always @(posedge clk)", "wire slow = clk & pressed;\n    always @(posedge slow)"));
		expect(await verdictText(workspace, owned)).toMatch(/module press_counter: edge of clk no longer has the same source: was clk; now logic, clk, pressed/);
	});

	it("uses the starting files as the reference for structure before any best exists", async () => {
		const workspace = await copyFixture("kcu116-press-counter-dev");
		const top = await read(workspace, KCU.top);
		await saveBaseline(store, workspace, [KCU.core, KCU.top], "start");
		expect(await loadBest(store)).toBeUndefined();
		await write(workspace, KCU.top, top.replace(/ {4}IBUFDS .*\n/, "    assign clk = clk_p;\n"));
		const verdict = await guardRepair(store, workspace, [KCU.top]);
		expect(verdict.ok).toBe(false);
		expect(await read(workspace, KCU.top)).toBe(top);
		// A first edit may change the interface; only the structure is held.
		await write(workspace, KCU.core, (await read(workspace, KCU.core)).replace("input wire pressed", "input wire pressed, input wire extra"));
		expect((await guardRepair(store, workspace, [KCU.core])).ok).toBe(true);
	});
});

describe("R4 protected board structure (SCU35 copy)", () => {
	const owned = ["rtl/stream_capture.sv", "rtl/stream_counter.sv", "scu35/top.sv"];
	real("accepts a counter-only edit and rejects a clock bypass or a dropped synchronizer", async () => {
		const workspace = await copyFixture("scu35-capture");
		const top = await read(workspace, "scu35/top.sv");
		await saveBest(store, workspace, owned, await candidateRevision(workspace), ["simulation"]);
		await write(workspace, "scu35/top.sv", top.replace("24'd9_999_999", "24'd4_999_999"));
		expect(await verdictText(workspace, owned)).toBe("ok");
		await write(workspace, "scu35/top.sv", top.replace(/ {4}IBUFDS .*\n/, "    assign clk = clk_p;\n"));
		expect(await verdictText(workspace, owned)).toMatch(/instance of IBUFDS removed/);
		await write(workspace, "scu35/top.sv", top.replace(".ready(sync_second[2])", ".ready(sw[2])"));
		expect(await verdictText(workspace, owned)).toMatch(/stream_counter\.ready no longer has the same source: was sw through 2 flops/);
	});
});

describe("structureProblems on small sources", () => {
	const counter = "module counter(input clk, input valid, input ready); endmodule";
	const replay = `module replay(input clk, input enable, output valid);
    reg state;
    always @(posedge clk) begin
        case (state)
            0: if (enable) state <= 1;
            1: state <= 0;
        endcase
    end
    assign valid = state;
endmodule`;
	const board = `module board(input clk, input sw, input other);
    reg first, second, tick;
    always @(posedge clk) begin
        first <= sw;
        second <= first;
        tick <= ~tick;
    end
    counter sink (.clk(clk), .valid(second && tick), .ready(second));
endmodule`;
	const integrated = board.replace("    counter sink", "    wire replay_valid;\n    replay source (.clk(clk), .enable(second), .valid(replay_valid));\n    counter sink")
		.replace(".valid(second && tick), .ready(second)", ".valid(replay_valid && tick), .ready(second && tick)");
	const design = [counter, replay].map(text => ({ text, design: true }));

	it("allows a synchronized input to reach the counter through replay control and tick qualification", () => {
		expect(structureProblems([board], [integrated], design)).toEqual([]);
	});

	it.each([
		["a raw enable into replay", integrated.replace(".enable(second)", ".enable(sw)"), "valid"],
		["an unrelated replay input", integrated.replace(".enable(second)", ".enable(other)"), "valid"],
		["replay disconnected from the counter", integrated.replace("replay_valid && tick", "tick"), "valid"],
		["a parallel bypass", integrated.replace(".ready(second && tick)", ".ready(second || sw)"), "ready"],
		["a changed replay clock", integrated.replace("replay source (.clk(clk)", "replay source (.clk(other)"), "valid"],
	])("rejects %s", (_name, changed, port) => {
		expect(structureProblems([board], [changed], design).join()).toContain(`synchronized input counter.${port} no longer has the same source`);
	});

	const vendor = "module IBUFDS(input I, IB, output O); assign O = I; endmodule";
	const top = "module top(input clk_p, input clk_n, output reg q);\n  wire clk;\n  IBUFDS b (.I(clk_p), .IB(clk_n), .O(clk));\n  always @(posedge clk) q <= ~q;\nendmodule";
	it("treats a public model as a primitive, so the instance is protected, but follows a project module's own logic", () => {
		const context = [{ text: vendor, design: false }];
		expect(structureProblems([top], [top], context)).toEqual([]);
		expect(structureProblems([top], [top.replace("IBUFDS b (.I(clk_p), .IB(clk_n), .O(clk));", "assign clk = clk_p;")], context).join()).toMatch(/instance of IBUFDS removed/);
		// An inline buffer replaced by a project wrapper module that instantiates the same primitive is a legitimate refactor.
		const wrapped = top.replace("IBUFDS b (", "clk_buf w (").concat("\nmodule clk_buf(input I, IB, output O); IBUFDS b (.I(I), .IB(IB), .O(O)); endmodule\n");
		expect(structureProblems([top], [wrapped], context).join()).toMatch(/instance of IBUFDS removed/);
	});
	it("does not mistake keywords, control flow or function calls for instances or clocks", () => {
		const logic = "module m(input clk, input a, output reg q);\n  always @(posedge clk) if (a) q <= f(q); else q <= 0;\n  assign #1 z = 1;\nendmodule";
		expect(structureProblems([logic], [logic.replace("f(q)", "1")], [])).toEqual([]);
		// `if (` was read as an instance of type i; removing every conditional is not removing an instance.
		expect(interfaceProblems([logic], [logic.replace("if (a) q <= f(q); else q <= 0;", "q <= 0;")])).toEqual([]);
	});
});

describe("R4 dependent verification at edit time (real Icarus)", () => {
	const ctxFor = (workspace: string, factoryOutputs: string[]) => ({
		workspace, exec: realExec, factoryOutputs,
		commands: { compile: [ICARUS ?? "iverilog", "-g2012", "-o", "{out}", "{files}"], simulate: [] },
	});
	real("a core edit that changes a port the wrapper connects is reported with the dependent named", async () => {
		const workspace = await copyFixture("kcu116-press-counter-dev");
		const core = await read(workspace, KCU.core);
		await write(workspace, KCU.core, core.replace(/\bcount\b/g, "tally"));
		const result = await compileAfterEdit("write_file", { path: KCU.core }, false, ctxFor(workspace, [KCU.core]));
		expect(result).toMatchObject({ ok: false, status: "failed" });
		expect(result!.text).toContain("board/top.sv");
		expect(result!.text).toMatch(/instantiates press_counter|uses press_counter|press_counter/);
		expect(result!.text).toContain("public simulation model");
		expect(result!.compiledFiles).toEqual([]);
	});
	real("a valid core edit passes and says the wrapper elaborates with it", async () => {
		const workspace = await copyFixture("kcu116-press-counter-dev");
		const result = await compileAfterEdit("write_file", { path: KCU.core }, false, ctxFor(workspace, [KCU.core]));
		expect(result).toMatchObject({ ok: true, status: "passed" });
		expect(result!.text).toMatch(/Dependents: board\/top\.sv elaborates with this edit/);
	});
});

describe("R4 workflow: a damaged wrapper is rejected before implementation", () => {
	real("the owner gets the precise failure and one retry; implementation never runs on the damaged file", async () => {
		const workspace = await copyFixture("kcu116-press-counter-dev");
		const top = await read(workspace, KCU.top);
		const goal = path.join(workspace, "factory", "goal.json");
		await mkdir(path.dirname(goal), { recursive: true });
		const owned = (id: string, file: string): WorkflowStep => ({ id, type: "agent", name: id, agent: "factory-rtl", task: id, outputs: [{ name: id, kind: "hdl_source", path: file, required: true }] });
		const steps: WorkflowStep[] = [
			owned("develop", KCU.core),
			{ id: "core_simulation", type: "command", name: "core", command: ["core"] },
			owned("integrate", KCU.top),
			{ id: "simulation", type: "command", name: "board", command: ["board"] },
			{ id: "implementation", type: "command", name: "implementation", command: ["implementation"] },
		];
		await write(workspace, "factory/goal.json", JSON.stringify({ goalChecks: ["simulation", "implementation"], requirements: [{ id: "target", text: "show the count", checks: ["simulation", "implementation"] }] }));
		const workflow: Workflow = { id: "kcu", name: "KCU", task: "t", vars: {}, factory: { version: 1, mode: "yolo", goal: "factory/goal.json" }, steps };
		const ran: string[] = [];
		const prompts: string[] = [];
		let integrate = 0;
		const exec: WorkflowDeps["exec"] = async (command) => {
			ran.push(command);
			if (command === "board") {
				const run = spawnSync(ICARUS!, ["-g2012", "-s", "board_tb", "-o", path.join(root, "w.vvp"), KCU.core, KCU.top, "checks/board_tb.sv"], { cwd: workspace, encoding: "utf8" });
				return { code: run.status ?? 1, stdout: "", stderr: run.stderr, timedOut: false, notFound: false };
			}
			return { code: 0, stdout: "", stderr: "", timedOut: false, notFound: false };
		};
		const run = createWorkflowRun("kcu", workflow, "t", {
			workspace, factoryCandidate: true, factoryCheckpointDir: store,
			workerOutputs: step => (step.outputs ?? []).flatMap(p => p.path ? [p.path] : []), knownServers: ["primary"], defaultServer: "primary", serverEndpoints: { primary: "one" },
			runAgent: async (step, prompt) => {
				prompts.push(`${step.id}: ${prompt}`);
				if (step.id === "integrate") {
					integrate++;
					const edited = top.replace("assign led = 4'd0;", "assign led = press_count;");
					await write(workspace, KCU.top, integrate === 1 ? edited.replace(/ {4}IBUFDS .*\n/, "    assign clk = clk_p;\n") : edited);
				}
				return { ok: true, text: "saved" };
			},
			exec,
		});
		run.start();
		await vi.waitFor(() => expect(["done", "failed"]).toContain(run.state.status), { timeout: 20000 });
		expect(run.state.status, run.state.log.join("\n")).toBe("done");
		expect(integrate).toBe(2);
		// The retry prompt carries the precise structure failure, and only the responsible owner ran again.
		const retry = prompts.filter(p => p.startsWith("integrate:"))[1]!;
		expect(retry).toMatch(/IBUFDS/);
		expect(retry).toMatch(/press_counter\.clk no longer has the same source/);
		expect(prompts.filter(p => p.startsWith("develop:"))).toHaveLength(1);
		// The damaged revision was rejected and never reached the board simulation or implementation.
		expect(run.state.factory?.rejectedRevisions).toHaveLength(1);
		expect(ran.filter(c => c === "board")).toHaveLength(1);
		expect(ran.filter(c => c === "implementation")).toHaveLength(1);
		expect(await read(workspace, KCU.top)).toContain("IBUFDS clock_input");
		// The unrelated, already-passing core file was not regenerated.
		expect(prompts.filter(p => p.startsWith("develop:"))).toHaveLength(1);
		expect(run.state.factory?.checks.filter(c => c.stepId === "core_simulation")).toHaveLength(1);
		expect(run.state.verifiedCandidate?.checkStepIds).toEqual(["simulation", "implementation"]);
	}, 40000);
});
