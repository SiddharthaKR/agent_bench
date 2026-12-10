import { describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { existsSync } from "node:fs";
import { analyzeBenchmark, analyzeRun, renderAnalysis, writeRequirements } from "../src/autonomous/analyze.ts";
import { analyzeSpec } from "../src/autonomous/board-facts.ts";
import { createRun } from "../src/autonomous/create-run.ts";
import { blockingGaps, type BenchmarkSpec, type BoardFacts } from "../src/autonomous/clean-start.ts";
import { parseRequirements, requirementsHash, type RequirementsDoc } from "../src/autonomous/requirements.ts";

const dir = resolve(import.meta.dirname, "../examples/autonomous/led-pattern");
const read = (f: string) => readFile(join(dir, f), "utf8");
const GATES = ["sim_core", "synth", "impl", "timing", "bitstream"];

async function load() {
	const spec = await read("SPEC.md");
	const facts = JSON.parse(await read("board-facts.json")) as BoardFacts;
	const benchmark = JSON.parse(await read("benchmark.json")) as BenchmarkSpec;
	const doc = (parseRequirements(spec, GATES) as { doc: RequirementsDoc }).doc;
	return { spec, facts, benchmark, doc };
}
const BLOCK = /```requirements\r?\n[\s\S]*?\r?\n```/;
function withDoc(spec: string, doc: RequirementsDoc): string { return spec.replace(BLOCK, () => "```requirements\n" + JSON.stringify(doc) + "\n```"); }
function run(spec: string, facts: BoardFacts, benchmark: BenchmarkSpec) {
	return analyzeSpec({ specMarkdown: spec, facts, requiredGates: GATES, blockingGaps: blockingGaps(benchmark, facts) });
}
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
const blockingIds = (a: { findings: { id: string; severity: string }[] }) => a.findings.filter(f => f.severity === "blocking").map(f => f.id);

describe("led-pattern requirements", () => {
	it("proceeds with every mandatory requirement mapped to a check", async () => {
		const a = await analyzeBenchmark(dir);
		expect(a.findings.filter(f => f.severity === "blocking")).toEqual([]);
		expect(a.status).toBe("ready");
		const mandatory = a.parsed!.requirements.filter(r => r.mandatory);
		expect(mandatory.length).toBeGreaterThanOrEqual(10);
		for (const r of mandatory) expect("gate" in r.acceptance || "check" in r.acceptance, r.id).toBe(true);
		const gates = new Set(mandatory.flatMap(r => "gate" in r.acceptance ? [r.acceptance.gate] : []));
		expect([...gates].sort()).toEqual([...GATES].sort());
		expect(a.findings.filter(f => f.severity === "assumption").map(f => f.id)).toEqual(expect.arrayContaining(["assumed_reset_polarity", "tied_port", "documented_gap"]));
		expect(a.target!.pins.led3_pin).toBe("E11");
		expect(a.target!.facts.clk_period_ns!.source.sha256).toMatch(/^[0-9a-f]{64}$/);
		expect(renderAnalysis(a)).toContain("CORE.RESET-PRIORITY");
	});

	it("reports prose with no structured block as needing structuring", async () => {
		const { spec, facts, benchmark } = await load();
		const a = run(spec.replace(BLOCK, ""), facts, benchmark);
		expect(a.status).toBe("needs_structuring");
		expect(a.message).toMatch(/no fenced `requirements` block/);
	});

	it("reports schema errors with precise paths", async () => {
		const { spec, facts, benchmark, doc } = await load();
		const bad = clone(doc) as any;
		bad.requirements[1].acceptance = { gate: "lint" };
		delete bad.requirements[2].acceptance;
		bad.ports[3].width = 0;
		const a = run(withDoc(spec, bad), facts, benchmark);
		expect(a.status).toBe("invalid");
		const paths = a.schemaErrors!.map(e => `${e.path}: ${e.message}`);
		expect(paths).toContain("requirements[1].acceptance.gate: lint is not a required gate (sim_core, synth, impl, timing, bitstream)");
		expect(paths.some(p => p.startsWith("requirements[2].acceptance: is required"))).toBe(true);
		expect(paths).toContain("ports[3].width: must be an integer >= 1");
	});

	it("blocks when no clock is declared", async () => {
		const { spec, facts, benchmark, doc } = await load();
		const d = clone(doc); d.clocks = []; d.rates = [];
		const a = run(withDoc(spec, d), facts, benchmark);
		expect(a.status).toBe("blocked");
		expect(a.findings.find(f => f.id === "missing_clock")!.message).toMatch(/declares no clock/);
	});

	it("blocks when the board lacks the clock period", async () => {
		const { spec, facts, benchmark } = await load();
		const f = clone(facts); f.facts = f.facts.filter(x => x.id !== "clk_period_ns");
		const a = run(spec, f, benchmark);
		expect(a.status).toBe("blocked");
		expect(blockingIds(a)).toEqual(expect.arrayContaining(["missing_fact", "missing_clock"]));
		expect(a.findings.find(x => x.id === "missing_clock")!.message).toMatch(/no period clk_period_ns/);
	});

	it("blocks ambiguous reset polarity", async () => {
		const { spec, facts, benchmark, doc } = await load();
		const d = clone(doc); delete d.resets[1]!.polarity;
		const a = run(withDoc(spec, d), facts, benchmark);
		expect(a.status).toBe("blocked");
		expect(a.findings.find(f => f.id === "ambiguous_reset_polarity")!.message).toBe("Reset switch_reset has polarity null. It must be exactly high or low; the spec and facts must not leave it open.");
		const e = clone(doc); e.resets[0]!.polarity = "either";
		expect(blockingIds(run(withDoc(spec, e), facts, benchmark))).toContain("ambiguous_reset_polarity");
	});

	it("blocks conflicting rates", async () => {
		const { spec, facts, benchmark, doc } = await load();
		const d = clone(doc); d.rates[0]!.every = { value: 1, unit: "s" };
		const a = run(withDoc(spec, d), facts, benchmark);
		expect(a.status).toBe("blocked");
		expect(a.findings.find(f => f.id === "conflicting_rate")!.message).toMatch(/divider 150000000 at 3.333 ns gives one step every 0.49995 s, but the specification states 1 s/);
	});

	it("blocks a duplicate pin and a pin missing from the board facts", async () => {
		const { spec, facts, benchmark, doc } = await load();
		const f = clone(facts); f.facts.find(x => x.id === "led1_pin")!.value = "C9";
		const dup = run(spec, f, benchmark);
		expect(dup.status).toBe("blocked");
		expect(dup.findings.find(x => x.id === "duplicate_pin")!.message).toMatch(/Pin C9 is assigned to led0_pin and led1_pin/);
		const d = clone(doc); d.ports.find(p => p.scope === "top" && p.name === "leds")!.pins![3] = "led4_pin";
		const missing = run(withDoc(spec, d), facts, benchmark);
		expect(missing.findings.find(x => x.id === "unknown_pin")!.message).toBe("port leds uses pin fact led4_pin, which is not in the approved board facts.");
		const g = clone(facts); g.facts.find(x => x.id === "led2_pin")!.value = "ZZZ";
		expect(blockingIds(run(spec, g, benchmark))).toContain("bad_pin_name");
		const noStd = clone(doc); delete noStd.ports.find(p => p.name === "reset_sw")!.ioStandard;
		expect(blockingIds(run(withDoc(spec, noStd), facts, benchmark))).toContain("missing_iostandard");
	});

	it("blocks an incompatible board revision", async () => {
		const { spec, facts, benchmark, doc } = await load();
		const d = clone(doc); d.target.boardRevision = "1.0";
		const a = run(withDoc(spec, d), facts, benchmark);
		expect(a.status).toBe("blocked");
		expect(a.findings.find(f => f.id === "revision_mismatch")!.message).toMatch(/revision 1.0, but the approved board facts are for revision 1.5/);
	});

	it("blocks unmapped top ports, undocumented ties and an unsynchronized reset", async () => {
		const { spec, facts, benchmark, doc } = await load();
		const d = clone(doc);
		delete d.ports.find(p => p.scope === "top" && p.name === "reset_sw")!.pins;
		delete d.ports.find(p => p.name === "en")!.note;
		delete d.resets[1]!.synchronizerStages;
		const ids = blockingIds(run(withDoc(spec, d), facts, benchmark));
		expect(ids).toEqual(expect.arrayContaining(["unmapped_port", "undocumented_tie", "unsynchronized_reset"]));
	});

	it("blocks when a required gate has no mandatory requirement", async () => {
		const { spec, facts, benchmark, doc } = await load();
		const d = clone(doc); d.requirements = d.requirements.filter(r => !("gate" in r.acceptance && r.acceptance.gate === "bitstream"));
		expect(run(withDoc(spec, d), facts, benchmark).findings.find(f => f.id === "gate_uncovered")!.message).toMatch(/required gate bitstream/);
	});
});

describe("requirement identity and hash", () => {
	it("keeps IDs stable across re-parse and unrelated edits, and the hash tracks content", async () => {
		const { spec, doc } = await load();
		const a = parseRequirements(spec, GATES) as any;
		const b = parseRequirements(spec + "\nAn unrelated prose note.\n", GATES) as any;
		expect(b.requirements.map((r: any) => r.id)).toEqual(a.requirements.map((r: any) => r.id));
		expect(b.requirementsHash).toBe(a.requirementsHash);
		const edited = clone(doc); edited.requirements[3]!.statement = "The step after idx 3 is idx 0 (reworded).";
		const c = parseRequirements(withDoc(spec, edited), GATES) as any;
		expect(c.requirements.map((r: any) => r.id)).toEqual(a.requirements.map((r: any) => r.id));
		expect(c.requirementsHash).not.toBe(a.requirementsHash);
		const changed = c.requirements.filter((r: any, i: number) => r.contentHash !== a.requirements[i].contentHash);
		expect(changed.map((r: any) => r.id)).toEqual(["CORE.WRAP"]);
		const reordered = clone(doc); reordered.requirements.reverse();
		expect(requirementsHash(reordered)).toBe(a.requirementsHash);
		const dupe = clone(doc); dupe.requirements[1]!.title = dupe.requirements[0]!.title;
		expect((parseRequirements(withDoc(spec, dupe), GATES) as any).errors.map((e: any) => e.message).join()).toMatch(/duplicate requirement ID CORE.RESET-PRIORITY/);
	});
});

describe("requirements CLI path", () => {
	it("writes requirements.json next to the manifest for a created run and reads only its workspace", async () => {
		const tmp = await mkdtemp(join(tmpdir(), "auto-req-"));
		try {
			const r = await createRun({ benchmarkDir: dir, outDir: join(tmp, "run"), tools: { node: "t" } });
			const a = await analyzeRun(r.runDir);
			expect(a.status).toBe("ready");
			const file = await writeRequirements(r.runDir, a);
			expect(file).toBe(join(r.runDir, "requirements.json"));
			const json = JSON.parse(await readFile(file, "utf8"));
			expect(json.requirementsHash).toBe(a.parsed!.requirementsHash);
			expect(json.status).toBe("ready");
			expect(existsSync(join(r.workspace, "requirements.json"))).toBe(false);
		} finally { await rm(tmp, { recursive: true, force: true }); }
	});
});
