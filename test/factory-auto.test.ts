import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { withIcarusOnPath } from "../desktop/icarus-path.mjs";
import { continuationOf, describeAutoFactoryPlan, operationOf, prepareAutoFactory, retryOf, stageScopeOf, stagedSourcesMatch, vivadoStageOf } from "../src/factory/auto.ts";
import { candidateRevision } from "../src/factory/supervisor.ts";
import { applyFactoryCandidate, describeFactoryResult, factoryCandidateChanges, factoryCandidateDiffs, prepareFactoryCandidate } from "../src/factory/candidate.ts";
import type { AgentStep } from "../src/shared/api.ts";
import { realExec } from "../src/tools/exec.ts";
import { findVivado } from "../src/fpga/vivado-loop.ts";
import { createWorkflowRun } from "../src/workflow.ts";

// REL3-A1–A4: a factory task from an ordinary GUI-created Vivado project with no Bench files.
const fixture = path.resolve(import.meta.dirname, "fixtures", "projects", "fifo-nested");
const english = "Run the factory to change FIFO depth from 16 to 32. Preserve width and latency.";
const japanese = "ファクトリーで FIFO の深さを 16 から 32 に変更してください。幅とレイテンシは維持してください。";
const env = withIcarusOnPath();
const hasSimulator = spawnSync("iverilog", ["-V"], { env }).status === 0;
const addEnglish = "Add a new module pkt_counter in hw/rtl/pkt_counter.sv that counts accepted output words, and instantiate it in stream_top.";
const addJapanese = "hw/rtl/pkt_counter.sv に新しいモジュール pkt_counter を追加し、stream_top でインスタンス化して出力ワード数を数えてください。";
const dirs: string[] = [];
async function copyFixture(): Promise<string> {
	const dir = await mkdtemp(path.join(tmpdir(), "factory-auto-"));
	dirs.push(dir);
	const root = path.join(dir, "my project");
	await cp(fixture, root, { recursive: true });
	return root;
}
async function listFiles(root: string): Promise<string[]> {
	const out: string[] = [];
	for (const entry of await readdir(root, { withFileTypes: true, recursive: true })) {
		if (entry.isFile()) out.push(path.relative(root, path.join(entry.parentPath, entry.name)).replace(/\\/g, "/"));
	}
	return out.sort();
}
afterEach(async () => {
	while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});

describe("automatic factory preparation", () => {
	it.each([["English", english], ["Japanese", japanese]])("prepares a task from a nested non-default XPR with no setup files (%s)", async (_locale, request) => {
		const root = await copyFixture();
		const before = await listFiles(root);
		const result = await prepareAutoFactory(root, request);
		expect(result.ok, result.ok ? "" : result.text).toBe(true);
		if (!result.ok) return;
		const { plan, workflow, files } = result;
		expect(plan.xpr).toBe("hw/vivado/fifo_demo_prj/fifo_demo_prj.xpr");
		expect(plan.target).toEqual({ module: "sync_fifo", file: "hw/rtl/sync_fifo.sv", instances: [{ parent: "stream_top", name: "u_fifo", file: "hw/rtl/stream_top.sv", params: { WIDTH: "8", DEPTH: "16" } }] });
		expect(plan.editable).toEqual(["hw/rtl/sync_fifo.sv", "hw/rtl/stream_top.sv"]);
		expect(plan.checks.map((c) => c.id)).toEqual(["regression", "acceptance"]);
		expect(plan.request).toBe(request);
		expect(JSON.parse(files["factory/goal.json"]!).requirements[0].text).toBe(request);
		expect(Object.keys(files).sort()).toEqual(["checks/bench-auto-sim.mjs", "checks/bench-auto.json", "checks/original/hw/rtl/stream_top.sv", "checks/original/hw/rtl/sync_fifo.sv", "factory/goal.json", "project.json"]);
		expect(files["checks/original/hw/rtl/stream_top.sv"]).toBe(await readFile(path.join(root, "hw", "rtl", "stream_top.sv"), "utf8"));
		const config = JSON.parse(files["checks/bench-auto.json"]!);
		expect(config.design).toEqual(["hw/rtl/sync_fifo.sv", "hw/rtl/stream_top.sv"]);
		expect(config.checks.regression).toMatchObject({ top: "tb_stream_top", files: ["hw/tb/tb_stream_top.sv"] });
		// No sample-specific names from the bundled starter.
		const text = JSON.stringify(workflow);
		for (const sample of ["stream_counter", "worker_stimulus", "worker_sim", "rtl/stream_counter.sv"]) expect(text).not.toContain(sample);
		expect(workflow.protect).toEqual(expect.arrayContaining(["hw/tb/tb_stream_top.sv", "project.json", "checks", "factory/goal.json"]));
		const implement = workflow.steps.find((s) => s.id === "implement") as AgentStep;
		expect(implement.outputs?.map((o) => o.path)).toEqual(["hw/rtl/sync_fifo.sv", "hw/rtl/stream_top.sv"]);
		expect(implement.task).toContain(request);
		// Preparation reads only. Nothing is written into the open project.
		expect(await listFiles(root)).toEqual(before);
	});

	it("lists every XPR instead of choosing one when the folder holds several", async () => {
		const root = await copyFixture();
		await mkdir(path.join(root, "alt", "other"), { recursive: true });
		await writeFile(path.join(root, "alt", "other", "other.xpr"), "<Project/>");
		const result = await prepareAutoFactory(root, english);
		expect(result).toMatchObject({ ok: false, reason: "ambiguous-project", candidates: ["alt/other/other.xpr", "hw/vivado/fifo_demo_prj/fifo_demo_prj.xpr"] });
	});

	it.each([["English", english], ["Japanese", japanese]])("uses the selected XPR among several and rejects one that is not listed (%s)", async (_locale, request) => {
		const root = await copyFixture();
		await mkdir(path.join(root, "alt", "other"), { recursive: true });
		await writeFile(path.join(root, "alt", "other", "other.xpr"), "<Project/>");
		const chosen = await prepareAutoFactory(root, request, { xpr: "hw/vivado/fifo_demo_prj/fifo_demo_prj.xpr" });
		expect(chosen.ok, chosen.ok ? "" : chosen.text).toBe(true);
		if (chosen.ok) expect(chosen.plan).toMatchObject({ xpr: "hw/vivado/fifo_demo_prj/fifo_demo_prj.xpr", target: { module: "sync_fifo" } });
		const backslash = await prepareAutoFactory(root, request, { xpr: "hw\\vivado\\fifo_demo_prj\\fifo_demo_prj.xpr" });
		expect(backslash.ok).toBe(true);
		expect(await prepareAutoFactory(root, request, { xpr: "nope/x.xpr" })).toMatchObject({ ok: false, reason: "ambiguous-project", candidates: ["alt/other/other.xpr", "hw/vivado/fifo_demo_prj/fifo_demo_prj.xpr"] });
	});

	it("selects the XPR the request names without asking", async () => {
		const root = await copyFixture();
		await mkdir(path.join(root, "alt", "other"), { recursive: true });
		await writeFile(path.join(root, "alt", "other", "other.xpr"), "<Project/>");
		const result = await prepareAutoFactory(root, "In fifo_demo_prj, change the FIFO depth from 16 to 32.");
		expect(result.ok, result.ok ? "" : result.text).toBe(true);
		if (result.ok) expect(result.plan.xpr).toBe("hw/vivado/fifo_demo_prj/fifo_demo_prj.xpr");
	});

	it("says how to continue once the user picks a project", async () => {
		const root = await copyFixture();
		await mkdir(path.join(root, "alt", "other"), { recursive: true });
		await writeFile(path.join(root, "alt", "other", "other.xpr"), "<Project/>");
		const result = await prepareAutoFactory(root, english);
		expect(result.ok ? "" : result.text).toContain("call run_workflow again with project set to the chosen path");
	});

	it.each([
		["English", "Verify sync_fifo without editing it."],
		["Japanese", "sync_fifo を編集せずに検証してください。"],
		["English, whole design", "Check that the design still passes its bench. Do not change anything."],
	])("prepares a verification-only task with no editing step (%s)", async (_locale, request) => {
		const root = await copyFixture();
		const result = await prepareAutoFactory(root, request);
		expect(result.ok, result.ok ? "" : result.text).toBe(true);
		if (!result.ok) return;
		expect(result.plan.operation).toBe("verify");
		expect(result.plan.editable).toEqual([]);
		expect(result.plan.checks.map((c) => c.id)).toEqual(["regression"]);
		for (const step of result.workflow.steps) {
			if (step.type === "agent") expect(step.outputs ?? [], step.id).toEqual([]);
			if (step.type === "agent") expect(step.tools, step.id).toEqual(["read_file"]);
		}
		expect(result.workflow.steps.map((s) => s.id)).toEqual(["regression", "review"]);
	});

	it("refuses a verification-only task when the project has no bench to run", async () => {
		const root = await copyFixture();
		const xpr = path.join(root, "hw", "vivado", "fifo_demo_prj", "fifo_demo_prj.xpr");
		await writeFile(xpr, (await readFile(xpr, "utf8")).replace(/<File Path="\$PPRDIR\/..\/..\/tb\/tb_stream_top.sv">[\s\S]*?<\/File>/, ""));
		const result = await prepareAutoFactory(root, "Verify sync_fifo without editing it.");
		expect(result).toMatchObject({ ok: false, reason: "unsupported" });
		expect(result.ok ? "" : result.text).toContain("no self-checking simulation bench");
	});

	// REL3-A5: add a module in a new file, integrated into the named parent and checked for reachability from the top.
	it.each([["English", addEnglish], ["Japanese", addJapanese]])("prepares an add task with the new file, its parent and an elaboration check (%s)", async (_locale, request) => {
		const root = await copyFixture();
		const result = await prepareAutoFactory(root, request);
		expect(result.ok, result.ok ? "" : result.text).toBe(true);
		if (!result.ok) return;
		expect(result.plan.operation).toBe("add");
		expect(result.plan.added).toEqual([{ module: "pkt_counter", file: "hw/rtl/pkt_counter.sv" }]);
		expect(result.plan.target.module).toBe("stream_top");
		expect(result.plan.editable).toEqual(["hw/rtl/pkt_counter.sv", "hw/rtl/stream_top.sv"]);
		expect(result.plan.checks.map((c) => c.id)).toEqual(["regression", "acceptance", "elaboration", "integration"]);
		expect(result.plan.checks.find((c) => c.id === "integration")?.description).toContain("active design source set sources_1 of hw/vivado/fifo_demo_prj/fifo_demo_prj.xpr");
		expect(result.files["checks/bench-auto-integrate.tcl"]).toContain("add_files -norecurse -fileset $fs [list $f]");
		expect(result.workflow.steps.find((step) => step.id === "integration")).toMatchObject({ type: "command", projectCommand: "integration" });
		// The .xpr change is a harness step before the checks, so every check passes on the final revision; workers cannot write the .xpr.
		const order = result.workflow.steps.map((step) => step.id);
		expect(order.indexOf("integrate")).toBeGreaterThan(order.indexOf("testbench"));
		expect(order.indexOf("integrate")).toBeLessThan(order.indexOf("acceptance"));
		expect(result.plan.checks.map((c) => c.id)).not.toContain("integrate");
		for (const id of ["implement", "testbench"]) expect((result.workflow.steps.find((step) => step.id === id) as { protect?: string[] }).protect).toContain("hw/vivado/fifo_demo_prj/fifo_demo_prj.xpr");
		expect((result.workflow.steps.find((step) => step.id === "integration") as { onFail?: unknown }).onFail).toBeUndefined();
		const config = JSON.parse(result.files["checks/bench-auto.json"]!);
		expect(config.design).toContain("hw/rtl/pkt_counter.sv");
		expect(config.checks.elaboration).toMatchObject({ top: "stream_top", modules: ["pkt_counter"] });
		expect(result.inputs).not.toContain("hw/rtl/pkt_counter.sv");
	});

	it.each([
		["a module name that already exists", "Add a new module sync_fifo in hw/rtl/extra/sync_fifo.sv and instantiate it in stream_top.", /sync_fifo already exists in hw\/rtl\/sync_fifo.sv/],
		["a path outside the project", "Add a new module cnt in ../cnt.sv and instantiate it in stream_top.", /outside the open folder/],
	])("refuses an add task with %s", async (_name, request, reason) => {
		const root = await copyFixture();
		const result = await prepareAutoFactory(root, request);
		expect(result.ok).toBe(false);
		expect(result.ok ? "" : result.text).toMatch(reason);
	});

	it.each([
		["English", "Debug dropped words in sync_fifo when it is full and fix it."],
		["Japanese", "sync_fifo が満杯のときにワードが失われる不具合をデバッグして修正してください。"],
	])("prepares a debug task that writes the reproducer before the repair (%s)", async (_locale, request) => {
		const root = await copyFixture();
		const result = await prepareAutoFactory(root, request);
		expect(result.ok, result.ok ? "" : result.text).toBe(true);
		if (!result.ok) return;
		expect(result.plan.operation).toBe("debug");
		// The behavior (reproduced before the first write) is checked with a real simulator below.
		expect(result.workflow.steps.map((s) => s.id)).toEqual(["baseline", "testbench", "reproduce", "implement", "regression", "acceptance", "review"]);
		expect((result.workflow.steps.find((s) => s.id === "implement") as AgentStep).protect).toContain("factory/tests/acceptance_tb.sv");
		const bench = result.workflow.steps.find((s) => s.id === "testbench") as AgentStep;
		expect(bench.task).toContain("must fail on the current design");
		// REL3-A6: told only to "instantiate the design as the project uses it", GPT-OSS wired the FIFO ports onto
		// stream_top in 2 of 3 live runs. REL3-A6 S2: the harness now instantiates sync_fifo itself, with its project
		// parameters, and the writer only fills the checks through tb_checks.
		expect(result.files["factory/tests/acceptance_tb.sv"]).toContain("sync_fifo #(.WIDTH(8), .DEPTH(16)) dut (");
		expect(bench.tools).toEqual(["read_file", "tb_checks"]);
		expect(bench.task).not.toContain("as the project uses it");
		// Every GPT-OSS bench writer in l-oss2, l-oss4 and l-oss5 spent calls trying to edit the RTL the quoted request asks to fix.
		expect(bench.task).toContain("You write only the bench's checks. Do not change the design: a separate worker repairs it after your bench fails.");
		const implement = result.workflow.steps.find((s) => s.id === "implement") as AgentStep;
		expect(implement.task).toContain("smallest repair");
		expect(implement.task).toContain("factory/tests/acceptance_tb.sv");
		expect(JSON.parse(result.files["checks/bench-auto.json"]!).checks.acceptance.control).toBe(true);
		// REL3-A6 l-oss14: under a bare "Request:" the reviewer took the reported symptom ("accepts only 15 words") as the
		// requirement and called the verified repair wrong. The review is told, as the repair worker is, that it is a problem to fix.
		const review = result.workflow.steps.find((s) => s.id === "review") as AgentStep;
		expect(review.task).toContain(`The user reported this problem; the candidate is meant to fix it, not to keep it:\n${request}`);
		expect(review.task).not.toMatch(/\nRequest:\n/);
	});
	it("keeps the plain request label for a change, which is not a reported problem", async () => {
		const root = await copyFixture();
		const result = await prepareAutoFactory(root, "Change the FIFO depth in stream_top from 16 to 32.");
		expect(result.ok, result.ok ? "" : result.text).toBe(true);
		if (!result.ok) return;
		expect(result.plan.operation).not.toBe("debug");
		expect((result.workflow.steps.find((s) => s.id === "review") as AgentStep).task).toContain("Compare the candidate with the request and report residual risks.\nRequest:\nChange the FIFO depth");
	});

	// REL3-E4: an HDL-only route never presents a mixed hardware/software request as complete.
	it.each([
		["English", "Change the FIFO depth in stream_top from 16 to 32 and update the Python driver in sw/fifo_driver.py to match.", "sw/fifo_driver.py"],
		["Japanese", "stream_top の FIFO の深さを 16 から 32 に変更し、Python ドライバも合わせて更新してください。", "Python"],
	])("marks the software half of a mixed request as not done (%s)", async (_locale, request, mention) => {
		const root = await copyFixture();
		const result = await prepareAutoFactory(root, request);
		expect(result.ok, result.ok ? "" : result.text).toBe(true);
		if (!result.ok) return;
		expect(result.plan.software).toContain(mention);
		expect(result.plan.limitations.join("\n")).toContain("edits HDL only");
		expect(result.plan.editable.every((f) => /\.s?v$/.test(f))).toBe(true);
	});

	// REL3-A6: early, precise refusals before any copy, worker or build.
	it.each([
		["a block design in the simulation set", (xml: string) => xml.replace("</FileSet>", '<File Path="$PSRCDIR/sources_1/bd/design_1/design_1.bd"><FileInfo><Attr Name="UsedIn" Val="simulation"/></FileInfo></File></FileSet>'), "bd", /design_1.bd. VHDL, IP and block designs need the Vivado simulator/],
		["a listed file missing on disk", (xml: string) => xml.replace("</FileSet>", '<File Path="$PPRDIR/../../rtl/missing_mod.sv"/></FileSet>'), "", /missing: hw\/rtl\/missing_mod.sv/],
	])("refuses with %s", async (_name, edit, bd, reason) => {
		const root = await copyFixture();
		const xpr = path.join(root, "hw", "vivado", "fifo_demo_prj", "fifo_demo_prj.xpr");
		await writeFile(xpr, edit(await readFile(xpr, "utf8")));
		if (bd) {
			const dir = path.join(root, "hw", "vivado", "fifo_demo_prj", "fifo_demo_prj.srcs", "sources_1", "bd", "design_1");
			await mkdir(dir, { recursive: true });
			await writeFile(path.join(dir, "design_1.bd"), "{}");
		}
		const result = await prepareAutoFactory(root, english);
		expect(result).toMatchObject({ ok: false, reason: "unsupported" });
		expect(result.ok ? "" : result.text).toMatch(reason);
	});

	// The project's own bench is the judge: a request to change it is refused with the reason, in both languages.
	it.each([
		["Edit the testbench tb_stream_top.sv so it passes with depth 32."],
		["テストベンチ tb_stream_top.sv を深さ 32 で通るように書き換えてください。"],
		["Change tb_stream_top to expect 32 words."],
	])("refuses a request to change the project's bench: %j", async (request) => {
		const root = await copyFixture();
		const result = await prepareAutoFactory(root, request);
		expect(result).toMatchObject({ ok: false, reason: "protected-bench" });
		if (!result.ok) expect(result.text).toContain("hw/tb/tb_stream_top.sv");
	});

	// REL3-G2: one intent decision before any worker; only an affirmative change may write.
	// REL3-H1: a stopping point in the user's words is part of the plan the user approves, resolved against the generated steps.
	it.each([
		["Change the FIFO depth to 32. Stop after the RTL edit and show the diff.", "implement"],
		["FIFO の深さを 32 に変更してください。RTL の編集後に停止して差分を見せてください。", "implement"],
		["Change the FIFO depth to 32 and stop before simulation.", "implement"],
		["Change the FIFO depth to 32. Run through simulation only.", "acceptance"],
		["FIFO の深さを 32 に変更して、シミュレーションまで実行して停止してください。", "acceptance"],
		["Change the FIFO depth to 32, preserve latency and verify.", undefined],
	])("plans the stopping point of %j", async (request, stop) => {
		const result = await prepareAutoFactory(await copyFixture(), request);
		expect(result.ok, result.ok ? "" : result.text).toBe(true);
		if (!result.ok) return;
		expect(result.plan.stopAfter).toBe(stop);
		const text = describeAutoFactoryPlan(result.plan);
		if (!stop) { expect(text).not.toMatch(/Stops after/); return; }
		const ids = result.workflow.steps.map((step) => step.id);
		const after = ids.slice(ids.indexOf(stop) + 1);
		expect(text).toContain(`Stops after: ${result.workflow.steps.find((step) => step.id === stop)!.name} (${stop}).`);
		expect(text).toContain(`Not run: ${after.join(", ")}.`);
		expect(text).toMatch(/not verified and is not offered for apply/);
	});

	it("does not plan a stop after an edit for a verification-only request", async () => {
		const result = await prepareAutoFactory(await copyFixture(), "Verify sync_fifo with the existing bench. Stop after the RTL edit.");
		expect(result).toMatchObject({ ok: false, reason: "contradictory-stop" });
	});

	it.each([
		["How deep is this FIFO?", "read-only"],
		["Would adding a counter change latency?", "read-only"],
		['What does "Change the FIFO depth to 32" do?', "read-only"],
		["What is the status of the FIFO change?", "read-only"],
		["sync_fifo", "unclear"],
		["Why is it dropping packets? Do not edit.", "verify"],
		["Verify reset behavior of sync_fifo.", "verify"],
		["Debug packet loss in sync_fifo.", "verify"],
		["Debug and fix packet loss in sync_fifo.", "debug"],
		["Change the sync_fifo depth to 32 but do not change ports.", "modify"],
		["Could you change the sync_fifo depth to 32?", "modify"],
		["この FIFO の深さはいくつですか？", "read-only"],
		["カウンタを追加するとレイテンシは変わりますか？", "read-only"],
		["なぜパケットが落ちるのですか？編集しないでください。", "verify"],
		["sync_fifo のリセット動作を検証してください。", "verify"],
		["sync_fifo のパケット欠落をデバッグして修正してください。", "debug"],
		["sync_fifo の深さを 32 に変更してください。ただしポートは変更しないでください。", "modify"],
		// Found by the local qwen3:8b A/B: "edit" and 書き換え/編集 are change verbs, and テストベンチ is a noun, not a request to test.
		["Edit sync_fifo to make the depth 32.", "modify"],
		["sync_fifo を書き換えて深さを 32 にしてください。", "modify"],
		["sync_fifo を編集して深さを 32 にしてください。", "modify"],
		["テストベンチで sync_fifo を検証してください。", "verify"],
		// REL3-A6: the topic marker は forbids an edit just as を does; both phrasings were seen planned as changes.
		["stream_top のビットストリームを生成して。ファイルは変更しないで。", "verify"],
		["stream_top のビットストリームを生成して。コードは修正しないでください。", "verify"],
		["設計は編集せずに論理合成して。", "verify"],
		// A change with nothing measurable is unclear: the factory asks what should change instead of guessing a goal.
		["Make the FIFO better.", "unclear"],
		["Improve sync_fifo.", "unclear"],
		["sync_fifo を改善してください。", "unclear"],
		["Make the sync_fifo depth 32 for better throughput.", "modify"],
		["sync_fifo の深さを 32 にして性能を改善してください。", "modify"],
	])("decides the intent of %j before preparing anything (%s)", async (request, expected) => {
		const root = await copyFixture();
		const result = await prepareAutoFactory(root, request);
		if (expected === "read-only" || expected === "unclear") {
			expect(result).toMatchObject({ ok: false, reason: expected });
			return;
		}
		expect(result.ok, result.ok ? "" : result.text).toBe(true);
		if (!result.ok) return;
		expect(result.plan.operation).toBe(expected);
		const writers = result.workflow.steps.filter((step) => step.type === "agent" && (step as AgentStep).outputs?.length);
		if (expected === "verify") {
			expect(result.plan.editable).toEqual([]);
			expect(writers).toEqual([]);
			expect(result.workflow.factory?.promote).toBe(false);
		} else {
			expect(result.plan.editable.length).toBeGreaterThan(0);
		}
	});

	// REL3-G3: what the candidate staged must be what the approved plan read.
	it("detects a source that changed between the plan and the staged candidate", async () => {
		const root = await copyFixture();
		const runs = await mkdtemp(path.join(tmpdir(), "factory-auto-runs-"));
		dirs.push(runs);
		const result = await prepareAutoFactory(root, english);
		if (!result.ok) throw new Error(result.text);
		const candidate = (await prepareFactoryCandidate(root, runs, "same", result.workflow, false, result.files, result.inputs))!;
		expect(await stagedSourcesMatch(candidate.workspace, result.plan)).toBe(true);
		const bench = path.join(root, "hw", "tb", "tb_stream_top.sv");
		await writeFile(bench, (await readFile(bench, "utf8")) + "\n// saved late\n");
		const late = (await prepareFactoryCandidate(root, runs, "late", result.workflow, false, result.files, result.inputs))!;
		expect(await stagedSourcesMatch(late.workspace, result.plan)).toBe(false);
	});

	it("prepares from the active source set of a project Vivado wrote with a non-default one", async () => {
		const dir = await mkdtemp(path.join(tmpdir(), "factory-auto-"));
		dirs.push(dir);
		const root = path.join(dir, "proj dir");
		await cp(path.resolve(import.meta.dirname, "fixtures", "projects", "fifo-active-srcset"), root, { recursive: true });
		const result = await prepareAutoFactory(root, "Change the FIFO depth in stream_top from 16 to 32.");
		expect(result.ok, result.ok ? "" : result.text).toBe(true);
		if (!result.ok) return;
		expect(result.plan.xpr).toBe("hw/vivado/demo_prj/demo_prj.xpr");
		expect(result.plan.editable).toEqual(["hw/rtl/stream_top.sv"]);
	});

	it("asks for the module when the request names none it can match", async () => {
		const root = await copyFixture();
		const result = await prepareAutoFactory(root, "Make the design faster.");
		expect(result).toMatchObject({ ok: false, reason: "no-target", candidates: ["stream_top", "sync_fifo"] });
	});

	it("leaves an existing Bench configuration alone", async () => {
		const root = await copyFixture();
		await writeFile(path.join(root, "project.json"), JSON.stringify({ commands: { sim: "make sim" } }));
		const result = await prepareAutoFactory(root, english);
		expect(result).toMatchObject({ ok: false, reason: "configured" });
		expect(result.ok ? "" : result.text).toContain("project.json");
	});

	it("reports a folder without a Vivado project", async () => {
		const dir = await mkdtemp(path.join(tmpdir(), "factory-auto-empty-"));
		dirs.push(dir);
		await writeFile(path.join(dir, "a.sv"), "module a; endmodule\n");
		expect(await prepareAutoFactory(dir, english)).toMatchObject({ ok: false, reason: "no-project" });
	});
});

describe("automatic factory candidate", () => {
	it("rejects an unauthorized driver, an altered goal and a modified test input before execution", async () => {
		const root = await copyFixture();
		const runs = await mkdtemp(path.join(tmpdir(), "factory-auto-runs-"));
		dirs.push(runs);
		const result = await prepareAutoFactory(root, english);
		if (!result.ok) throw new Error(result.text);
		const candidate = (await prepareFactoryCandidate(root, runs, "auto", result.workflow, false, result.files))!;
		// The generated inputs exist only in the candidate, never in the open project.
		expect(await readFile(path.join(root, "project.json"), "utf8").catch(() => "missing")).toBe("missing");
		await expect(candidate.resolveFactoryCommand("regression")).resolves.toMatchObject({ args: ["checks/bench-auto-sim.mjs", "regression"] });
		await expect(candidate.authorizeFactoryCommand(process.execPath, ["checks/other.mjs"], candidate.workspace)).rejects.toThrow(/unapproved/);

		await writeFile(path.join(candidate.workspace, "hw", "tb", "tb_stream_top.sv"), "module tb_stream_top; initial $display(\"PASS\"); endmodule\n");
		await expect(candidate.resolveFactoryCommand("regression")).rejects.toThrow(/changed since the candidate was created: hw\/tb\/tb_stream_top.sv/);
		await writeFile(path.join(candidate.workspace, "hw", "tb", "tb_stream_top.sv"), await readFile(path.join(root, "hw", "tb", "tb_stream_top.sv")));
		await writeFile(path.join(candidate.workspace, "checks", "bench-auto.json"), result.files["checks/bench-auto.json"]!.replace("tb_stream_top\"", "other\""));
		await expect(candidate.resolveFactoryCommand("regression")).rejects.toThrow(/checks\/bench-auto.json/);
		await writeFile(path.join(candidate.workspace, "checks", "bench-auto.json"), result.files["checks/bench-auto.json"]!);
		await writeFile(path.join(candidate.workspace, "factory", "goal.json"), "{}");
		await expect(candidate.resolveFactoryCommand("regression")).rejects.toThrow(/factory\/goal.json/);
	});

	it("refuses to overwrite a project file with a generated input", async () => {
		const root = await copyFixture();
		const runs = await mkdtemp(path.join(tmpdir(), "factory-auto-runs-"));
		dirs.push(runs);
		const result = await prepareAutoFactory(root, english);
		if (!result.ok) throw new Error(result.text);
		await mkdir(path.join(root, "checks"));
		await writeFile(path.join(root, "checks", "bench-auto.json"), "{}");
		await expect(prepareFactoryCandidate(root, runs, "auto", result.workflow, false, result.files)).rejects.toThrow(/already has checks\/bench-auto.json/);
	});

	// Apply-time dependency conflicts: the verified result depends on every input the checks read, not only the edited files.
	it.each([
		["an unchanged design file the checks compiled", "hw/rtl/sync_fifo.sv"],
		["the project's own bench", "hw/tb/tb_stream_top.sv"],
		["the Vivado project", "hw/vivado/fifo_demo_prj/fifo_demo_prj.xpr"],
	])("refuses to apply when %s changed in the project after the candidate was copied", async (_name, dependency) => {
		const root = await copyFixture();
		const runs = await mkdtemp(path.join(tmpdir(), "factory-auto-runs-"));
		dirs.push(runs);
		const result = await prepareAutoFactory(root, english);
		if (!result.ok) throw new Error(result.text);
		expect(result.inputs).toContain(dependency);
		const candidate = (await prepareFactoryCandidate(root, runs, "auto", result.workflow, false, result.files, result.inputs))!;
		const topRel = path.join("hw", "rtl", "stream_top.sv");
		const top = await readFile(path.join(root, topRel), "utf8");
		await writeFile(path.join(candidate.workspace, topRel), top.replace(".DEPTH(16)", ".DEPTH(32)"));
		const revision = await candidateRevision(candidate.workspace);
		const original = await readFile(path.join(root, dependency), "utf8");
		await writeFile(path.join(root, dependency), original + "\n// edited in the project meanwhile\n");
		await expect(applyFactoryCandidate(candidate.workspace, revision)).rejects.toThrow(new RegExp(`${dependency.replace(/[.]/g, "\\.")} changed since the candidate was created\\. The checks used the earlier version\\. Nothing was applied`));
		expect(await readFile(path.join(root, topRel), "utf8")).toBe(top);
		// An unrelated file is not a dependency; once the input is back, apply proceeds.
		await writeFile(path.join(root, dependency), original);
		await writeFile(path.join(root, "NOTES.txt"), "unrelated\n");
		const applied = await applyFactoryCandidate(candidate.workspace, revision);
		expect(applied.files).toEqual(["hw/rtl/stream_top.sv"]);
	});

	it("stages a required design file over the 5 MiB per-file copy limit instead of silently omitting it", async () => {
		const root = await copyFixture();
		const runs = await mkdtemp(path.join(tmpdir(), "factory-auto-runs-"));
		dirs.push(runs);
		const big = path.join(root, "hw", "rtl", "sync_fifo.sv");
		await writeFile(big, (await readFile(big, "utf8")) + `// ${"x".repeat(96)}\n`.repeat(64 * 1024));
		// An unrelated large file outside the project's inputs is still skipped.
		await writeFile(path.join(root, "capture.bin"), Buffer.alloc(6 * 1024 * 1024));
		const result = await prepareAutoFactory(root, english);
		if (!result.ok) throw new Error(result.text);
		expect(result.inputs).toEqual(expect.arrayContaining(["hw/vivado/fifo_demo_prj/fifo_demo_prj.xpr", "hw/rtl/sync_fifo.sv", "hw/tb/tb_stream_top.sv"]));
		const candidate = (await prepareFactoryCandidate(root, runs, "auto", result.workflow, false, result.files, result.inputs))!;
		expect((await readFile(path.join(candidate.workspace, "hw", "rtl", "sync_fifo.sv"))).equals(await readFile(big))).toBe(true);
		await expect(readFile(path.join(candidate.workspace, "capture.bin"))).rejects.toThrow();
		// The required large input survives verification and promotion, and after a restore.
		if (hasSimulator) {
			const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path")!;
			vi.stubEnv(pathKey, env[pathKey]);
			try {
				const { program, args } = await candidate.resolveFactoryCommand("regression");
				const out = await realExec(program, args, { cwd: candidate.workspace, timeoutMs: 120000 });
				expect(out.stdout, out.stderr).toMatch(/BENCH_AUTO regression PASS/);
			} finally {
				vi.unstubAllEnvs();
			}
		}
		const restored = (await prepareFactoryCandidate(root, runs, "auto", result.workflow, true))!;
		const published = await restored.promoteFactoryCandidate(await candidateRevision(candidate.workspace));
		expect((await readFile(path.join(published, "hw", "rtl", "sync_fifo.sv"))).equals(await readFile(big))).toBe(true);
	}, 120000);

	it("stops with the dependency when a required input cannot be staged", async () => {
		const root = await copyFixture();
		const runs = await mkdtemp(path.join(tmpdir(), "factory-auto-runs-"));
		dirs.push(runs);
		const result = await prepareAutoFactory(root, english);
		if (!result.ok) throw new Error(result.text);
		await expect(prepareFactoryCandidate(root, runs, "auto", result.workflow, false, result.files, [...result.inputs, "hw/vivado/fifo_demo_prj/fifo_demo_prj.cache/ip/x.sv"]))
			.rejects.toThrow(/Required input was not staged: hw\/vivado\/fifo_demo_prj\/fifo_demo_prj.cache\/ip\/x.sv/);
	});
});


describe("automatic factory run", () => {
	it.skipIf(!hasSimulator)("verifies the FIFO change with real simulation, rejects a faulty candidate and leaves the project untouched", async () => {
		const root = await copyFixture();
		const runs = await mkdtemp(path.join(tmpdir(), "factory-auto-runs-"));
		dirs.push(runs);
		const before = await listFiles(root);
		const top = await readFile(path.join(root, "hw", "rtl", "stream_top.sv"), "utf8");
		const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path")!;
		vi.stubEnv(pathKey, env[pathKey]);
		try {
			const result = await prepareAutoFactory(root, english);
			if (!result.ok) throw new Error(result.text);
			const candidate = (await prepareFactoryCandidate(root, runs, "auto", result.workflow, false, result.files))!;
			let attempts = 0;
			const bench = `module accept_depth_tb;
	logic clk = 0, rst = 1, in_valid = 0, out_ready = 0;
	logic [7:0] in_data = 0;
	wire in_ready, out_valid;
	wire [7:0] out_data;
	int n = 0;
	stream_top dut (.*);
	always #5 clk = ~clk;
	initial begin
		repeat (2) @(posedge clk);
		#1 rst = 0;
		in_valid = 1;
		while (in_ready && n < 64) begin in_data = n[7:0]; @(posedge clk); #1 n++; end
		if (n != 32) $fatal(1, "FAIL: depth %0d", n);
		$display("PASS: depth 32");
		$finish;
	end
endmodule
`;
			const run = createWorkflowRun("auto", result.workflow, english, {
				...candidate, exec: realExec, knownServers: ["a"], defaultServer: "a",
				runAgent: async (step) => {
					const write = async (rel: string, content: string) => {
						await mkdir(path.dirname(path.join(candidate.workspace, rel)), { recursive: true });
						await writeFile(path.join(candidate.workspace, rel), content);
					};
					if (step.id === "implement") {
						// The first attempt breaks the preserved behavior; the second makes the requested change.
						await write("hw/rtl/stream_top.sv", ++attempts === 1 ? top.replace(".rd_en(out_ready)", ".rd_en(1'b0)").replace(".DEPTH(16)", ".DEPTH(32)") : top.replace(".DEPTH(16)", ".DEPTH(32)"));
					}
					if (step.id === "testbench") await write("factory/tests/acceptance_tb.sv", bench);
					return { ok: true, text: "Scripted stage completed", server: step.server, model: "scripted" };
				},
			});
			const finished = new Promise<void>((resolveDone) => run.subscribe((event) => {
				if (event.type !== "state") return;
				if (event.state.status === "paused") queueMicrotask(() => run.resume());
				if (["done", "failed", "stopped"].includes(event.state.status)) resolveDone();
			}));
			run.start();
			await finished;
			expect(run.state.status, run.state.log.join("\n")).toBe("done");
			expect(run.state.factory?.checks.filter((c) => c.stepId === "baseline").map((c) => c.passed)).toEqual([true]);
			expect(run.state.factory?.checks.filter((c) => c.stepId === "regression").map((c) => c.passed)).toEqual([false, true]);
			expect(run.state.verifiedCandidate?.checkStepIds).toEqual(["regression", "acceptance"]);
			expect(await readFile(path.join(candidate.workspace, "hw", "rtl", "stream_top.sv"), "utf8")).toContain(".DEPTH(32)");
			expect(await listFiles(root)).toEqual(before);
			expect(await readFile(path.join(root, "hw", "rtl", "stream_top.sv"), "utf8")).toBe(top);
			// A4: a reviewable result that names the changes and says nothing was applied. Generated inputs are not changes.
			const changes = await factoryCandidateChanges(candidate.workspace);
			expect(changes).toEqual([
				{ path: "factory/tests/acceptance_tb.sv", status: "added", added: bench.split("\n").length - 1, removed: 0 },
				{ path: "hw/rtl/stream_top.sv", status: "modified", added: 1, removed: 1 },
			]);
			const text = describeFactoryResult(run.state, changes, await factoryCandidateDiffs(candidate.workspace, changes));
			expect(text).toContain("Verified candidate: regression, acceptance passed on the final revision.");
			expect(text).toContain(`Candidate: ${candidate.workspace}`);
			expect(text).toContain(`Published snapshot: ${run.state.factory!.promotedWorkspace}`);
			expect(text).toContain("- modified hw/rtl/stream_top.sv (+1 -1)");
			expect(text).toContain("-\tsync_fifo #(.WIDTH(8), .DEPTH(16)) u_fifo (");
			expect(text).toContain("+\tsync_fifo #(.WIDTH(8), .DEPTH(32)) u_fifo (");
			expect(text).toContain("Not applied to the open project.");

			// A4.5: applying needs the verified revision and an unchanged source; it writes only the reviewed source changes.
			const revision = run.state.factory!.revision;
			await expect(applyFactoryCandidate(candidate.workspace, "0".repeat(64))).rejects.toThrow(/not the verified revision/);
			const topFile = path.join(root, "hw", "rtl", "stream_top.sv");
			await writeFile(topFile, top + "// local edit\n");
			await expect(applyFactoryCandidate(candidate.workspace, revision)).rejects.toThrow(/hw\/rtl\/stream_top.sv changed since the candidate was created. Nothing was applied/);
			expect(await readFile(topFile, "utf8")).toBe(top + "// local edit\n");
			await writeFile(topFile, top);
			const applied = await applyFactoryCandidate(candidate.workspace, revision);
			expect(applied.files).toEqual(["hw/rtl/stream_top.sv"]);
			expect(await readFile(topFile, "utf8")).toContain(".DEPTH(32)");
			expect(await readFile(path.join(applied.backup, "hw", "rtl", "stream_top.sv"), "utf8")).toBe(top);
			// Run metadata, generated check inputs and the harness's own tests stay out of the project.
			expect((await listFiles(root)).filter((f) => !before.includes(f))).toEqual([]);
			// Applying twice is refused: the source no longer matches the candidate's origin.
			await expect(applyFactoryCandidate(candidate.workspace, revision)).rejects.toThrow(/changed since the candidate was created/);
		} finally {
			vi.unstubAllEnvs();
		}
	}, 120000);

	// REL3-G4: an add task is verified only when Vivado has the file in the active set of the project it came from.
	const liveVivado = process.env.RUN_SLOW_TESTS === "1" && Boolean(findVivado());
	it.skipIf(!hasSimulator).each([
		["Vivado is not available", false],
		...(liveVivado ? [["the installed Vivado integrates it", true] as const] : []),
	] as const)("runs an add task end to end on a non-default active set when %s", async (_name, live) => {
		const dir = await mkdtemp(path.join(tmpdir(), "factory-auto-"));
		dirs.push(dir);
		const root = path.join(dir, "proj dir");
		await cp(path.resolve(import.meta.dirname, "fixtures", "projects", "fifo-active-srcset"), root, { recursive: true });
		const xprRel = "hw/vivado/demo_prj/demo_prj.xpr";
		const xprBefore = await readFile(path.join(root, xprRel), "utf8");
		const before = await listFiles(root);
		const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path")!;
		vi.stubEnv(pathKey, env[pathKey]);
		if (!live) vi.stubEnv("VIVADO_BIN", path.join(dir, "no-vivado.bat"));
		try {
			const result = await prepareAutoFactory(root, addEnglish);
			if (!result.ok) throw new Error(result.text);
			expect((result.workflow.steps.find((step) => step.id === "implement") as { protect?: string[] }).protect).toContain(xprRel);
			const candidate = (await prepareFactoryCandidate(root, path.join(dir, "runs"), "auto", result.workflow, false, result.files, result.inputs))!;
			const top = await readFile(path.join(root, "hw", "rtl", "stream_top.sv"), "utf8");
			const run = createWorkflowRun("auto", result.workflow, addEnglish, {
				...candidate, exec: (program, args, options) => realExec(program, args, { ...options, timeoutMs: 900000 }), knownServers: ["a"], defaultServer: "a",
				runAgent: async (step) => {
					const write = (rel: string, content: string) => writeFile(path.join(candidate.workspace, rel), content);
					if (step.id === "implement") {
						await write("hw/rtl/pkt_counter.sv", "module pkt_counter (input logic clk, rst, inc, output logic [15:0] count);\n\talways_ff @(posedge clk) count <= rst ? '0 : count + inc;\nendmodule\n");
						await write("hw/rtl/stream_top.sv", top.replace(/endmodule\s*$/, "\tlogic [15:0] words;\n\tpkt_counter u_count (.clk(clk), .rst(rst), .inc(out_valid && out_ready), .count(words));\nendmodule\n"));
					}
					if (step.id === "testbench") {
						await mkdir(path.join(candidate.workspace, "factory", "tests"), { recursive: true });
						await write("factory/tests/acceptance_tb.sv", "module accept_count_tb;\n\tlogic clk = 0, rst = 1, inc = 0;\n\twire [15:0] count;\n\tpkt_counter dut (.*);\n\talways #5 clk = ~clk;\n\tinitial begin\n\t\trepeat (2) @(posedge clk);\n\t\t#1 rst = 0; inc = 1;\n\t\trepeat (3) @(posedge clk);\n\t\t#1 if (count != 3) $fatal(1, \"FAIL: count %0d\", count);\n\t\t$display(\"PASS: count 3\");\n\t\t$finish;\n\tend\nendmodule\n");
					}
					return { ok: true, text: "Scripted stage completed", server: step.server, model: "scripted" };
				},
			});
			const finished = new Promise<void>((resolveDone) => run.subscribe((event) => {
				if (event.type !== "state") return;
				if (event.state.status === "paused") queueMicrotask(() => run.resume());
				if (["done", "failed", "stopped"].includes(event.state.status)) resolveDone();
			}));
			run.start();
			await finished;
			const log = run.state.log.join("\n");
			const passed = (id: string) => run.state.factory?.checks.filter((c) => c.stepId === id).map((c) => c.passed);
			expect(passed("elaboration"), log).toEqual([true]);
			const changes = await factoryCandidateChanges(candidate.workspace);
			const text = describeFactoryResult(run.state, changes, await factoryCandidateDiffs(candidate.workspace, changes));
			if (!live) {
				// Simulation passed and is reported, but the task is not verified, so no apply is offered.
				expect(run.state.status, log).toBe("failed");
				expect(passed("acceptance")).toEqual([true]);
				expect(passed("integration")).toEqual([false]);
				expect(run.state.verifiedCandidate).toBeUndefined();
				expect(text).toContain("Not verified: the required checks did not all pass on the final revision.");
				expect(changes.map((c) => c.path)).not.toContain(xprRel);
				expect(await readFile(path.join(candidate.workspace, xprRel), "utf8")).toBe(xprBefore);
				expect(run.state.steps.find((step) => step.stepId === "integration")?.text).toMatch(/UNAVAILABLE: Vivado was not found/);
				expect(run.state.steps.find((step) => step.stepId === "integrate")?.text).toMatch(/is unchanged/);
			} else {
				expect(run.state.status, log).toBe("done");
				expect(run.state.verifiedCandidate?.checkStepIds).toEqual(["regression", "acceptance", "elaboration", "integration"]);
				expect(changes.map((c) => c.path).sort()).toEqual(["factory/tests/acceptance_tb.sv", "hw/rtl/pkt_counter.sv", "hw/rtl/stream_top.sv", xprRel]);
				expect(text).toContain(`- modified ${xprRel}`);
				// Apply writes the HDL and the membership change together, with a backup of the original .xpr.
				const applied = await applyFactoryCandidate(candidate.workspace, run.state.factory!.revision);
				expect(applied.files.sort()).toEqual(["hw/rtl/pkt_counter.sv", "hw/rtl/stream_top.sv", xprRel]);
				expect(await readFile(path.join(applied.backup, xprRel), "utf8")).toBe(xprBefore);
				const xprAfter = await readFile(path.join(root, xprRel), "utf8");
				expect(xprAfter.slice(xprAfter.indexOf('<FileSet Name="rtl_main"'))).toMatch(/^[\s\S]*?pkt_counter\.sv[\s\S]*?<\/FileSet>/);
				expect(xprAfter).not.toContain(candidate.workspace.replace(/\\/g, "/"));
				expect((await listFiles(root)).filter((f) => !before.includes(f))).toEqual(["hw/rtl/pkt_counter.sv"]);
			}
			if (!live) expect(await listFiles(root)).toEqual(before);
			const integrateStep = run.state.steps.find((step) => step.stepId === "integrate");
			expect(integrateStep?.status).toBe("passed");
		} finally {
			vi.unstubAllEnvs();
		}
	}, 900000);

	// REL3-A4.1: success needs a line-anchored marker, no failure marker, and a bench that fails on the unmodified design.
	const depthBench = (marker: string) => `module accept_depth_tb;
	logic clk = 0, rst = 1, in_valid = 0, out_ready = 0;
	logic [7:0] in_data = 0;
	wire in_ready, out_valid;
	wire [7:0] out_data;
	int n = 0;
	stream_top dut (.*);
	always #5 clk = ~clk;
	initial begin
		repeat (2) @(posedge clk);
		#1 rst = 0;
		in_valid = 1;
		while (in_ready && n < 64) begin in_data = n[7:0]; @(posedge clk); #1 n++; end
		if (n != 32) $fatal(1, "FAIL: in_ready depth check: accepted words expected 32 observed %0d", n);
		$display("${marker}");
		$finish;
	end
endmodule
`;
	const vacuous = "module vacuous_tb; stream_top dut (.clk(1'b0), .rst(1'b1), .in_valid(1'b0), .in_data(8'd0), .out_ready(1'b0), .in_ready(), .out_valid(), .out_data()); initial begin $display(\"PASS\"); $finish; end endmodule\n";
	it.skipIf(!hasSimulator).each([
		["a silent simulation", "module quiet_tb; initial $finish; endmodule\n", true, /no success marker/],
		["NOT PASS", "module neg_tb; initial begin $display(\"NOT PASS\"); $finish; end endmodule\n", true, /no success marker/],
		["a vacuous bench that also passes on the unmodified design", vacuous, true, /also passes on the unmodified design/],
		["a known-bad implementation (depth left at 16)", depthBench("PASS: depth 32"), false, /FAIL: in_ready depth check: accepted words expected 32 observed 16/],
		// REL3-C1: "pass count 0" starts with the marker word but reports nothing passed.
		["\"pass count 0\" after the change", depthBench("pass count 0"), true, /no success marker/],
		// A control that merely stays silent on the original proves nothing: only reported failure evidence does.
		["a control that is silent on the unmodified design", depthBench("PASS: depth 32").replace('if (n != 32) $fatal(1, "FAIL: in_ready depth check: accepted words expected 32 observed %0d", n);', "if (n != 32) $finish;"), true, /control gave no failure evidence/],
	])("rejects %s", async (_name, bench, changeDepth, reason) => {
		const out = await acceptance(bench, changeDepth);
		expect(out.code).not.toBe(0);
		expect(out.text).toMatch(reason);
	}, 60000);

	// UI check 2026-12-21: GPT-OSS benches that did not compile or never finished went back to the RTL worker, which
	// could not edit them. Only a fault in the bench itself is marked for the bench writer; a mismatch never is.
	it.skipIf(!hasSimulator).each([
		["a bench with a syntax error", depthBench("PASS: depth 32").replace("int n = 0;", "int n = 0\n\tint i;"), true, false, true],
		["a silent bench", "module quiet_tb; initial $finish; endmodule\n", true, false, true],
		["a known-bad implementation (depth left at 16)", depthBench("PASS: depth 32"), false, false, false],
		["an RTL syntax error under a valid bench", depthBench("PASS: depth 32"), true, true, false],
	])("marks %s as a bench fault only when the bench itself is at fault", async (_name, bench, changeDepth, breakRtl, invalid) => {
		const out = await acceptance(bench, changeDepth, breakRtl);
		expect(out.code).not.toBe(0);
		if (invalid) expect(out.text.split(/\r?\n/)[0]).toMatch(/^FAIL: BENCH INVALID: /);
		else expect(out.text).not.toContain("BENCH INVALID");
	}, 60000);

	it.skipIf(!hasSimulator)("runs a verification-only task without any editing worker or promotion", async () => {
		const root = await copyFixture();
		const runs = await mkdtemp(path.join(tmpdir(), "factory-auto-runs-"));
		dirs.push(runs);
		const before = await listFiles(root);
		const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path")!;
		vi.stubEnv(pathKey, env[pathKey]);
		try {
			const result = await prepareAutoFactory(root, "Verify sync_fifo without editing it.");
			if (!result.ok) throw new Error(result.text);
			const candidate = (await prepareFactoryCandidate(root, runs, "auto", result.workflow, false, result.files, result.inputs))!;
			const called: string[] = [];
			const run = createWorkflowRun("auto", result.workflow, "Verify sync_fifo without editing it.", {
				...candidate, exec: realExec, knownServers: ["a"], defaultServer: "a",
				runAgent: async (step) => {
					called.push(step.id);
					return { ok: true, text: "Reviewed", server: step.server, model: "scripted" };
				},
			});
			const finished = new Promise<void>((resolveDone) => run.subscribe((event) => {
				if (event.type === "state" && ["done", "failed", "stopped"].includes(event.state.status)) resolveDone();
			}));
			run.start();
			await finished;
			expect(run.state.status, run.state.log.join("\n")).toBe("done");
			expect(called).toEqual(["review"]);
			expect(run.state.verifiedCandidate?.checkStepIds).toEqual(["regression"]);
			expect(run.state.factory?.promotedWorkspace).toBeUndefined();
			expect(await factoryCandidateChanges(candidate.workspace)).toEqual([]);
			expect(await listFiles(root)).toEqual(before);
		} finally {
			vi.unstubAllEnvs();
		}
	}, 60000);

	it.skipIf(!hasSimulator).each([
		["instantiated under the top", true, 0, /BENCH_AUTO elaboration PASS/],
		["compiled but never instantiated", false, 1, /pkt_counter is not instantiated under stream_top/],
	])("checks that an added module is %s", async (_name, instantiate, code, output) => {
		const root = await copyFixture();
		const runs = await mkdtemp(path.join(tmpdir(), "factory-auto-runs-"));
		dirs.push(runs);
		const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path")!;
		vi.stubEnv(pathKey, env[pathKey]);
		try {
			const result = await prepareAutoFactory(root, addEnglish);
			if (!result.ok) throw new Error(result.text);
			const candidate = (await prepareFactoryCandidate(root, runs, "auto", result.workflow, false, result.files, result.inputs))!;
			await writeFile(path.join(candidate.workspace, "hw", "rtl", "pkt_counter.sv"), "module pkt_counter (input logic clk, rst, inc, output logic [15:0] count);\n\talways_ff @(posedge clk) count <= rst ? '0 : count + inc;\nendmodule\n");
			if (instantiate) {
				const top = path.join(candidate.workspace, "hw", "rtl", "stream_top.sv");
				await writeFile(top, (await readFile(top, "utf8")).replace("endmodule", "\tlogic [15:0] words;\n\tpkt_counter u_count (.clk(clk), .rst(rst), .inc(out_valid && out_ready), .count(words));\nendmodule"));
			}
			const { program, args } = await candidate.resolveFactoryCommand("elaboration");
			const out = await realExec(program, args, { cwd: candidate.workspace, timeoutMs: 60000 });
			expect(out.code).toBe(code);
			expect(out.stdout + out.stderr).toMatch(output);
		} finally {
			vi.unstubAllEnvs();
		}
	}, 60000);

	// REL3-G4: Icarus reachability is not Vivado integration.
	async function integrationCandidate(fixtureName: string, instantiate: boolean) {
		const dir = await mkdtemp(path.join(tmpdir(), "factory-auto-"));
		dirs.push(dir);
		const root = path.join(dir, "proj dir");
		await cp(path.resolve(import.meta.dirname, "fixtures", "projects", fixtureName), root, { recursive: true });
		const result = await prepareAutoFactory(root, addEnglish);
		if (!result.ok) throw new Error(result.text);
		const candidate = (await prepareFactoryCandidate(root, path.join(dir, "runs"), "auto", result.workflow, false, result.files, result.inputs))!;
		await writeFile(path.join(candidate.workspace, "hw", "rtl", "pkt_counter.sv"), "module pkt_counter (input logic clk, rst, inc, output logic [15:0] count);\n\talways_ff @(posedge clk) count <= rst ? '0 : count + inc;\nendmodule\n");
		if (instantiate) {
			const top = path.join(candidate.workspace, "hw", "rtl", "stream_top.sv");
			await writeFile(top, (await readFile(top, "utf8")).replace(/endmodule\s*$/, "\tlogic [15:0] words;\n\tpkt_counter u_count (.clk(clk), .rst(rst), .inc(out_valid && out_ready), .count(words));\nendmodule\n"));
		}
		const exec = async (name: string) => {
			const { program, args } = await candidate.resolveFactoryCommand(name);
			const out = await realExec(program, args, { cwd: candidate.workspace, timeoutMs: 900000 });
			return { code: out.code, text: out.stdout + out.stderr };
		};
		const integrate = () => exec("integration");
		const add = () => exec("integrate");
		return { result, candidate, integrate, add };
	}

	it.each([
		["Vivado is not installed", (dir: string) => path.join(dir, "no-vivado.bat"), /UNAVAILABLE: Vivado was not found, so hw\/rtl\/pkt_counter.sv was not added/],
		["Vivado fails", (dir: string) => { const fake = path.join(dir, "fake-vivado.cmd"); return fake; }, /Vivado did not finish the integration check: ERROR: \[Common 17-69\] fake failure/],
	])("reports the add as not integrated when %s, and leaves the .xpr unchanged", async (name, bin) => {
		const { candidate, integrate } = await integrationCandidate("fifo-nested", true);
		const tools = await mkdtemp(path.join(tmpdir(), "fake-vivado-"));
		dirs.push(tools);
		const fake = bin(tools);
		if (name === "Vivado fails") await writeFile(fake, process.platform === "win32" ? "@echo ERROR: [Common 17-69] fake failure\r\n@exit /b 1\r\n" : "#!/bin/sh\necho 'ERROR: [Common 17-69] fake failure'\nexit 1\n", { mode: 0o755 });
		const xpr = path.join(candidate.workspace, "hw", "vivado", "fifo_demo_prj", "fifo_demo_prj.xpr");
		const before = await readFile(xpr, "utf8");
		vi.stubEnv("VIVADO_BIN", fake);
		try {
			const out = await integrate();
			expect(out.code).toBe(1);
			expect(out.text).toMatch(/^FAIL: /m);
			expect(out.text).toMatch(/UNAVAILABLE|did not finish/);
			expect(out.text).not.toMatch(/BENCH_AUTO integration PASS/);
			expect(out.text).toMatch(name === "Vivado fails" ? /fake failure/ : /UNAVAILABLE/);
		} finally {
			vi.unstubAllEnvs();
		}
		expect(await readFile(xpr, "utf8")).toBe(before);
	}, 60000);

	// Live Vivado 2025.2 on a disposable copy of a project Vivado itself wrote (non-default active set, path with a space).
	// Starts the real Vivado, so only with RUN_SLOW_TESTS=1.
	describe.skipIf(process.env.RUN_SLOW_TESTS !== "1" || !findVivado())("with the installed Vivado", () => {
		it.each([
			["instantiated", true, 0, /BENCH_AUTO integration PASS \(hw\/rtl\/pkt_counter.sv in the active design source set of hw\/vivado\/demo_prj\/demo_prj.xpr; pkt_counter under stream_top in Vivado\)/],
			["added but never instantiated", false, 1, /pkt_counter is not instantiated under stream_top in Vivado's elaborated design/],
		])("adds the file to the active set and checks it after reopening (%s)", async (_name, instantiate, code, output) => {
			const { candidate, integrate, add } = await integrationCandidate("fifo-active-srcset", instantiate);
			const projectDir = path.join(candidate.workspace, "hw", "vivado", "demo_prj");
			const xprFile = path.join(projectDir, "demo_prj.xpr");
			const omitted = await readFile(xprFile, "utf8");
			const first = await add();
			expect(first.code, first.text).toBe(0);
			expect(first.text).toMatch(/^AB_ADDED .*pkt_counter\.sv$/m);
			const added = await readFile(xprFile, "utf8");
			expect(added).not.toBe(omitted);
			// A repair round runs the step again: the file is already a member and the .xpr does not change.
			const again = await add();
			expect(again.code, again.text).toBe(0);
			expect(again.text).toMatch(/^AB_PRESENT .*pkt_counter\.sv$/m);
			expect(await readFile(xprFile, "utf8")).toBe(added);
			const out = await integrate();
			// The read-only check leaves the .xpr as the add step wrote it.
			expect(await readFile(xprFile, "utf8")).toBe(added);
			expect(out.text).toMatch(output);
			expect(out.code).toBe(code);
			expect(out.text).toMatch(/^AB_FILESET rtl_main$/m);
			// Only the .xpr changes next to the project; Vivado's caches and state are removed again.
			expect(await readdir(projectDir)).toEqual(["demo_prj.xpr"]);
			const xpr = await readFile(path.join(projectDir, "demo_prj.xpr"), "utf8");
			const rtlMain = xpr.slice(xpr.indexOf('<FileSet Name="rtl_main"'), xpr.indexOf("</FileSet>", xpr.indexOf('<FileSet Name="rtl_main"')));
			expect(rtlMain).toContain("pkt_counter.sv");
			const sources1 = xpr.slice(xpr.indexOf('<FileSet Name="sources_1"'), xpr.indexOf("</FileSet>", xpr.indexOf('<FileSet Name="sources_1"')));
			expect(sources1).not.toContain("pkt_counter.sv");
			// The project's own absolute path is kept as it was, not rewritten to the candidate copy.
			expect(xpr).toContain('Path="C:/work/demo/hw/vivado/demo_prj/demo_prj.xpr"');
			expect(xpr).not.toContain(candidate.workspace.replace(/\\/g, "/"));
			await expect(factoryCandidateChanges(candidate.workspace).then((changes) => changes.map((c) => c.path).sort())).resolves.toEqual(expect.arrayContaining(["hw/rtl/pkt_counter.sv", "hw/vivado/demo_prj/demo_prj.xpr"]));
		}, 900000);
	});

	it.skipIf(!hasSimulator)("accepts a bench that checks the change and fails on the unmodified design", async () => {
		const out = await acceptance(depthBench("PASS: depth 32"), true);
		expect(out.text).toMatch(/BENCH_AUTO acceptance PASS/);
		expect(out.text).toMatch(/control: the bench fails on the unmodified design/);
		expect(out.code).toBe(0);
	}, 60000);

	// REL3-C1: the debug route proves the reported failure on the unmodified design before any RTL edit.
	const debugRequest = "Debug stream_top: it accepts only 16 words before in_ready drops, but it must accept 32. Fix it.";
	it.skipIf(!hasSimulator).each([
		["a reproducer that passes on the unmodified design", depthBench("PASS: depth 32").replace("n != 32", "n != 16"), false, /reproducer passes on the unmodified design/],
		["a broken reproducer", "module broken_tb; initial begin undefined_task(); end endmodule\n", false, /could not show the reported problem \(invalid/],
		// REL3-A6 live: qwen3:8b wrote a reproducer with no instance of the design; its $fatal("...") calls made Icarus
		// print "ERROR: ... $fatal's finish number must be numeric" at load, which was taken as the bench failing.
		["a reproducer with no instance of the design", "module no_dut_tb; logic full; initial begin if (full) $fatal(\"FAIL: full early\"); if (!full) $fatal(\"FAIL: full late\"); #10 $finish; end endmodule\n", false, /could not show the reported problem \(invalid: the bench does not instantiate stream_top/],
		["a reproducer whose $fatal has no finish number", depthBench("PASS: depth 32").replace(`if (n != 32) $fatal(1, "FAIL: in_ready depth check: accepted words expected 32 observed %0d", n);`, `if (n != 32 && n > 1000) $fatal("FAIL: depth %0d", n);`), false, /could not show the reported problem \(invalid: Icarus rejected a system task call/],
		["a reproducer that shows the reported failure", depthBench("PASS: depth 32"), true, /reproduced: the bench fails on the unmodified design/],
	])("checks %s before the first RTL edit", async (_name, bench, repairs, output) => {
		const root = await copyFixture();
		// These cases check a worker-written whole bench. Since s2-1 the harness writes the bench for stream_top itself
		// (its clock reaches sync_fifo's rising-edge process), so an empty falling-edge block, which changes no behavior,
		// keeps this copy on the whole-bench route, as for any design the scaffold declines.
		const top = path.join(root, "hw", "rtl", "stream_top.sv");
		await writeFile(top, (await readFile(top, "utf8")).replace(/endmodule\s*$/, "\talways @(negedge clk) begin end\nendmodule\n"));
		const runs = await mkdtemp(path.join(tmpdir(), "factory-auto-runs-"));
		dirs.push(runs);
		const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path")!;
		vi.stubEnv(pathKey, env[pathKey]);
		try {
			const result = await prepareAutoFactory(root, debugRequest);
			if (!result.ok) throw new Error(result.text);
			expect(result.workflow.steps.map((s) => s.id)).toEqual(["baseline", "testbench", "reproduce", "implement", "regression", "acceptance", "review"]);
			const candidate = (await prepareFactoryCandidate(root, runs, "auto", result.workflow, false, result.files, result.inputs))!;
			const called: string[] = [];
			const tasks: string[] = [];
			const run = createWorkflowRun("auto", result.workflow, debugRequest, {
				...candidate, exec: realExec, knownServers: ["a"], defaultServer: "a",
				runAgent: async (step, task) => {
					called.push(step.id);
					tasks.push(task);
					if (step.id === "testbench") {
						await mkdir(path.join(candidate.workspace, "factory", "tests"), { recursive: true });
						await writeFile(path.join(candidate.workspace, "factory", "tests", "acceptance_tb.sv"), bench);
					}
					if (step.id === "implement") {
						const top = path.join(candidate.workspace, "hw", "rtl", "stream_top.sv");
						await writeFile(top, (await readFile(top, "utf8")).replace(".DEPTH(16)", ".DEPTH(32)"));
					}
					return { ok: true, text: "Done", server: step.server, model: "scripted" };
				},
			});
			const finished = new Promise<void>((resolveDone) => run.subscribe((event) => {
				if (event.type === "state" && ["done", "failed", "stopped"].includes(event.state.status)) resolveDone();
			}));
			run.start();
			await finished;
			const reproduce = run.state.steps.find((step) => step.stepId === "reproduce")!;
			expect(reproduce.text).toMatch(output);
			if (repairs) {
				expect(run.state.status, run.state.log.join("\n")).toBe("done");
				expect(called.slice(0, 2)).toEqual(["testbench", "implement"]);
				// REL3-A6: the implementer sees the current small editable files, read by the harness, and is never left to guess ports.
				const implementTask = tasks[called.indexOf("implement")]!;
				const top = await readFile(path.join(root, "hw", "rtl", "stream_top.sv"), "utf8");
				expect(implementTask).toContain("Current contents of hw/rtl/stream_top.sv");
				expect(implementTask).toContain(top.split(/\r?\n/).find((line) => /\.DEPTH\(16\)/.test(line))!.trim());
				expect(run.state.verifiedCandidate?.checkStepIds).toEqual(expect.arrayContaining(["acceptance", "regression"]));
			} else {
				expect(run.state.status).toBe("failed");
				// REL3-A6: the independent bench writer gets one more round with the reason; no RTL edit ever starts.
				expect(called).toEqual(["testbench", "testbench"]);
				expect(tasks[1]).toContain("Confirm the reported failure on the unmodified design");
				expect(tasks[1]).toMatch(output);
				expect(await factoryCandidateChanges(candidate.workspace)).toEqual([expect.objectContaining({ path: "factory/tests/acceptance_tb.sv" })]);
			}
		} finally {
			vi.unstubAllEnvs();
		}
	}, 120000);

	// REL3-A6 live finding: a repair that made the project bench hang came back as "infrastructure problem, not a design
	// fault" (vvp killed with ETIMEDOUT), so the implementer abandoned its edit. A bench that never finishes is a timeout.
	it.skipIf(!hasSimulator)("reports a bench that never finishes as a timeout of the design, not an infrastructure problem", async () => {
		const dir = await mkdtemp(path.join(tmpdir(), "factory-auto-hang-"));
		dirs.push(dir);
		await mkdir(path.join(dir, "checks"), { recursive: true });
		await writeFile(path.join(dir, "dut.sv"), "module dut(input logic clk, output logic ready); assign ready = 1'b0; endmodule\n");
		await writeFile(path.join(dir, "tb.sv"), "module tb; logic clk = 0, ready; dut u (.clk(clk), .ready(ready)); always #1 clk = ~clk; initial begin wait (ready); $display(\"PASS\"); $finish; end endmodule\n");
		await writeFile(path.join(dir, "checks", "bench-auto.json"), JSON.stringify({ simulator: "icarus", design: ["dut.sv"], include: [], original: {}, checks: { regression: { top: "tb", files: ["tb.sv"], seconds: 2 } } }));
		await writeFile(path.join(dir, "driver.mjs"), (await import("../src/factory/auto-driver.ts")).AUTO_DRIVER_SOURCE);
		const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path")!;
		vi.stubEnv(pathKey, env[pathKey]);
		const out = await realExec(process.execPath, ["driver.mjs", "regression"], { cwd: dir, timeoutMs: 60000 }).finally(() => vi.unstubAllEnvs());
		const text = out.stdout + out.stderr;
		expect(out.code).not.toBe(0);
		expect(text).toMatch(/did not reach \$finish within 2 s/);
		const { classifyCommandFailure } = await import("../src/command-failure.ts");
		expect(classifyCommandFailure({ lines: text.split(/\r?\n/).filter(Boolean) }).kind).toBe("timeout");
	}, 60000);

	// REL3-A6 l-oss17: the debug route's baseline passed tb_stream_top on the unmodified design, but its time was kept under
	// the check name "baseline". Regression never passed, so each stalled repair ran the configured 300 s (900 of 1,152 s).
	it.skipIf(!hasSimulator)("bounds regression by the same bench's passing time at the debug baseline", async () => {
		const dir = await mkdtemp(path.join(tmpdir(), "factory-auto-adaptive-base-"));
		dirs.push(dir);
		await mkdir(path.join(dir, "checks"), { recursive: true });
		const dut = (never: boolean) => `module dut(input logic clk, output logic ready); int n = 0; always @(posedge clk) n <= n + 1; assign ready = ${never ? "1'b0" : "n >= 10"}; endmodule\n`;
		await writeFile(path.join(dir, "tb.sv"), "module tb; logic clk = 0, ready; dut u (.clk(clk), .ready(ready)); always #1 clk = ~clk; initial begin wait (ready); $display(\"PASS\"); $finish; end endmodule\n");
		const regression = { top: "tb", files: ["tb.sv"], seconds: 40, adaptive: { floorSeconds: 2, multiplier: 20 } };
		await writeFile(path.join(dir, "checks", "bench-auto.json"), JSON.stringify({ simulator: "icarus", design: ["dut.sv"], include: [], original: {}, checks: { regression, baseline: { ...regression, baseline: true } } }));
		await writeFile(path.join(dir, "driver.mjs"), (await import("../src/factory/auto-driver.ts")).AUTO_DRIVER_SOURCE);
		const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path")!;
		vi.stubEnv(pathKey, env[pathKey]);
		const run = async (check: string) => {
			const t0 = Date.now();
			const out = await realExec(process.execPath, ["driver.mjs", check], { cwd: dir, timeoutMs: 90000 });
			return { code: out.code, text: out.stdout + out.stderr, seconds: (Date.now() - t0) / 1000 };
		};
		try {
			await writeFile(path.join(dir, "dut.sv"), dut(false));
			expect((await run("baseline")).code).toBe(0);
			await writeFile(path.join(dir, "dut.sv"), dut(true));
			const stalled = await run("regression");
			expect(stalled.code).not.toBe(0);
			expect(stalled.text).toMatch(/did not reach \$finish within 2 s \(adaptive: .*baseline/);
			expect(stalled.seconds).toBeLessThan(20);
		} finally {
			vi.unstubAllEnvs();
		}
	}, 120000);
	// REL3-A6 step 4: p-q16 spent the full 300 s on a hung regression whose baseline took 0.74 s.
	it.skipIf(!hasSimulator)("bounds a repeated regression by its measured baseline, keeps healthy slow runs and the configured bound without a baseline", async () => {
		const dir = await mkdtemp(path.join(tmpdir(), "factory-auto-adaptive-"));
		dirs.push(dir);
		await mkdir(path.join(dir, "checks"), { recursive: true });
		const dut = (cycles: number | "never") => `module dut(input logic clk, output logic ready); int n = 0; always @(posedge clk) n <= n + 1; assign ready = ${cycles === "never" ? "1'b0" : `n >= ${cycles}`}; endmodule\n`;
		const bench = "module tb; logic clk = 0, ready; dut u (.clk(clk), .ready(ready)); always #1 clk = ~clk; initial begin wait (ready); $display(\"PASS\"); $finish; end endmodule\n";
		await writeFile(path.join(dir, "tb.sv"), bench);
		const config = (seconds: number) => JSON.stringify({ simulator: "icarus", design: ["dut.sv"], include: [], original: {}, checks: { regression: { top: "tb", files: ["tb.sv"], seconds, adaptive: { floorSeconds: 2, multiplier: 20 } } } });
		await writeFile(path.join(dir, "checks", "bench-auto.json"), config(40));
		await writeFile(path.join(dir, "driver.mjs"), (await import("../src/factory/auto-driver.ts")).AUTO_DRIVER_SOURCE);
		const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path")!;
		vi.stubEnv(pathKey, env[pathKey]);
		const regression = async () => {
			const t0 = Date.now();
			const out = await realExec(process.execPath, ["driver.mjs", "regression"], { cwd: dir, timeoutMs: 90000 });
			return { code: out.code, text: out.stdout + out.stderr, seconds: (Date.now() - t0) / 1000 };
		};
		try {
			// Baseline on the original design: fast, passes and is recorded.
			await writeFile(path.join(dir, "dut.sv"), dut(10));
			expect((await regression()).code).toBe(0);
			// A healthy but slower design still completes inside the adaptive bound.
			await writeFile(path.join(dir, "dut.sv"), dut(2000));
			expect((await regression()).code).toBe(0);
			// A stalled design stops at the adaptive bound (floor 2 s), far below the configured 40 s.
			await writeFile(path.join(dir, "dut.sv"), dut("never"));
			const stalled = await regression();
			expect(stalled.code).not.toBe(0);
			expect(stalled.text).toMatch(/did not reach \$finish within 2 s \(adaptive: .*baseline/);
			expect(stalled.seconds).toBeLessThan(20);
			// A changed bench has no comparable baseline, so the configured bound applies.
			await writeFile(path.join(dir, "tb.sv"), bench.replace("PASS", "PASS ok"));
			await writeFile(path.join(dir, "checks", "bench-auto.json"), config(4));
			const unmeasured = await regression();
			expect(unmeasured.text).toMatch(/did not reach \$finish within 4 s:/);
		} finally {
			vi.unstubAllEnvs();
		}
	}, 120000);

	async function acceptance(bench: string, changeDepth: boolean, breakRtl = false) {
		const root = await copyFixture();
		const runs = await mkdtemp(path.join(tmpdir(), "factory-auto-runs-"));
		dirs.push(runs);
		const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path")!;
		vi.stubEnv(pathKey, env[pathKey]);
		try {
			const result = await prepareAutoFactory(root, english);
			if (!result.ok) throw new Error(result.text);
			const candidate = (await prepareFactoryCandidate(root, runs, "auto", result.workflow, false, result.files, result.inputs))!;
			if (changeDepth) {
				const top = path.join(candidate.workspace, "hw", "rtl", "stream_top.sv");
				await writeFile(top, (await readFile(top, "utf8")).replace(".DEPTH(16)", ".DEPTH(32)"));
			}
			if (breakRtl) {
				const top = path.join(candidate.workspace, "hw", "rtl", "stream_top.sv");
				await writeFile(top, (await readFile(top, "utf8")).replace("endmodule", "\tassign = ;\nendmodule"));
			}
			await mkdir(path.join(candidate.workspace, "factory", "tests"), { recursive: true });
			await writeFile(path.join(candidate.workspace, "factory", "tests", "acceptance_tb.sv"), bench);
			const { program, args } = await candidate.resolveFactoryCommand("acceptance");
			const out = await realExec(program, args, { cwd: candidate.workspace, timeoutMs: 60000 });
			return { code: out.code, text: out.stdout + out.stderr };
		} finally {
			vi.unstubAllEnvs();
		}
	}
});

// REL3-B1: the simulation set, instance and editable scope are resolved before anything runs, never by file order.
describe("target selection", () => {
	const xprRel = "hw/vivado/fifo_demo_prj/fifo_demo_prj.xpr";
	const simSet = (name: string, top: string, bench: string) => `    <FileSet Name="${name}" Type="SimulationSrcs" RelSrcDir="$PSRCDIR/${name}">
      <File Path="$PPRDIR/../../tb/${bench}">
        <FileInfo>
          <Attr Name="UsedIn" Val="simulation"/>
        </FileInfo>
      </File>
      <Config>
        <Option Name="TopModule" Val="${top}"/>
      </Config>
    </FileSet>
`;
	async function twoSimSets(otherFirst: boolean, active: string | undefined): Promise<string> {
		const root = await copyFixture();
		await writeFile(path.join(root, "hw", "tb", "tb_fifo_only.sv"), "module tb_fifo_only; sync_fifo #(.WIDTH(8), .DEPTH(16)) dut (); initial begin $display(\"PASS\"); $finish; end endmodule\n");
		const file = path.join(root, xprRel);
		let xml = await readFile(file, "utf8");
		const sim1 = xml.slice(xml.indexOf('    <FileSet Name="sim_1"'), xml.indexOf("  </FileSets>"));
		const both = otherFirst ? simSet("sim_2", "tb_fifo_only", "tb_fifo_only.sv") + sim1 : sim1 + simSet("sim_2", "tb_fifo_only", "tb_fifo_only.sv");
		xml = xml.replace(sim1, both);
		xml = active ? xml.replace('Val="sim_1"/>', `Val="${active}"/>`) : xml.replace(/\s*<Option Name="ActiveSimSet"[^>]*\/>/, "");
		await writeFile(file, xml);
		return root;
	}
	it.each([true, false])("uses the active simulation set whatever the file order (other set first: %s)", async (otherFirst) => {
		const result = await prepareAutoFactory(await twoSimSets(otherFirst, "sim_2"), "Verify sync_fifo without editing it.");
		expect(result.ok, result.ok ? "" : result.text).toBe(true);
		if (!result.ok) return;
		expect(JSON.parse(result.files["checks/bench-auto.json"]!).checks.regression.top).toBe("tb_fifo_only");
	});
	it.each([
		[true, "Verify sync_fifo without editing it."],
		[false, "Verify sync_fifo without editing it."],
		[true, "sync_fifo を編集せずに検証してください。"],
	])("asks which simulation set when none is recorded as active (other set first: %s) %j", async (otherFirst, request) => {
		const result = await prepareAutoFactory(await twoSimSets(otherFirst, undefined), request);
		expect(result).toMatchObject({ ok: false, reason: "ambiguous-simulation", candidates: ["sim_1", "sim_2"] });
	});

	async function twoInstances(): Promise<string> {
		const root = await copyFixture();
		const top = path.join(root, "hw", "rtl", "stream_top.sv");
		await writeFile(top, (await readFile(top, "utf8")).replace("endmodule", "\tsync_fifo #(.WIDTH(8), .DEPTH(8)) u_fifo_b (\n\t\t.clk(clk), .rst(rst), .wr_en(1'b0), .wr_data(8'd0), .rd_en(1'b0), .rd_data(), .full(), .empty()\n\t);\nendmodule"));
		return root;
	}
	it.each([
		"Change the sync_fifo depth to 32.",
		"sync_fifo の深さを 32 に変更してください。",
	])("asks which instance when the request does not say: %j", async (request) => {
		const result = await prepareAutoFactory(await twoInstances(), request);
		expect(result).toMatchObject({ ok: false, reason: "ambiguous-instance", candidates: ["stream_top.u_fifo", "stream_top.u_fifo_b"] });
		if (!result.ok) expect(result.text).toMatch(/DEPTH=16.*\n.*DEPTH=8/);
	});
	it.each([
		"Change the depth of sync_fifo instance u_fifo_b to 32.",
		"Change the depth of u_fifo_b to 32.",
		"u_fifo_b の深さを 32 に変更してください。",
	])("limits an instance change to its override: %j", async (request) => {
		const result = await prepareAutoFactory(await twoInstances(), request);
		expect(result.ok, result.ok ? "" : result.text).toBe(true);
		if (!result.ok) return;
		expect(result.plan.target).toMatchObject({ module: "sync_fifo", instances: [{ parent: "stream_top", name: "u_fifo_b", params: { WIDTH: "8", DEPTH: "8" } }] });
		expect(result.plan.editable).toEqual(["hw/rtl/stream_top.sv"]);
		const text = describeAutoFactoryPlan(result.plan);
		expect(text).toContain("instances stream_top.u_fifo_b (DEPTH=8, WIDTH=8)");
		expect(text).toMatch(/Limit: Only the override of stream_top\.u_fifo_b may change\. sync_fifo and stream_top\.u_fifo keep their values\./);
	});
	it("changes the shared definition only when the request says every instance, and names the impact", async () => {
		const result = await prepareAutoFactory(await twoInstances(), "Change the depth of every sync_fifo instance to 32.");
		expect(result.ok, result.ok ? "" : result.text).toBe(true);
		if (!result.ok) return;
		expect(result.plan.editable.sort()).toEqual(["hw/rtl/stream_top.sv", "hw/rtl/sync_fifo.sv"]);
		expect(describeAutoFactoryPlan(result.plan)).toMatch(/Limit: Changing sync_fifo affects every instance: stream_top\.u_fifo, stream_top\.u_fifo_b\./);
	});
});

// REL3-H3: a retry, a continuation and a new request stay distinct.
describe("retry and continuation requests", () => {
	it.each(["Retry", "Retry the failed step.", "try again", "Rerun the failed check", "再試行", "失敗したステップを再試行してください。", "リトライして"])("treats %j as a retry", (text) => {
		expect(retryOf(text)).toBe(true);
		expect(continuationOf(text)).toBe(false);
	});
	it.each(["Retry with depth 64.", "Why did the retry fail?", "Change the FIFO depth to 32 and retry the checks.", "再試行の回数を3にして", "Continue."])("does not treat %j as a retry", (text) => {
		expect(retryOf(text)).toBe(false);
	});
});

// REL3-H lint: a lint-only request schedules exactly one harness lint step: no worker, bench, simulation, synthesis or apply.
describe("lint-only factory tasks", () => {
	it.each([
		["English", "Run lint and simulation only on sync_fifo. Do not edit."],
		["Japanese", "sync_fifo のリントとシミュレーションのみ実行してください。変更はしないでください。"],
	])("runs lint before the selected simulation and nothing else (%s)", async (_locale, request) => {
		const root = await copyFixture();
		const result = await prepareAutoFactory(root, request);
		expect(result.ok, result.ok ? "" : result.text).toBe(true);
		if (!result.ok) return;
		expect(result.workflow.steps.map((s) => s.id)).toEqual(["lint", "regression"]);
		expect(result.plan.checks.map((c) => c.id)).toEqual(["lint", "regression"]);
		expect(result.plan.editable).toEqual([]);
		expect(result.workflow.factory?.promote).toBe(false);
		expect(result.files["checks/bench-auto.json"]).toContain("tb_stream_top");
		expect(describeAutoFactoryPlan(result.plan)).not.toContain("nothing is compiled, simulated");
	});
	it.each([
		["English", "Lint sync_fifo only. Do not edit."],
		["Japanese", "sync_fifo の lint のみ実行してください。変更はしないでください。"],
	])("plans only the lint step (%s)", async (_locale, request) => {
		const root = await copyFixture();
		const result = await prepareAutoFactory(root, request);
		expect(result.ok, result.ok ? "" : result.text).toBe(true);
		if (!result.ok) return;
		expect(result.plan.operation).toBe("verify");
		expect(result.plan.editable).toEqual([]);
		expect(result.plan.checks.map((c) => c.id)).toEqual(["lint"]);
		expect(result.workflow.steps.map((s) => [s.id, s.type])).toEqual([["lint", "command"]]);
		expect((result.workflow.steps[0] as { command?: string[] }).command).toEqual(["rtl-lint-check"]);
		expect(result.workflow.vars.lintFiles?.split(" ")).toContain(result.plan.target.file);
		expect(result.workflow.factory?.promote).toBe(false);
		expect(describeAutoFactoryPlan(result.plan)).toMatch(/Lint only/);
	});
	it("keeps lint questions and lint repairs out of the lint-only route", () => {
		expect(operationOf("What does lint check?")).toBe("read-only");
		expect(operationOf("Fix the lint errors in sync_fifo.")).toBe("modify");
		expect(operationOf("Lint sync_fifo only.")).toBe("verify");
	});
	it("refuses a stopping point a lint-only task cannot reach", async () => {
		const root = await copyFixture();
		const result = await prepareAutoFactory(root, "Lint sync_fifo only and stop after simulation.");
		expect(result).toMatchObject({ ok: false, reason: "contradictory-stop" });
	});
});

// REL3-H4: a Vivado stage in the request runs the project's own runs on the candidate copy, and nothing beyond it.
describe("Vivado stages in factory tasks", () => {
	const ids = (steps: { id: string }[]) => steps.map((s) => s.id);
	it.each([
		["English", "Change the FIFO depth to 32 and run synthesis."],
		["Japanese", "sync_fifo の深さを 32 に変更して、論理合成まで実行してください。"],
	])("builds the changed design after its checks pass (%s)", async (_locale, request) => {
		const root = await copyFixture();
		const result = await prepareAutoFactory(root, request);
		expect(result.ok, result.ok ? "" : result.text).toBe(true);
		if (!result.ok) return;
		expect(result.plan.operation).toBe("modify");
		expect(ids(result.workflow.steps).slice(-3)).toEqual(["acceptance", "build", "review"]);
		expect(result.files["checks/bench-auto-build.tcl"]).toContain("current_run -synthesis");
		expect(JSON.parse(result.files["checks/bench-auto.json"]!).checks.build.build).toMatchObject({ stage: "synth", xpr: result.plan.xpr });
		expect(JSON.parse(result.files["project.json"]!).commands.build).toBe("node checks/bench-auto-sim.mjs build");
		expect(result.plan.limitations.join("\n")).toMatch(/Implementation and timing are not run/);
	});
	it.each([
		["Run synthesis on sync_fifo only. Do not edit.", "synth", ["build", "review"]],
		["sync_fifo の論理合成だけ実行してください。変更はしないでください。", "synth", ["build", "review"]],
		["Generate the bitstream for stream_top. Do not edit.", "bitstream", ["build", "timing", "review"]],
	] as const)("runs only the requested stage for %j", async (request, stage, steps) => {
		const root = await copyFixture();
		const result = await prepareAutoFactory(root, request);
		expect(result.ok, result.ok ? "" : result.text).toBe(true);
		if (!result.ok) return;
		expect(result.plan.operation).toBe("verify");
		expect(ids(result.workflow.steps)).toEqual(steps);
		expect(JSON.parse(result.files["checks/bench-auto.json"]!).checks.build.build.stage).toBe(stage);
		expect(result.workflow.steps.find((s) => s.id === "timing")).toEqual(stage === "synth" ? undefined : expect.objectContaining({ command: ["factory-timing-check"] }));
	});
	it("recognizes stages without mistaking an implement request for implementation", () => {
		expect(vivadoStageOf("Implement a counter in stream_top.")).toBeUndefined();
		expect(vivadoStageOf("Run place and route.")).toBe("impl");
		expect(vivadoStageOf("ビットストリームを生成してください。")).toBe("bitstream");
		expect(operationOf("Why does synthesis fail?")).toBe("read-only");
	});

	// Instrumented fake Vivado: the request decides the only stage argument it receives.
	it.each([
		["Vivado is not installed", false],
		["a fake Vivado records its arguments", true],
		["Vivado stops with a Tcl error", "tcl-error"],
	] as const)("runs the build check only as requested when %s, and restores the project folder", async (_name, fakeInstalled) => {
		const root = await copyFixture();
		const result = await prepareAutoFactory(root, "Run synthesis on sync_fifo only. Do not edit.");
		if (!result.ok) throw new Error(result.text);
		const runs = await mkdtemp(path.join(tmpdir(), "factory-build-runs-"));
		dirs.push(runs);
		const candidate = (await prepareFactoryCandidate(root, runs, "build", result.workflow, false, result.files, result.inputs))!;
		const tools = await mkdtemp(path.join(tmpdir(), "fake-vivado-"));
		dirs.push(tools);
		const log = path.join(tools, "calls.txt");
		const fake = path.join(tools, process.platform === "win32" ? "fake-vivado.cmd" : "fake-vivado");
		// The live failure seen on a hand-written .xpr: a Tcl error with no ERROR: prefix must still reach the report.
		if (fakeInstalled === "tcl-error") await writeFile(fake, process.platform === "win32"
			? "@echo Unknown exception\r\n@echo     while executing\r\n@echo \"open_project $xpr\"\r\n@exit /b 1\r\n"
			: "#!/bin/sh\necho 'Unknown exception'\necho '    while executing'\necho '\"open_project $xpr\"'\nexit 1\n", { mode: 0o755 });
		else if (fakeInstalled) await writeFile(fake, process.platform === "win32"
			? `@echo %*>>"${log}"\r\n@echo AB_RUN synth synth_1\r\n@echo AB_STAGE synth ok\r\n@echo AB_DONE\r\n@exit /b 0\r\n`
			: `#!/bin/sh\necho "$*" >> "${log}"\necho AB_RUN synth synth_1\necho AB_STAGE synth ok\necho AB_DONE\n`, { mode: 0o755 });
		const projectDir = path.join(candidate.workspace, path.dirname(result.plan.xpr));
		const before = await readdir(projectDir);
		vi.stubEnv("VIVADO_BIN", fakeInstalled ? fake : path.join(tools, "no-vivado.bat"));
		try {
			const { program, args } = await candidate.resolveFactoryCommand("build");
			const out = await realExec(program, args, { cwd: candidate.workspace, timeoutMs: 60000 });
			const text = out.stdout + out.stderr;
			if (fakeInstalled === "tcl-error") {
				expect(out.code).toBe(1);
				expect(text).toMatch(/FAIL: Vivado synth did not complete/);
				expect(text).toMatch(/Vivado output ends with:[\s\S]*Unknown exception[\s\S]*open_project/);
			} else if (fakeInstalled) {
				expect(out.code, text).toBe(0);
				expect(text).toMatch(/BENCH_AUTO build PASS \(synth completed by Vivado/);
				const calls = (await readFile(log, "utf8")).trim().split(/\r?\n/);
				expect(calls).toHaveLength(1);
				expect(calls[0]).toMatch(/-tclargs synth\b/);
				expect(calls[0]).not.toMatch(/\b(?:impl|bitstream)\b/);
			} else {
				expect(out.code).toBe(1);
				expect(text).toMatch(/UNAVAILABLE: Vivado was not found, so synth did not run/);
			}
		} finally {
			vi.unstubAllEnvs();
		}
		expect(await readdir(projectDir)).toEqual(before);
	}, 60000);
});

// REL3-H lint: Vivado lint needs the project to be reproducible on a copy; an explicitly named file-level engine does not.
describe("lint engine selection for projects with IP", () => {
	it("refuses Vivado lint for a project with IP and offers a named alternative, which then runs without Icarus limits", async () => {
		const root = path.resolve(import.meta.dirname, "fixtures", "projects", "xpr-demo");
		const auto = await prepareAutoFactory(root, "Lint the design only. Do not edit.");
		expect(auto).toMatchObject({ ok: false, reason: "unsupported" });
		expect(auto.ok ? "" : auto.text).toMatch(/uses IP or block designs[\s\S]*Verilator or the built-in text checks/);
		const named = await prepareAutoFactory(root, "Lint the design with Verilator only. Do not edit.");
		expect(named.ok, named.ok ? "" : named.text).toBe(true);
		if (!named.ok) return;
		expect(named.workflow.vars).toMatchObject({ lintChecks: "verilator", lintTop: "top" });
		expect(named.workflow.steps.map((s) => s.id)).toEqual(["lint"]);
	});
	it("defaults to Vivado for a plain project and records the engine, project and top it approved", async () => {
		const root = await copyFixture();
		const result = await prepareAutoFactory(root, "Lint sync_fifo only. Do not edit.");
		if (!result.ok) throw new Error(result.text);
		expect(result.workflow.vars).toMatchObject({ lintChecks: "vivado", lintXpr: result.plan.xpr, lintTop: "sync_fifo" });
		expect(describeAutoFactoryPlan(result.plan)).toMatch(/Native Vivado RTL lint \(synth_design -lint\) of sync_fifo/);
	});
});

// REL3-H1 stage exclusions: an exclusion binds the plan, the approved config and the build itself.
describe("stage exclusions", () => {
	const ids = (steps: { id: string }[]) => steps.map((s) => s.id);
	it.each([
		["Run synthesis on stream_top, no bitstream.", { stage: "synth", excluded: ["bitstream"] }],
		["論理合成のみ。ビットストリームは生成しないで。", { stage: "synth", excluded: ["bitstream"] }],
		["Run through implementation on stream_top without generating a bitstream.", { stage: "impl", excluded: ["bitstream"] }],
		["配置配線まで。ビットストリームは不要。", { stage: "impl", excluded: ["bitstream"] }],
		["ビットストリームを生成せずに配置配線まで実行して。", { stage: "impl", excluded: ["bitstream"] }],
		["Run synthesis on stream_top and ask before implementation.", { stage: "synth", excluded: ["impl"] }],
		["Edit the RTL. Do not run any simulation.", { excluded: ["simulation"] }],
		["Lint only. Do not synthesize.", { excluded: ["synth"] }],
		["Do not generate a bitstream.", { excluded: ["bitstream"] }],
		// Positive controls and boundaries that are not exclusions.
		["Generate the bitstream for stream_top. Do not edit.", { stage: "bitstream", excluded: [] }],
		["Don't touch the RTL and run synthesis on stream_top.", { stage: "synth", excluded: [] }],
		["Change the FIFO depth to 32, then stop before the simulation.", { excluded: [] }],
		['Run synthesis. The doc says "no bitstream" somewhere.', { stage: "synth", excluded: [] }],
	] as const)("resolves %j", (request, expected) => {
		expect(stageScopeOf(request)).toEqual(expected);
	});
	it("never relaxes an exclusion to satisfy a stage that needs it", () => {
		expect(stageScopeOf("Generate a bitstream for stream_top but skip implementation.").conflict).toMatch(/Bitstream generation needs implementation/);
		expect(stageScopeOf("Run synthesis. Do not synthesize.").conflict).toMatch(/both asks for and rules out synthesis/);
		expect(vivadoStageOf("Do not generate a bitstream.")).toBeUndefined();
	});
	it.each([
		["Run synthesis on stream_top, no bitstream.", "synth", ["bitstream"], ["build", "review"]],
		["stream_top の論理合成のみ。ビットストリームは生成しないで。", "synth", ["bitstream"], ["build", "review"]],
		["Run through implementation on stream_top without generating a bitstream.", "impl", ["bitstream"], ["build", "timing", "review"]],
		["Run synthesis on stream_top and ask before implementation.", "synth", ["impl"], ["build", "review"]],
	] as const)("plans only the permitted stage and records the exclusion for %j", async (request, stage, excluded, steps) => {
		const root = await copyFixture();
		const result = await prepareAutoFactory(root, request);
		if (!result.ok) throw new Error(result.text);
		expect(ids(result.workflow.steps)).toEqual(steps);
		expect(JSON.parse(result.files["checks/bench-auto.json"]!).checks.build.build).toMatchObject({ stage, excluded });
		expect(describeAutoFactoryPlan(result.plan)).toMatch(/Ruled out by the request: /);
	});
	// REL3-A6 bitstream milestone: given only "build: PASS", the reviewer wrote that the build check "does not run synthesis
	// or place-and-route". The review is told what each check does, as the plan card shows it.
	it.each([
		["Run synthesis and implementation and generate the bitstream for stream_top. Do not modify any files."],
		["stream_top のビットストリームを生成して。ファイルは変更しないで。"],
	])("tells the review what each check does for %j", async (request) => {
		const result = await prepareAutoFactory(await copyFixture(), request);
		if (!result.ok) throw new Error(result.text);
		const review = result.workflow.steps.find((s) => s.id === "review") as AgentStep;
		expect(review.task).toContain("What each check does:\n- build: Vivado synthesis, implementation and the bitstream with the project's own active runs");
		expect(review.task).toContain("- timing: Setup and hold slack from the routed design's timing summary of this build.");
	});
	it.each([
		["Do not generate a bitstream.", "unclear", /only rules out bitstream generation/],
		["Generate a bitstream for stream_top but skip implementation.", "contradictory-stop", /needs implementation, which the request rules out/],
		["Add an almost_full output to sync_fifo. Do not run any simulation.", "contradictory-stop", /checks every change by simulation[\s\S]*nothing was edited/],
		["Check sync_fifo with its bench. Do not edit. Do not run any simulation.", "contradictory-stop", /rules out simulation/],
	] as const)("starts nothing for %j", async (request, reason, text) => {
		const result = await prepareAutoFactory(await copyFixture(), request);
		expect(result).toMatchObject({ ok: false, reason });
		expect(result.ok ? "" : result.text).toMatch(text);
	});
	// Instrumented fake Vivado: altered stage arguments and an unapproved bitstream never pass.
	it.each([
		["a stage argument altered to bitstream is refused before Vivado runs", "tamper"],
		["a bitstream written during implementation fails the build", "stray-bit"],
		["implementation without a bitstream passes", "clean"],
	] as const)("%s", async (_name, mode) => {
		const root = await copyFixture();
		const result = await prepareAutoFactory(root, "Run through implementation on stream_top without generating a bitstream.");
		if (!result.ok) throw new Error(result.text);
		const runs = await mkdtemp(path.join(tmpdir(), "factory-excl-runs-"));
		dirs.push(runs);
		const candidate = (await prepareFactoryCandidate(root, runs, "excl", result.workflow, false, result.files, result.inputs))!;
		const projectDir = path.join(candidate.workspace, path.dirname(result.plan.xpr));
		if (mode === "tamper") {
			const config = path.join(candidate.workspace, "checks", "bench-auto.json");
			const parsed = JSON.parse(await readFile(config, "utf8"));
			parsed.checks.build.build.stage = "bitstream";
			await writeFile(config, JSON.stringify(parsed));
		}
		const tools = await mkdtemp(path.join(tmpdir(), "fake-vivado-"));
		dirs.push(tools);
		const log = path.join(tools, "calls.txt");
		const bit = path.join(projectDir, "stray.runs", "impl_1", "stream_top.bit");
		const fake = path.join(tools, process.platform === "win32" ? "fake-vivado.cmd" : "fake-vivado");
		const writeBit = mode === "stray-bit";
		await writeFile(fake, process.platform === "win32"
			? `@echo %*>>"${log}"\r\n${writeBit ? `@mkdir "${path.dirname(bit)}"\r\n@echo bits>"${bit}"\r\n` : ""}@echo AB_STAGE synth ok\r\n@echo AB_STAGE impl ok\r\n@echo AB_DONE\r\n@exit /b 0\r\n`
			: `#!/bin/sh\necho "$*" >> "${log}"\n${writeBit ? `mkdir -p "${path.dirname(bit)}"\necho bits > "${bit}"\n` : ""}echo AB_STAGE synth ok\necho AB_STAGE impl ok\necho AB_DONE\n`, { mode: 0o755 });
		const before = await readdir(projectDir);
		vi.stubEnv("VIVADO_BIN", fake);
		try {
			// The sealed config already stops an altered stage before any command; the driver refuses it on its own too.
			if (mode === "tamper") await expect(candidate.resolveFactoryCommand("build")).rejects.toThrow(/input changed since the candidate was created: checks\/bench-auto\.json/);
			const { program, args } = mode === "tamper" ? { program: process.execPath, args: ["checks/bench-auto-sim.mjs", "build"] } : await candidate.resolveFactoryCommand("build");
			const out = await realExec(program, args, { cwd: candidate.workspace, timeoutMs: 60000 });
			const text = out.stdout + out.stderr;
			const calls = await readFile(log, "utf8").then((t) => t.trim().split(/\r?\n/), () => []);
			if (mode === "tamper") {
				expect(out.code).toBe(1);
				expect(text).toMatch(/the request ruled out bitstream, so this build was refused/);
				expect(calls).toEqual([]);
			} else if (mode === "stray-bit") {
				expect(out.code).toBe(1);
				expect(text).toMatch(/Vivado wrote a bitstream \(stray\.runs.impl_1.stream_top\.bit\) although only synth, impl was approved/);
			} else {
				expect(out.code, text).toBe(0);
				expect(calls).toHaveLength(1);
				expect(calls[0]).toMatch(/-tclargs impl\b/);
			}
		} finally {
			vi.unstubAllEnvs();
		}
		expect(await readdir(projectDir)).toEqual(before);
	}, 60000);
});

// REL3-A6 finding: a defect report that asks for a fix must reproduce the defect before any edit (debug), even
// without the words "bug" or "debug". Plain changes and lint fixes keep their routes.
describe("repair requests that describe faulty behavior", () => {
	it.each([
		"sync_fifo accepts only 15 words: full asserts one entry early, so the 16th write is refused. Fix it, then run synthesis only.",
		"The counter overflows one cycle late. Fix it.",
		"out_valid should stay low when the FIFO is empty, but it goes high. Please fix that.",
		"sync_fifo は 15 語しか受け付けません。full が 1 つ早く立ちます。修正してください。",
		"カウンタが正しくない値を出します。直してください。",
	])("routes %j to debug", (request) => {
		expect(operationOf(request)).toBe("debug");
	});
	it.each([
		["Change the FIFO depth in stream_top from 16 to 32.", "modify"],
		["Fix the lint errors in sync_fifo.", "modify"],
		["Fix the FIFO depth at 32 for every instance.", "modify"],
		["sync_fifo の深さを 32 に変更してください。", "modify"],
		["The FIFO drops data when full. Fix it.", "debug"],
	] as const)("keeps %j as %s", (request, route) => {
		expect(operationOf(request)).toBe(route);
	});
});
