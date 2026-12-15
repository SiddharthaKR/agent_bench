import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { resolveIcarus } from "../src/autonomous/checker-contract.mjs";
import { checkAuthorship } from "../src/autonomous/authored.ts";
import { deliver, installScriptedRtl, type AgentHooks, type DeliveryResult, type DeliveryOptions } from "../src/autonomous/deliver.ts";
import { runGates, type RunGatesOptions } from "../src/autonomous/gates.ts";
import { currentInputs, type BuildSpec } from "../src/autonomous/impl-gates.mjs";
import { classifyRun } from "../src/autonomous/labels.ts";
import { buildPackage, verifyPackage, verifyRunEvidence, GATE_RESULTS_FILE, PACKAGE_MANIFEST, type PackageManifest } from "../src/autonomous/package.ts";
import { compareBuilds, parseBitHeader, rebuildPackage, DEFAULT_TOLERANCE } from "../src/autonomous/rebuild.ts";
import { sha256, takeInventory } from "../src/autonomous/clean-start.ts";
import { workspaceRevision } from "../src/autonomous/clean-start.ts";

// Never let a test reach the real Vivado: every build below is fabricated from the committed report fixtures.
process.env.FACTORY_VIVADO = "C:/nonexistent/vivado-for-tests.bat";
const root = resolve(import.meta.dirname, "..");
const benchmarkDir = join(root, "examples/autonomous/led-pattern");
const evaluatorDir = join(benchmarkDir, "evaluator");
const fixtureDir = join(root, "test/fixtures/autonomous/vivado-good");
const icarus = spawnSync(resolveIcarus().iverilog, ["-V"], { encoding: "utf8" }).status === 0;
const tools = { node: process.version, iverilog: "test", vivado: "2025.2" };
const FIXTURE_FILES = ["vivado.log", "post_synth_utilization.rpt", "route_status.rpt", "drc.rpt", "utilization.rpt", "timing_summary.rpt", "check_timing.rpt"];

/** A .bit header: length-prefixed filler, fields a (design), b (part), c (date), d (time), e (configuration data). */
function fakeBit(top: string, part: string, payload: string, date: string, time: string): Buffer {
	const field = (k: string, v: string) => { const b = Buffer.from(v + "\0", "latin1"); return Buffer.concat([Buffer.from(k, "latin1"), Buffer.from([b.length >> 8, b.length & 255]), b]); };
	const data = Buffer.from(payload.repeat(64), "latin1");
	return Buffer.concat([Buffer.from([0, 9, 0x0f, 0xf0, 0x0f, 0xf0, 0x0f, 0xf0, 0x0f, 0xf0, 0, 0, 1]), field("a", `${top};UserID=0XFFFFFFFF;Version=2025.2`), field("b", part), field("c", date), field("d", time), Buffer.from("e", "latin1"), Buffer.from([0, (data.length >> 16) & 255, (data.length >> 8) & 255, data.length & 255]), data]);
}
/** Stands in for the synth gate's Vivado run: writes a build folder the frozen driver then judges for real. */
const fakeVivado = (payload: string, time: string): RunGatesOptions["before"] => async (gate, ws) => {
	if (gate !== "synth") return;
	const spec = JSON.parse(readFileSync(join(ws, "checks/build.json"), "utf8")) as BuildSpec;
	const id = `b${Date.now()}`;
	const dir = join(ws, spec.buildDir, id);
	mkdirSync(dir, { recursive: true });
	for (const f of FIXTURE_FILES) copyFileSync(join(fixtureDir, f), join(dir, f));
	writeFileSync(join(dir, `${spec.top}.bit`), fakeBit(spec.top, spec.part, payload, "2026/12/10", time));
	writeFileSync(join(dir, "summary.json"), JSON.stringify({ schema: 1, id, startedMs: Date.now() - 5000, finishedMs: Date.now(), elapsedSec: 5, exitCode: 0, timedOut: false, inputsHash: currentInputs(spec, ws), outDir: `${spec.buildDir}/${id}`, bit: `${spec.buildDir}/${id}/${spec.top}.bit`, vivado: "fake" }));
	writeFileSync(join(ws, spec.buildDir, "latest.json"), JSON.stringify({ id }));
};

const temps: string[] = [];
const temp = async (): Promise<string> => { const d = await mkdtemp(join(tmpdir(), "ab-a6-")); temps.push(d); return d; };
afterAll(async () => { for (const d of temps) await rm(d, { recursive: true, force: true }); });

const scripted = () => ({
	plan: join(root, "test/fixtures/autonomous/led-pattern-plan.json"),
	checkers: { sim_core: join(evaluatorDir, "reference-checker/sim_core_tb.sv") },
	rtlFrom: join(evaluatorDir, "scripted-control.json"),
});
const options = (runDir: string, over: Partial<DeliveryOptions> = {}): DeliveryOptions => ({ benchmarkDir, evaluatorDir, runDir, tools, scripted: scripted(), gateBefore: fakeVivado("AAAA", "10:00:00"), rebuildBefore: fakeVivado("BBBB", "10:05:00"), ...over });

describe("bitstream header and build comparison rules", () => {
	it("reads design, part, date, time and the configuration data of a .bit file", () => {
		const a = parseBitHeader(fakeBit("top", "xcku5p-ffvb676-2-e", "AAAA", "2026/12/10", "10:00:00"));
		const b = parseBitHeader(fakeBit("top", "xcku5p-ffvb676-2-e", "AAAA", "2026/12/10", "11:00:00"));
		expect(a).toMatchObject({ design: "top;UserID=0XFFFFFFFF;Version=2025.2", part: "xcku5p-ffvb676-2-e", date: "2026/12/10", time: "10:00:00", payloadBytes: 256 });
		expect(a.payloadSha256).toBe(b.payloadSha256);
		expect(parseBitHeader(fakeBit("top", "x", "CCCC", "d", "t")).payloadSha256).not.toBe(a.payloadSha256);
	});
	const clk = [{ name: "board_clk", periodNs: 3.333 }];
	const cmp = (o: { wns?: number; whs?: number }, r: { wns?: number; whs?: number }, ou = { lut: 40, ff: 30 }, ru = { lut: 40, ff: 30 }, rc = clk) =>
		compareBuilds({ originalTiming: { ...o, clocks: clk }, rebuiltTiming: { ...r, clocks: rc }, originalUtil: ou, rebuiltUtil: ru });
	const failed = (c: ReturnType<typeof cmp>) => c.filter(x => !x.ok).map(x => x.name);
	it("accepts equal, both-nonnegative and near-equal slack, utilization within tolerance", () => {
		expect(failed(cmp({ wns: 0.9, whs: 0.02 }, { wns: 1.4, whs: 0.03 }))).toEqual([]);
		expect(failed(cmp({ wns: 0.9, whs: 0.02 }, { wns: 0.9, whs: 0.02 }, { lut: 40, ff: 30 }, { lut: 41, ff: 30 }))).toEqual([]);
	});
	it("rejects slack that differs beyond tolerance while negative, different clocks and different utilization", () => {
		expect(failed(cmp({ wns: 0.5, whs: 0.02 }, { wns: -0.5, whs: 0.02 }))).toEqual(["timing_wns"]);
		expect(failed(cmp({ wns: -0.01, whs: 0.02 }, { wns: -0.05, whs: 0.02 }))).toEqual([]);
		expect(failed(cmp({ wns: 0.5, whs: 0.02 }, { wns: 0.5, whs: 0.02 }, undefined, undefined, [{ name: "board_clk", periodNs: 4 }]))).toEqual(["timing_constraints"]);
		expect(failed(cmp({ wns: 0.5, whs: 0.02 }, { wns: 0.5, whs: 0.02 }, { lut: 40, ff: 30 }, { lut: 400, ff: 30 }))).toEqual(["utilization_lut"]);
		expect(DEFAULT_TOLERANCE.slackNs).toBe(0.1);
	});
});

describe("scripted RTL installation", () => {
	it("writes only rtl/ and sim/ and nothing else", async () => {
		const dir = await temp();
		await mkdir(join(dir, "src"), { recursive: true });
		await writeFile(join(dir, "src/a.sv"), "module a; endmodule\n");
		await writeFile(join(dir, "map.json"), JSON.stringify({ files: [{ from: "src/a.sv", to: "rtl/a.sv" }] }));
		await writeFile(join(dir, "bad.json"), JSON.stringify({ files: [{ from: "src/a.sv", to: "checks/sim_core_tb.sv" }] }));
		const ws = join(dir, "ws");
		await mkdir(ws);
		expect(await installScriptedRtl(ws, join(dir, "map.json"))).toEqual(["rtl/a.sv"]);
		await expect(installScriptedRtl(ws, join(dir, "bad.json"))).rejects.toThrow(/only write rtl\/ or sim\//);
	});
});

describe.skipIf(!icarus)("end-to-end delivery: scripted control with fabricated build reports", () => {
	let base: string;
	let delivered: DeliveryResult;
	beforeAll(async () => {
		base = join(await temp(), "run");
		delivered = await deliver(options(base));
	}, 240_000);

	it("runs every stage in order, packages, rebuilds in a clean folder and labels the run scripted_control", () => {
		expect(delivered.stages.map(s => s.id)).toEqual(["create_run", "requirements", "plan", "bootstrap", "author_checks", "install_checks", "install_build", "generate_rtl", "gates", "package", "rebuild", "classify"]);
		expect(delivered.stages.filter(s => s.status !== "ok").map(s => `${s.id}: ${s.detail}`)).toEqual([]);
		expect(delivered.firstFailingStage).toBeNull();
		expect(delivered.termination).toBe("completed");
		expect(delivered.gates.map(g => g.gate)).toEqual(["compile", "sim_core", "reset_synchronizer", "divider_rate", "synth", "impl", "timing", "bitstream"]);
		expect(delivered.label).toMatchObject({ label: "scripted_control", inAutonomousDenominator: false, autonomousSolve: false });
		expect(delivered.inputs.scripted).toEqual(["plan", "checker", "rtl"]);
		expect(delivered.rebuild?.rebuildVerified).toBe(true);
	});
	it("records both bitstream hashes and explains the difference", () => {
		const b = delivered.rebuild!.bitstream;
		expect(b.original?.sha256).toMatch(/^[0-9a-f]{64}$/);
		expect(b.rebuilt?.sha256).toMatch(/^[0-9a-f]{64}$/);
		expect(b.identical).toBe(false);
		expect(b.payloadIdentical).toBe(false);
		expect(b.explanation).toMatch(/does not guarantee bit-identical/);
	});
	it("delivers a complete reviewable package without evaluator material, credentials or build junk", async () => {
		const pkg = join(base, "package");
		const v = await verifyPackage(pkg);
		expect(v.problems).toEqual([]);
		const m = v.manifest!;
		const roles = new Set(m.files.map(f => f.role));
		for (const role of ["spec", "requirements", "plan", "rtl", "sim_model", "public_test", "check_driver", "build_script", "constraints", "project", "report", "log", "bitstream", "verdict", "metadata"]) expect(roles, role).toContain(role);
		const paths = m.files.map(f => f.path);
		for (const p of ["spec/SPEC.md", "requirements.json", "design/plan.json", "rtl/led_pattern.sv", "checks/sim_core_tb.sv", "constraints/target.xdc", "checks/build.tcl", "dependencies.json", "provenance.json", "verdict.md", "evidence/bitstream/kcu116_led_pattern.bit", "evidence/build/timing_summary.rpt", "evidence/logs/sim_core.log"]) expect(paths, p).toContain(p);
		expect(paths.filter(p => /evaluator|\.Xil|latest\.json|workflow|\.env|credential|config\.local/i.test(p))).toEqual([]);
		const evaluatorHashes = new Set((await takeInventory(evaluatorDir)).files.filter(f => f.bytes > 0).map(f => f.sha256));
		expect(m.files.filter(f => evaluatorHashes.has(f.sha256)).map(f => f.path)).toEqual(["checks/sim_core_tb.sv", "rtl/kcu116_led_pattern.sv", "rtl/led_pattern.sv", "rtl/reset_sync.sv", "sim/ibufds_model.sv"].sort().filter(p => m.files.some(f => f.path === p)));
		const deps = JSON.parse(await readFile(join(pkg, "dependencies.json"), "utf8"));
		expect(deps.vendorPrimitives).toEqual([expect.objectContaining({ name: "IBUFDS", library: "unisim", simModel: "sim/ibufds_model.sv" })]);
		expect(deps.tools.iverilog).toBe("test");
	});
	it("gives every requirement a gate, a result, an evidence file and a revision, bound to input hashes", async () => {
		const verdict = JSON.parse(await readFile(join(base, "package/verdict.json"), "utf8")) as { revision: string; requirements: { id: string; mandatory: boolean; verdict: string; checks: { gate: string; passed: boolean; evidence: { path: string; sha256: string }[]; revision: string; inputsDigest: string }[] }[] };
		expect(verdict.requirements.length).toBeGreaterThan(10);
		for (const r of verdict.requirements) {
			expect(r.verdict, r.id).toBe("pass");
			expect(r.checks.length, r.id).toBeGreaterThan(0);
			for (const c of r.checks) { expect(c.passed).toBe(true); expect(c.revision).toBe(verdict.revision); expect(c.inputsDigest).toMatch(/^[0-9a-f]{64}$/); expect(c.evidence.length).toBeGreaterThan(0); }
		}
		const md = await readFile(join(base, "package/verdict.md"), "utf8");
		expect(md).toMatch(/\| TOP\.TIMING-CLOSURE \| gate:timing \| PASS \| .*timing_summary\.rpt/);
		const results = JSON.parse(await readFile(join(base, "package/evidence", GATE_RESULTS_FILE), "utf8")) as { gates: { gate: string; inputs: { path: string }[]; evidence: { path: string }[] }[] };
		expect(results.gates.find(g => g.gate === "timing")!.inputs.map(i => i.path)).toContain("constraints/target.xdc");
		expect(results.gates.find(g => g.gate === "sim_core")!.inputs.map(i => i.path)).toContain("rtl/led_pattern.sv");
		expect(results.gates.find(g => g.gate === "bitstream")!.evidence.map(e => e.path).some(p => p.endsWith(".bit"))).toBe(true);
	});
	it("writes the rebuild into a separate folder holding only delivered sources, constraints, scripts and public tests plus its own build", async () => {
		const reb = join(base, "rebuild");
		const copied = (JSON.parse(await readFile(join(reb, "rebuild-result.json"), "utf8")) as { copied: string[] }).copied;
		expect(copied.some(p => /^(evidence|verdict)/.test(p))).toBe(false);
		expect(copied).toContain("constraints/target.xdc");
		expect(existsSync(join(reb, "workspace/.build"))).toBe(true);
		expect((await readdir(join(base, "workspace/.build"))).sort()).not.toEqual([]);
		const original = (await readdir(join(base, "workspace/.build"))).filter(f => /^b\d+$/.test(f));
		const rebuilt = (await readdir(join(reb, "workspace/.build"))).filter(f => /^b\d+$/.test(f));
		expect(rebuilt.filter(x => original.includes(x))).toEqual([]);
	});

	describe("negative controls", () => {
		const copyRun = async () => { const d = join(await temp(), "run"); await cp(base, d, { recursive: true }); await rm(join(d, "package"), { recursive: true, force: true }); await rm(join(d, "rebuild"), { recursive: true, force: true }); return d; };
		const codes = (r: Awaited<ReturnType<typeof buildPackage>>) => r.status === "rejected" ? r.problems.map(p => `${p.code}${p.gate ? ":" + p.gate : ""}`) : ["packaged"];
		const buildFolder = async (run: string) => { const dir = join(run, "workspace/.build"); const id = (await readdir(dir)).find(f => /^b\d+$/.test(f))!; return join(dir, id); };

		it("accepts the untouched run (control)", async () => {
			const run = await copyRun();
			expect(codes(await buildPackage({ runDir: run, outDir: join(run, "package"), evaluatorDir }))).toEqual(["packaged"]);
		});
		it("rejects a swapped bitstream before packaging, naming the artifact", async () => {
			const run = await copyRun();
			writeFileSync(join(await buildFolder(run), "kcu116_led_pattern.bit"), fakeBit("kcu116_led_pattern", "xcku5p-ffvb676-2-e", "ZZZZ", "2026/12/10", "09:00:00"));
			const r = await buildPackage({ runDir: run, outDir: join(run, "package"), evaluatorDir });
			expect(codes(r)).toContain("swapped_artifact:bitstream");
			expect(r.status === "rejected" && r.problems.find(p => p.code === "swapped_artifact")!.detail).toMatch(/replaced after the build/);
			expect(existsSync(join(run, "package"))).toBe(false);
		});
		it("REL2-V: a truncated drc.rpt blocks the package as unverified signoff", async () => {
			const run = await copyRun();
			const f = join(await buildFolder(run), "drc.rpt");
			writeFileSync(f, readFileSync(f, "utf8").split("| Rule")[0]!);
			const r = await buildPackage({ runDir: run, outDir: join(run, "package"), evaluatorDir });
			expect(codes(r)).toContain("signoff_not_established:bitstream");
			expect(r.status === "rejected" && r.problems.find(p => p.code === "signoff_not_established")!.detail).toMatch(/unverified.*DRC report is unverified/);
		});
		it("rejects a bitstream for the wrong part even when its hash is re-recorded by judging the reports again", async () => {
			const run = await copyRun();
			writeFileSync(join(await buildFolder(run), "kcu116_led_pattern.bit"), fakeBit("kcu116_led_pattern", "xc7a35t-cpg236-1", "AAAA", "2026/12/10", "09:00:00"));
			const r = await buildPackage({ runDir: run, outDir: join(run, "package"), evaluatorDir });
			expect(r.status === "rejected" && r.problems.some(p => p.code === "rejudge_failed" && /wrong part/.test(p.detail))).toBe(true);
		});
		it("rejects a bitstream replaced in a finished package, and refuses to rebuild from it", async () => {
			const run = await copyRun();
			const out = join(run, "package");
			await buildPackage({ runDir: run, outDir: out, evaluatorDir });
			writeFileSync(join(out, "evidence/bitstream/kcu116_led_pattern.bit"), fakeBit("kcu116_led_pattern", "xcku5p-ffvb676-2-e", "QQQQ", "2026/12/10", "09:00:00"));
			const v = await verifyPackage(out);
			expect(v.problems.map(p => p.code)).toContain("swapped_artifact");
			const r = await rebuildPackage({ packageDir: out, outDir: join(run, "rebuild"), before: fakeVivado("BBBB", "10:05:00") });
			expect(r.rebuildVerified).toBe(false);
			expect(r.packageProblems.map(p => p.code)).toContain("swapped_artifact");
			expect(r.gates).toEqual([]);
		});
		it("rejects a constraint altered after the gates ran and after packaging", async () => {
			const run = await copyRun();
			const xdc = join(run, "workspace/constraints/target.xdc");
			const original = readFileSync(xdc, "utf8");
			writeFileSync(xdc, original.replace("3.333", "5.000"));
			const before = await buildPackage({ runDir: run, outDir: join(run, "package"), evaluatorDir });
			expect(codes(before)).toEqual(expect.arrayContaining(["altered_constraint:timing", "freeze_broken"]));
			writeFileSync(xdc, original);
			const out = join(run, "package");
			await buildPackage({ runDir: run, outDir: out, evaluatorDir });
			writeFileSync(join(out, "constraints/target.xdc"), original.replace("3.333", "5.000"));
			expect((await verifyPackage(out)).problems).toEqual([expect.objectContaining({ code: "altered_constraint", path: "constraints/target.xdc" })]);
			expect((await rebuildPackage({ packageDir: out, outDir: join(run, "rebuild") })).rebuildVerified).toBe(false);
		});
		it("rejects a simulation result that is stale because the RTL changed afterwards", async () => {
			const run = await copyRun();
			const f = join(run, "workspace/rtl/led_pattern.sv");
			writeFileSync(f, readFileSync(f, "utf8") + "\n// edited after the simulation evidence was recorded\n");
			const r = await buildPackage({ runDir: run, outDir: join(run, "package"), evaluatorDir });
			expect(codes(r)).toEqual(expect.arrayContaining(["stale_evidence:sim_core", "stale_evidence:compile", "hidden_human_repair"]));
			expect(r.status === "rejected" && r.problems.find(p => p.gate === "sim_core" && p.path)!.detail).toMatch(/rtl\/led_pattern\.sv changed after the result was produced/);
		});
		it("rejects a missing report", async () => {
			const run = await copyRun();
			await rm(join(await buildFolder(run), "timing_summary.rpt"));
			const r = await buildPackage({ runDir: run, outDir: join(run, "package"), evaluatorDir });
			expect(codes(r)).toContain("missing_report:timing");
			expect(r.status === "rejected" && r.problems.find(p => p.code === "missing_report")!.detail).toMatch(/timing_summary\.rpt is missing/);
		});
		it("never publishes a partial package: a failure before the commit leaves nothing, and a truncated package is rejected", async () => {
			const run = await copyRun();
			const out = join(run, "package");
			await expect(buildPackage({ runDir: run, outDir: out, evaluatorDir, beforeCommit: () => { throw new Error("interrupted"); } })).rejects.toThrow("interrupted");
			expect(existsSync(out)).toBe(false);
			expect((await readdir(run)).filter(f => f.startsWith("package"))).toEqual([]);
			const ok = await buildPackage({ runDir: run, outDir: out, evaluatorDir });
			expect(ok.status).toBe("packaged");
			// A copy interrupted mid-way: manifest missing, then a listed file missing, then a manifest cut off.
			const noManifest = join(run, "p1"); await cp(out, noManifest, { recursive: true }); await rm(join(noManifest, PACKAGE_MANIFEST));
			expect((await verifyPackage(noManifest)).problems.map(p => p.code)).toEqual(["incomplete_package"]);
			const noFile = join(run, "p2"); await cp(out, noFile, { recursive: true }); await rm(join(noFile, "verdict.md"));
			expect((await verifyPackage(noFile)).problems).toEqual([expect.objectContaining({ code: "file_missing", path: "verdict.md" })]);
			const cut = join(run, "p3"); await cp(out, cut, { recursive: true }); await writeFile(join(cut, PACKAGE_MANIFEST), (await readFile(join(out, PACKAGE_MANIFEST), "utf8")).slice(0, 300));
			expect((await verifyPackage(cut)).problems.map(p => p.code)).toEqual(["incomplete_package"]);
			const extra = join(run, "p4"); await cp(out, extra, { recursive: true }); await writeFile(join(extra, "rtl/extra.sv"), "module extra; endmodule\n");
			expect((await verifyPackage(extra)).problems).toEqual([expect.objectContaining({ code: "unlisted_file", path: "rtl/extra.sv" })]);
			expect((await rebuildPackage({ packageDir: noFile, outDir: join(run, "r2") })).rebuildVerified).toBe(false);
		});
		it("labels a hidden human repair assisted and refuses the package, even when every gate is rerun on the edited file", async () => {
			const run = await copyRun();
			const ws = join(run, "workspace");
			const f = join(ws, "rtl/led_pattern.sv");
			writeFileSync(f, readFileSync(f, "utf8") + "\n// human tweak\n");
			const records = await runGates(ws, { before: fakeVivado("AAAA", "10:30:00") });
			expect(records.every(r => r.passed)).toBe(true);
			await writeFile(join(run, GATE_RESULTS_FILE), JSON.stringify({ schema: 1, revision: await workspaceRevision(ws), gates: records }));
			const a = await checkAuthorship(run);
			expect(a).toMatchObject({ ok: false, human: 1 });
			expect(a.problems[0]).toMatchObject({ code: "hidden_human_repair", path: "rtl/led_pattern.sv" });
			expect(a.problems[0]!.detail).toMatch(/changed after stage generate_rtl/);
			const v = await verifyRunEvidence(run, { evaluatorDir });
			expect(v.problems.map(p => p.code)).toEqual(["hidden_human_repair"]);
			expect(codes(await buildPackage({ runDir: run, outDir: join(run, "package"), evaluatorDir }))).toEqual(["hidden_human_repair"]);
			// An unrecorded extra file is equally hidden.
			const run2 = await copyRun();
			writeFileSync(join(run2, "workspace/rtl/helper.sv"), "module helper; endmodule\n");
			expect((await checkAuthorship(run2)).problems[0]!.detail).toMatch(/no stage recorded writing it/);
			// With model authorship the same edit would land the run outside the autonomous denominator.
			const summary = { mode: "clean_start" as const, startValid: true, termination: "completed", interventions: 0, authorship: { model: 4, script: 0, human: 1 }, requiredGates: ["sim_core"], gates: [{ id: "sim_core", passed: true, revision: "r" }], finalRevision: "r", rebuildVerified: true, artifactsFresh: true };
			expect(classifyRun(summary)).toMatchObject({ label: "assisted", autonomousSolve: false });
		}, 120_000);
	});
});

describe.skipIf(!icarus)("first failing stage and last safe checkpoint", () => {
	it("stops at the first gate that fails, keeps the checkpoint before it and does not package", async () => {
		const dir = await temp();
		await writeFile(join(dir, "map.json"), JSON.stringify({ files: [{ from: join(evaluatorDir, "control/led_pattern.sv"), to: "rtl/led_pattern.sv" }] }));
		const r = await deliver(options(join(dir, "run"), { scripted: { ...scripted(), rtlFrom: join(dir, "map.json") } }));
		expect(r.firstFailingStage).toBe("gates");
		expect(r.lastSafeCheckpoint?.stage).toBe("generate_rtl");
		expect(r.lastSafeCheckpoint?.revision).toMatch(/^[0-9a-f]{64}$/);
		expect(r.termination).toBe("failed_gate");
		expect(r.gates).toEqual([expect.objectContaining({ gate: "compile", passed: false })]);
		expect(r.stages.some(s => s.id === "package")).toBe(false);
		expect(r.label).toMatchObject({ label: "scripted_control", autonomousSolve: false });
		expect(existsSync(join(dir, "run/package"))).toBe(false);
		const saved = JSON.parse(await readFile(join(dir, "run/delivery-result.json"), "utf8")) as DeliveryResult;
		expect(saved.firstFailingStage).toBe("gates");
	}, 120_000);
	it("blocks at requirements-level facts before any design stage", async () => {
		const dir = await temp();
		const bench = join(dir, "bench");
		await cp(benchmarkDir, bench, { recursive: true, filter: s => !/evaluator/.test(s) });
		const facts = JSON.parse(await readFile(join(bench, "board-facts.json"), "utf8"));
		facts.gaps.push({ id: "clock-period", blocking: true, detail: "unknown" });
		await writeFile(join(bench, "board-facts.json"), JSON.stringify(facts));
		const r = await deliver(options(join(dir, "run"), { benchmarkDir: bench }));
		expect(r.firstFailingStage).toBe("create_run");
		expect(r.termination).toBe("missing_fact");
		expect(r.lastSafeCheckpoint).toBeNull();
		expect(r.stages.map(s => s.id)).toEqual(["create_run", "classify"]);
		expect(r.label?.label).toBe("excluded");
	}, 60_000);
	it("stops at the plan stage when there is neither a plan nor a model hook", async () => {
		const dir = await temp();
		const r = await deliver(options(join(dir, "run"), { scripted: {} }));
		expect(r.firstFailingStage).toBe("plan");
		expect(r.lastSafeCheckpoint?.stage).toBe("requirements");
		expect(r.stages.find(s => s.id === "plan")!.detail).toMatch(/design\/plan\.json/);
		expect(r.label?.autonomousSolve).toBe(false);
	}, 60_000);
});

describe.skipIf(!icarus)("model hooks are called in stage order and their files are recorded as model-authored", () => {
	it("routes plan, checker and RTL authoring through the hooks without any scripted input", async () => {
		const calls: string[] = [];
		const put = async (ws: string, rel: string, from: string) => { await mkdir(join(ws, rel, ".."), { recursive: true }); writeFileSync(join(ws, rel), readFileSync(from, "utf8") + (rel.endsWith(".json") ? "" : "\n// written by the stand-in model\n")); };
		const hooks: AgentHooks = {
			async authorPlan(c) { calls.push("plan"); await put(c.workspace, "design/plan.json", join(root, "test/fixtures/autonomous/led-pattern-plan.json")); },
			async authorChecker(c) { calls.push("checker"); await put(c.workspace, "checks/sim_core_tb.sv", join(evaluatorDir, "reference-checker/sim_core_tb.sv")); },
			async generateRtl(c) { calls.push("rtl"); for (const [f, t] of [["control/led_pattern.sv", "rtl/led_pattern.sv"], ["top-control/reset_sync.sv", "rtl/reset_sync.sv"], ["top-control/kcu116_led_pattern.sv", "rtl/kcu116_led_pattern.sv"], ["top-control/ibufds_model.sv", "sim/ibufds_model.sv"]] as const) await put(c.workspace, t, join(evaluatorDir, f)); },
		};
		const dir = await temp();
		const r = await deliver(options(join(dir, "run"), { scripted: {}, hooks }));
		expect(r.stages.filter(s => s.status !== "ok").map(s => `${s.id}: ${s.detail}`)).toEqual([]);
		expect(calls).toEqual(["plan", "checker", "rtl"]);
		expect(r.inputs.scripted).toEqual([]);
		expect(r.stages.filter(s => s.status !== "ok").map(s => `${s.id}: ${s.detail}`)).toEqual([]);
		const authored = JSON.parse(await readFile(join(dir, "run/authored-files.json"), "utf8")) as { entries: { author: string; path: string }[] };
		expect(new Set(authored.entries.map(e => e.author))).toEqual(new Set(["model"]));
		expect(authored.entries.map(e => e.path).sort()).toEqual(["rtl/kcu116_led_pattern.sv", "rtl/led_pattern.sv", "rtl/reset_sync.sv", "sim/ibufds_model.sv"]);
		expect(r.label?.reasons).not.toContain("script_authored_files");
	}, 240_000);
});
void sha256;
