import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { blockingGaps, checkArtifactFresh, sha256, validateCleanStart, workspaceRevision, TERMINATION_REASONS, type BoardFacts } from "../src/autonomous/clean-start.ts";
import { createRun } from "../src/autonomous/create-run.ts";

const benchmarkDir = resolve(import.meta.dirname, "../examples/autonomous/led-pattern");
const tools = { node: "test", iverilog: "test", vivado: "test" };
const now = new Date("2026-01-01T00:00:00Z");
async function temp() { return mkdtemp(join(tmpdir(), "auto-start-")); }

describe("clean start", () => {
	it("accepts an empty project made from the benchmark inputs only", async () => {
		const dir = await temp();
		try {
			const r = await createRun({ benchmarkDir, outDir: join(dir, "run"), tools, now });
			expect(r.violations).toEqual([]);
			expect(r.valid).toBe(true);
			expect(r.manifest.inventory.map(i => i.path)).toEqual(["spec/SPEC.md", "spec/board-facts.json"]);
			expect(r.manifest.blockingGaps).toEqual([]);
		} finally { await rm(dir, { recursive: true, force: true }); }
	});

	it("creates identical input hashes for the same command twice", async () => {
		const dir = await temp();
		try {
			const a = await createRun({ benchmarkDir, outDir: join(dir, "a"), tools, now });
			const b = await createRun({ benchmarkDir, outDir: join(dir, "b"), tools, now: new Date("2027-05-05T00:00:00Z") });
			expect(b.manifest.inputHash).toBe(a.manifest.inputHash);
			expect(b.manifest.inventory).toEqual(a.manifest.inventory);
			expect(await workspaceRevision(a.workspace)).toBe(await workspaceRevision(b.workspace));
		} finally { await rm(dir, { recursive: true, force: true }); }
	});

	it("refuses to reuse a non-empty run folder", async () => {
		const dir = await temp();
		try {
			await writeFile(join(dir, "x"), "x");
			await expect(createRun({ benchmarkDir, outDir: dir, tools })).rejects.toThrow(/not empty/);
		} finally { await rm(dir, { recursive: true, force: true }); }
	});

	it("rejects prewritten RTL, a copied XDC, an old bitstream and other leaks", async () => {
		const dir = await temp();
		try {
			const r = await createRun({ benchmarkDir, outDir: join(dir, "run"), tools, now });
			const allowed = r.manifest.inventory.map(i => ({ to: i.path, sha256: i.sha256 }));
			const leaks: Record<string, string> = {
				"rtl/led_pattern.sv": "rtl", "board/board.xdc": "constraints", "out/top.bit": "stale_output",
				"tb/led_tb.sv": "testbench", "workflow.json": "workflow", "factory/goal.json": "workflow",
				"project.json": "project_template", ".build/synth.dcp": "stale_output", "sim/wave.vcd": "stale_output",
			};
			for (const path of Object.keys(leaks)) {
				await mkdir(join(r.workspace, path, ".."), { recursive: true });
				await writeFile(join(r.workspace, path), "x");
			}
			const v = await validateCleanStart(r.workspace, allowed);
			expect(v.valid).toBe(false);
			for (const [path, kind] of Object.entries(leaks)) expect(v.violations).toContainEqual(expect.objectContaining({ path, kind }));
		} finally { await rm(dir, { recursive: true, force: true }); }
	});

	it("rejects an edited or deleted benchmark input", async () => {
		const dir = await temp();
		try {
			const r = await createRun({ benchmarkDir, outDir: join(dir, "run"), tools, now });
			const allowed = r.manifest.inventory.map(i => ({ to: i.path, sha256: i.sha256 }));
			await writeFile(join(r.workspace, "spec/SPEC.md"), "changed");
			await rm(join(r.workspace, "spec/board-facts.json"));
			const kinds = (await validateCleanStart(r.workspace, allowed)).violations.map(x => x.kind).sort();
			expect(kinds).toEqual(["missing_input", "modified_input"]);
		} finally { await rm(dir, { recursive: true, force: true }); }
	});

	it("rejects an acceptance benchmark and has no runnable reserved project", async () => {
		const reserved = resolve(import.meta.dirname, "../examples/autonomous/reserved-a7");
		expect(existsSync(join(reserved, "benchmark.json"))).toBe(false);
		expect(await readFile(join(reserved, "SPEC.md"), "utf8")).toMatch(/RESERVED/);
		await expect(createRun({ benchmarkDir: reserved, outDir: join(tmpdir(), "never-created-a7"), tools })).rejects.toThrow();
	});

	it("records a missing or blocking board fact as a blocking gap", () => {
		const facts: BoardFacts = { target: { board: "b", boardRevision: "1", part: "p" }, facts: [{ id: "part", value: "p", source: { path: "x", sha256: "" } }], gaps: [{ id: "clock", blocking: true, detail: "none" }, { id: "led", blocking: false, detail: "n" }] };
		expect(blockingGaps({ requiredFacts: ["part", "clk_p_pin"] }, facts)).toEqual(["missing_fact:clk_p_pin", "blocking_gap:clock"]);
	});

	it("takes every board fact from existing repo files whose hashes still match", async () => {
		const facts = JSON.parse(await readFile(join(benchmarkDir, "board-facts.json"), "utf8")) as BoardFacts;
		const bench = JSON.parse(await readFile(join(benchmarkDir, "benchmark.json"), "utf8"));
		expect(blockingGaps(bench, facts)).toEqual([]);
		for (const f of facts.facts) {
			const text = await readFile(resolve(import.meta.dirname, "..", f.source.path));
			expect(createHash("sha256").update(text).digest("hex"), f.id).toBe(f.source.sha256);
			if (f.source.path.endsWith(".xdc") && f.id.endsWith("_pin")) expect(text.toString()).toContain(`PACKAGE_PIN ${f.value} `);
		}
	});

	it("has a termination vocabulary that covers the plan's cases", () => {
		for (const r of ["missing_fact", "tool_unavailable", "timeout", "intervention", "budget_exhausted", "completed", "failed_gate", "invalid_start"]) expect(TERMINATION_REASONS).toContain(r);
	});
});

describe("stale artifacts", () => {
	it("detects an old bitstream copied into a failed build", async () => {
		const dir = await temp();
		try {
			const old = join(dir, "old.bit");
			await writeFile(old, "OLD-BITSTREAM");
			const oldHash = sha256("OLD-BITSTREAM");
			const target = join(dir, "top.bit");
			await writeFile(target, "OLD-BITSTREAM");
			const startedMs = Date.now() + 60_000; // the build began after the file was written
			const failed = { gate: "bitstream", revision: "r1", exitCode: 1, startedMs };
			const verdict = await checkArtifactFresh(target, failed, "r1", [oldHash]);
			expect(verdict.fresh).toBe(false);
			expect(verdict.reasons).toEqual(expect.arrayContaining(["build_failed", "older_than_build", "matches_prior_artifact"]));
		} finally { await rm(dir, { recursive: true, force: true }); }
	});

	it("flags a revision change, an empty file and a missing file; passes a fresh build", async () => {
		const dir = await temp();
		try {
			const target = join(dir, "top.bit");
			await writeFile(target, "NEW");
			const build = { gate: "bitstream", revision: "r1", exitCode: 0, startedMs: Date.now() - 10_000 };
			expect(await checkArtifactFresh(target, build, "r1")).toEqual({ fresh: true, reasons: [] });
			expect((await checkArtifactFresh(target, build, "r2")).reasons).toContain("revision_mismatch");
			await writeFile(target, "");
			expect((await checkArtifactFresh(target, build, "r1")).reasons).toContain("artifact_empty");
			await utimes(target, 1, 1);
			expect((await checkArtifactFresh(join(dir, "none.bit"), build, "r1")).reasons).toContain("artifact_missing");
		} finally { await rm(dir, { recursive: true, force: true }); }
	});
});
