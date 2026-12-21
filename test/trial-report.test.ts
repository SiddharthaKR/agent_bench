// REL3-A6 K4: the trial report is read from the saved run and the worker traces, never from the final workflow state alone.
// Fixtures are sanitized structural replays of two real saved runs (see test/fixtures/trial-report). The report is evaluation
// output for the maintainer, not application text, so it is English only in both editions.
import { mkdtemp, mkdir, readFile, rm, writeFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildTrialReport, formatTrialReport, type RunReport, type StepReport } from "../evals/trial-report/report.ts";
import { FINDINGS_BLOCK_START } from "../src/factory/auto.ts";

const FIXTURES = path.join(import.meta.dirname, "fixtures/trial-report");
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true }))); });

type Files = Record<string, unknown>;
async function load(name: string): Promise<Files> { return JSON.parse(await readFile(path.join(FIXTURES, `${name}.json`), "utf8")).files; }
async function materialize(files: Files, omit: (rel: string) => boolean = () => false): Promise<string> {
	const root = await mkdtemp(path.join(tmpdir(), "trial-report-"));
	roots.push(root);
	for (const [rel, body] of Object.entries(files)) {
		if (omit(rel)) continue;
		const file = path.join(root, rel);
		await mkdir(path.dirname(file), { recursive: true });
		await writeFile(file, rel.endsWith(".jsonl") ? (body as unknown[]).map((e) => JSON.stringify(e)).join("\n") + "\n" : JSON.stringify(body));
	}
	return root;
}
async function only(root: string): Promise<RunReport> {
	const report = await buildTrialReport(root);
	expect(report.runs).toHaveLength(1);
	return report.runs[0]!;
}
const step = (run: RunReport, id: string): StepReport => run.steps.find((s) => s.id === id)!;
const rounds = (s: StepReport) => s.attempts.map((a) => a.round);
const statuses = (s: StepReport) => s.attempts.map((a) => a.status);

describe("K4 trial report: failed three-round run", () => {
	it("reports three implement, regression and acceptance rounds, not one attempt", async () => {
		const run = await only(await materialize(await load("failed-three-round")));
		expect(run.status).toBe("failed");
		for (const id of ["implement", "regression", "acceptance"]) expect(rounds(step(run, id))).toEqual([1, 2, 3]);
		expect(statuses(step(run, "regression"))).toEqual(["passed", "passed", "passed"]);
		expect(statuses(step(run, "acceptance"))).toEqual(["failed", "failed", "failed"]);
		expect(step(run, "implement").attemptCount).toBe(3);
		expect(run.resumed).toBe(false);
	});

	it("reports no build or review attempts and keeps the final waiting state", async () => {
		const run = await only(await materialize(await load("failed-three-round")));
		for (const id of ["build", "review"]) {
			expect(step(run, id).attemptCount).toBe(0);
			expect(step(run, id).finalStatus).toBe("waiting");
		}
		expect(run.builds).toBe(0);
		expect(run.reviews).toBe(0);
	});

	it("separates successful edit calls per round and the final candidate from intermediate edits", async () => {
		const run = await only(await materialize(await load("failed-three-round")));
		const attempts = step(run, "implement").attempts;
		expect(attempts.map((a) => a.worker.trace)).toEqual(["ok", "ok", "ok"]);
		expect(attempts.map((a) => (a.worker.trace === "unavailable" ? -1 : a.worker.edits.successful))).toEqual([1, 4, 1]);
		expect(attempts.map((a) => (a.worker.trace === "unavailable" ? -1 : a.worker.edits.intermediate))).toEqual([0, 3, 0]);
		expect(attempts.map((a) => (a.worker.trace === "unavailable" ? -1 : a.worker.edits.final))).toEqual([1, 1, 1]);
	});

	it("counts the engine's findings block in each repair request, apart from the saved step definition", async () => {
		const run = await only(await materialize(await load("failed-three-round")));
		const implement = step(run, "implement");
		expect(implement.findings.inDefinition).toBe(1);
		expect(implement.attempts.map((a) => a.findingsDelivered)).toEqual([1, 1, 1]);
		for (const id of ["testbench", "reproduce", "regression", "acceptance", "build", "review"]) {
			expect(step(run, id).findings.inDefinition).toBe(0);
			expect(step(run, id).attempts.every((a) => a.findingsDelivered === 0)).toBe(true);
		}
		expect(run.independentDeliveries).toEqual([]);
	});

	it("uses the engine's own block marker", () => { expect(FINDINGS_BLOCK_START).toBe("--- Earlier investigation (context only) ---"); });

	it("reports the skipped steps without attempts", async () => {
		const run = await only(await materialize(await load("failed-three-round")));
		for (const id of ["testbench", "reproduce"]) {
			expect(step(run, id).finalStatus).toBe("skipped");
			expect(step(run, id).attemptCount).toBe(0);
		}
		expect(formatTrialReport({ runs: [run] })).toMatch(/testbench: skipped, no attempts/);
	});

	it("prints the rounds, edits and deliveries in text", async () => {
		const text = formatTrialReport(await buildTrialReport(await materialize(await load("failed-three-round"))));
		expect(text).toMatch(/implement: attempts 3 \[r1 passed, r2 passed, r3 passed\]; edits 1\/4\/1 \(intermediate 0\/3\/0\); findings in definition 1, delivered 1\/1\/1/);
		expect(text).toMatch(/acceptance: attempts 3 \[r1 failed, r2 failed, r3 failed\]/);
		expect(text).toMatch(/builds 0, reviews 0/);
	});
});

describe("K4 trial report: passed two-round run", () => {
	it("reports two implement rounds, a first failed acceptance, one build and one review", async () => {
		const run = await only(await materialize(await load("passed-two-round")));
		expect(run.status).toBe("done");
		expect(rounds(step(run, "implement"))).toEqual([1, 2]);
		expect(statuses(step(run, "acceptance"))).toEqual(["failed", "passed"]);
		expect(run.builds).toBe(1);
		expect(run.reviews).toBe(1);
		expect(step(run, "implement").attempts.map((a) => a.findingsDelivered)).toEqual([0, 0]);
		expect(step(run, "review").attempts[0]!.worker.trace).toBe("ok");
	});
});

describe("K4 trial report: damaged evidence", () => {
	it("reports a missing trace folder as unavailable, never as zero deliveries", async () => {
		const root = await materialize(await load("failed-three-round"), (rel) => rel.endsWith("trace.jsonl"));
		const run = await only(root);
		const implement = step(run, "implement");
		expect(implement.attempts.map((a) => a.worker.trace)).toEqual(["unavailable", "unavailable", "unavailable"]);
		expect(implement.attempts.map((a) => a.findingsDelivered)).toEqual([null, null, null]);
		expect(implement.attempts.map((a) => a.round)).toEqual([1, 2, 3]);
		expect(formatTrialReport({ runs: [run] })).toMatch(/delivered unavailable\/unavailable\/unavailable/);
	});

	it("keeps the lines before a trace cut in the middle of a line and marks it truncated", async () => {
		const files = await load("failed-three-round");
		const root = await materialize(files);
		const dir = (await readdir(path.join(root, "runs"))).filter((d) => d.endsWith("-fpga")).sort()[1]!;
		const file = path.join(root, "runs", dir, "trace.jsonl");
		const text = await readFile(file, "utf8");
		const cut = text.indexOf('"run_end"');
		await writeFile(file, text.slice(0, cut + 8));
		const run = await only(root);
		const second = step(run, "implement").attempts[1]!;
		expect(second.worker.trace).toBe("truncated");
		expect(second.worker.trace === "unavailable" ? -1 : second.worker.edits.successful).toBe(4);
		expect(second.findingsDelivered).toBe(1);
		expect(step(run, "implement").attempts[0]!.worker.trace).toBe("ok");
	});

	it("reports findings as unavailable when the trace stops before the first request", async () => {
		const root = await materialize(await load("failed-three-round"));
		const dir = (await readdir(path.join(root, "runs"))).filter((d) => d.endsWith("-fpga")).sort()[0]!;
		const file = path.join(root, "runs", dir, "trace.jsonl");
		const [start = "", request = ""] = (await readFile(file, "utf8")).split("\n");
		await writeFile(file, `${start}\n${request.slice(0, 30)}`);
		const run = await only(root);
		const first1 = step(run, "implement").attempts[0]!;
		expect(first1.findingsDelivered).toBeNull();
		expect(first1.worker.trace).toBe("truncated");
	});

	it("flags a resumed run whose attempts span more than one invocation", async () => {
		const files = await load("failed-three-round");
		const runKey = Object.keys(files).find((k) => k.endsWith("run.json"))!;
		const saved = files[runKey] as { stepAttempts: Record<string, { result: { stepId: string; status: string; round: number } }[]> };
		saved.stepAttempts.implement!.push({ result: { stepId: "implement", status: "passed", round: 1 } });
		const traceKeys = Object.keys(files).filter((k) => k.endsWith("trace.jsonl")).sort();
		files["runs/20261221-000000-fpga/trace.jsonl"] = files[traceKeys[0]!];
		const run = await only(await materialize(files));
		const implement = step(run, "implement");
		expect(implement.attemptCount).toBe(4);
		expect(rounds(implement)).toEqual([1, 2, 3, 1]);
		expect(implement.attempts.map((a) => a.worker.trace)).toEqual(["ok", "ok", "ok", "ok"]);
		expect(run.resumed).toBe(true);
		expect(formatTrialReport({ runs: [run] })).toMatch(/resumed/);
	});

	it("reports a worker that received findings when an independent step should have none", async () => {
		const files = await load("passed-two-round");
		const key = Object.keys(files).find((k) => k.endsWith("verifier/trace.jsonl"))!;
		const trace = files[key] as { type: string; newMessages?: { role: string; content: string }[] }[];
		const req = trace.find((e) => e.type === "request" && e.newMessages)!;
		req.newMessages![1]!.content += `\n${FINDINGS_BLOCK_START}\nx\n--- End of earlier investigation ---`;
		const run = await only(await materialize(files));
		expect(run.independentDeliveries).toEqual([{ step: "review", round: 2, count: 1 }]);
	});
});
