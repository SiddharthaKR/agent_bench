import { expect, it } from "vitest";
import { buildWalkthrough } from "../src/walkthrough.ts";
import type { SessionEvent } from "../src/shared/api.ts";
import { mkdtempSync, mkdirSync, writeFileSync, cpSync, rmSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach } from "vitest";
import { captureBuildInputs, buildJobEvidence } from "../src/fpga/build-evidence.ts";
import { vivadoJob, readJob, setJob, type JobRecord } from "../src/tools/vivado_job.ts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function fixture(state: string = "succeeded", attempt = 1) {
	const ws = mkdtempSync(path.join(tmpdir(), "build-evidence-")); dirs.push(ws);
	writeFileSync(path.join(ws, "top.sv"), "module top; endmodule");
	writeFileSync(path.join(ws, "board.xdc"), "create_clock -period 10 [get_ports clk]");
	const dir = path.join(ws, `runs/vivado_build/top/attempts/${attempt}`); mkdirSync(dir, { recursive: true });
	cpSync(path.resolve("test/fixtures/autonomous/vivado-good"), dir, { recursive: true });
	writeFileSync(path.join(dir, "top.bit"), "fresh bitstream");
	const inputs = captureBuildInputs(ws, ["top.sv", "board.xdc"]);
	const rec = { id: `top-${attempt}`, top: "top", part: "xcku5p-ffvb676-2-e", attempt, target: "bitstream", stage: "bitstream", state, startedAt: "2026-12-15T01:00:00Z", endedAt: "2026-12-15T02:00:00Z", pid: null, dir: `runs/vivado_build/top/attempts/${attempt}`, inputHashes: inputs };
	writeFileSync(path.join(dir, "build.json"), JSON.stringify({ ...rec, artifactHashes: captureBuildInputs(dir, readdirSync(dir)), ok: true, stage: "bitstream", sources: ["top.sv"], xdc: "board.xdc", bitstream: { path: `${rec.dir}/top.bit`, bytes: 15 } }));
	return { ws, dir, rec };
}
it.each(["queued", "running", "cancelled", "interrupted", "failed"])("%s cannot establish success", state => {
	const { ws, dir, rec } = fixture(state);
	expect(buildJobEvidence(ws, dir, rec as any).status).toBe(state === "failed" ? "failed" : ["queued", "running"].includes(state) ? "pending" : "incomplete");
});
it("evaluates successful completion using this attempt's reports", () => {
	const { ws, dir, rec } = fixture();
	expect(buildJobEvidence(ws, dir, rec as any).status).toBe("passed");
	writeFileSync(path.join(dir, "drc.rpt"), "");
	expect(buildJobEvidence(ws, dir, rec as any).status).toBe("incomplete");
});
it("accepts the latest-attempt display alias while verifying the attempt's own bitstream", () => {
	const { ws, dir, rec } = fixture();
	const record = JSON.parse(readFileSync(path.join(dir, "build.json"), "utf8"));
	record.bitstream.path = "runs/vivado_build/top/top.bit";
	writeFileSync(path.join(dir, "build.json"), JSON.stringify(record));
	expect(buildJobEvidence(ws, dir, rec as any).status).toBe("passed");
});
it("modified reports and bitstreams cannot inherit a completed verdict", () => {
	for (const file of ["top.bit", "timing_summary.rpt", "utilization.rpt"]) {
		const { ws, dir, rec } = fixture();
		writeFileSync(path.join(dir, file), "replacement");
		expect(buildJobEvidence(ws, dir, rec as any).status).toBe("incomplete");
	}
});
it("partial persisted manifests cannot certify the design or an unbound artifact", () => {
	for (const mode of ["inputs", "artifact"]) {
		const { ws, dir, rec } = fixture();
		const record = JSON.parse(readFileSync(path.join(dir, "build.json"), "utf8"));
		if (mode === "inputs") { rec.inputHashes = {}; record.inputHashes = {}; }
		else delete record.artifactHashes["top.bit"];
		writeFileSync(path.join(dir, "build.json"), JSON.stringify(record));
		expect(buildJobEvidence(ws, dir, rec as any).status).toBe("incomplete");
	}
});
it("quoted include changes invalidate the launched design revision", () => {
	const { ws, dir, rec } = fixture();
	writeFileSync(path.join(ws, "top.sv"), '`include "defs.svh"\nmodule top; endmodule');
	writeFileSync(path.join(ws, "defs.svh"), '`define N 1');
	const inputHashes = captureBuildInputs(ws, ["top.sv", "board.xdc"]);
	const record = JSON.parse(readFileSync(path.join(dir, "build.json"), "utf8"));
	writeFileSync(path.join(dir, "build.json"), JSON.stringify({ ...record, inputHashes }));
	writeFileSync(path.join(ws, "defs.svh"), '`define N 2');
	expect(buildJobEvidence(ws, dir, { ...rec, inputHashes } as any).status).toBe("stale");
});
it("ignores include examples in HDL comments when capturing the input closure", () => {
	const { ws } = fixture();
	writeFileSync(path.join(ws, "top.sv"), '// `include "missing.svh"\nmodule top; endmodule');
	expect(Object.keys(captureBuildInputs(ws, ["top.sv"]))).toEqual(["top.sv"]);
});
it("changed inputs and superseded attempts are stale", () => {
	const { ws, dir, rec } = fixture();
	writeFileSync(path.join(ws, "top.sv"), "changed");
	expect(buildJobEvidence(ws, dir, rec as any).status).toBe("stale");
	const next = fixture();
	mkdirSync(path.join(next.ws, "runs/vivado_build/top/attempts/2"));
	expect(buildJobEvidence(next.ws, next.dir, next.rec as any).status).toBe("stale");
});
it.each(["id", "attempt", "top", "part", "startedAt", "inputHashes"])("rejects a mismatched %s in completed evidence", key => {
	const { ws, dir, rec } = fixture();
	expect(buildJobEvidence(ws, dir, { ...rec, [key]: "wrong" } as any).status).toBe("incomplete");
});
it.each(["failed", "cancelled", "interrupted", "succeeded"])("a successful status query preserves the %s engineering outcome after restart", async state => {
	const { ws, dir, rec } = fixture(state);
	writeFileSync(path.join(dir, "job.json"), JSON.stringify(rec));
	const out = await vivadoJob.run({ action: "status", job: rec.id }, { workspace: ws, commands: { compile: [], simulate: [] }, exec: async () => { throw new Error("unexpected execution"); } });
	expect(out.ok).toBe(true);
	const event: SessionEvent = { type: "step", id: "status", tool: "vivado_job", target: rec.id, status: "ok", thinking: "", call: "action: status", result: out.text, buildEvidence: out.buildEvidence };
	const walkthrough = buildWalkthrough({ id: "w", events: [edit, event], modelCalls: 0, seconds: 0, requiredChecks: ["implementation", "timing"] });
	expect(walkthrough?.verification).toBe(state === "succeeded" ? "passed" : state === "failed" ? "failed" : "incomplete");
});
it("cannot cancel an unrelated live pid recovered from a job file", async () => {
	const { ws, dir, rec } = fixture("running");
	writeFileSync(path.join(dir, "job.json"), JSON.stringify({ ...rec, pid: process.pid }));
	const out = await vivadoJob.run({ action: "cancel", job: rec.id }, { workspace: ws, commands: { compile: [], simulate: [] }, exec: async () => { throw new Error("unexpected execution"); } });
	expect(out.ok).toBe(false);
	expect(out.text).toContain("does not own");
});
it("concurrent status readers never see a partially written job record", async () => {
	const { dir, rec } = fixture("running");
	await setJob(dir, rec as JobRecord);
	let done = false, missing = 0;
	const writes = Promise.all(Array.from({ length: 40 }, (_, n) => setJob(dir, { ...rec, summary: `${n}:${"x".repeat(100000)}` } as JobRecord))).finally(() => { done = true; });
	const deadline = Date.now() + 10000;
	while (!done && Date.now() < deadline) { if (!readJob(dir)) missing++; await new Promise(r => setTimeout(r, 1)); }
	await writes;
	expect(missing).toBe(0);
});

const edit: SessionEvent = { type: "step", id: "edit", tool: "write_file", target: "board.xdc", status: "ok", thinking: "", call: "", result: "Saved" };
it("a successful background submission never verifies implementation or timing", () => {
	const submission: SessionEvent = { type: "step", id: "build", tool: "vivado_build", target: "top", status: "ok", thinking: "", call: "stage: bitstream\nxdc: board.xdc", result: "Started background job top-1 (attempt 1, stage bitstream, up to 900 s)." };
	const result = buildWalkthrough({ id: "w", events: [edit, submission], modelCalls: 0, seconds: 0, requiredChecks: ["implementation", "timing"] });
	expect(result?.evidence?.checks.every(c => c.status !== "pass")).toBe(true);
	expect(result?.verification).toBe("incomplete");
});
