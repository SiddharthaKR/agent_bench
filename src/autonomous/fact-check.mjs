// Deterministic fact checks for autonomous design (A3 open hook): divider_rate and reset_synchronizer.
// Plain ESM with no imports from the harness. The same file runs inside a run workspace (copied as checks/fact_check.mjs, driver:
// `node checks/fact_check.mjs <check>`, reading the frozen checks/<check>.check.json) and in the evaluator's validation against
// the control and wrong variants, so one rule set decides both. It holds no task logic: every value comes from the contract.
//
// divider_rate: the harness derives from approved facts (clock period) and the spec's declared rate the step time the divider must give.
//   The design's ACTUAL divider is read by elaborating the design: a generated probe instantiates the top and prints the elaborated
//   parameter by hierarchical reference. Elaboration is the least brittle source: it sees defaults, overrides, localparams and
//   constant expressions, where scanning the RTL text or trusting the plan would miss an override.
// reset_synchronizer: a behavioural probe. A generated bench drives the top-level asynchronous reset input at two clock phases and
//   watches the core reset. Reset must reach the core, must release only after at least N clock edges, and every release must change
//   on a clock edge (a raw bypass or a missing synchronizer releases between edges). A structural netlist check would need Yosys
//   (not installed on Windows here); the probe uses only Icarus, the simulator every gate already depends on.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { resolveIcarus } from "./checker-contract.mjs";

export const FACT_CHECKS = ["divider_rate", "reset_synchronizer"];

function compileAndRun(source, contract, cwd, tools, timeoutSec = 60) {
	const tmp = mkdtempSync(join(tmpdir(), "factchk-"));
	try {
		const probe = join(tmp, "probe.sv");
		const image = join(tmp, "image.vvp");
		writeFileSync(probe, source);
		const c = spawnSync(tools.iverilog, ["-g2012", "-s", "ab_probe", "-o", image, ...contract.sources, probe], { cwd, encoding: "utf8", timeout: timeoutSec * 1000, windowsHide: true });
		const compileOut = `${c.stdout ?? ""}${c.stderr ?? ""}`;
		if (c.error || c.status !== 0) return { ok: false, output: compileOut || String(c.error ?? ""), stage: "compile" };
		const r = spawnSync(tools.vvp, [image], { cwd, encoding: "utf8", timeout: timeoutSec * 1000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
		if (r.error) return { ok: false, output: String(r.error), stage: "run" };
		return { ok: true, output: `${r.stdout ?? ""}${r.stderr ?? ""}` };
	} finally { rmSync(tmp, { recursive: true, force: true }); }
}
const firstError = (out) => out.split(/\r?\n/).find(l => /error|syntax|unable|not found|unknown/i.test(l))?.slice(0, 200) ?? out.slice(0, 200);

/** The rate each declared divider must give, checked against what elaboration says the design actually has. */
export function checkDividerRate(contract, { cwd = process.cwd(), tools = resolveIcarus() } = {}) {
	const problems = [], notes = [];
	const missing = contract.sources.filter(f => !existsSync(join(cwd, f)));
	if (missing.length) return { ok: false, problems: [`design files missing: ${missing.join(", ")}`], notes };
	for (const rate of contract.rates) {
		const probe = `module ab_probe;\n\t${contract.top} dut();\n\tinitial begin #1 $display("AB_PARAM %0d", dut.${rate.instance}.${rate.parameter}); $finish; end\nendmodule\n`;
		const run = compileAndRun(probe, contract, cwd, tools);
		if (!run.ok) { problems.push(`${rate.name}: cannot read ${rate.instance}.${rate.parameter} by elaborating ${contract.top} (${run.stage}: ${firstError(run.output)}). The design must instantiate ${rate.instance} with a ${rate.parameter} parameter.`); continue; }
		const m = /^AB_PARAM\s+(-?\d+)\s*$/m.exec(run.output);
		if (!m) { problems.push(`${rate.name}: elaboration printed no value for ${rate.instance}.${rate.parameter}: ${run.output.slice(0, 120)}`); continue; }
		const divider = Number(m[1]);
		const actual = divider * rate.clockPeriodNs * 1e-9;
		const err = Math.abs(actual - rate.expectedSeconds) / rate.expectedSeconds;
		const wantDivider = rate.expectedSeconds / (rate.clockPeriodNs * 1e-9);
		const text = `${rate.name}: ${rate.instance}.${rate.parameter} = ${divider} at ${rate.clockPeriodNs} ns (${rate.clock}) gives one step every ${actual.toPrecision(6)} s; the specification requires ${rate.expectedSeconds} s (tolerance ${(rate.tolerance * 100).toFixed(2)}%, ${Math.round(wantDivider)} cycles).`;
		if (err > rate.tolerance) problems.push(`${text} Off by ${(err * 100).toFixed(2)}%.`);
		else notes.push(text);
		if (rate.plannedDivider !== undefined && rate.plannedDivider !== divider) notes.push(`${rate.name}: the plan lists ${rate.plannedDivider} but the design elaborates ${divider}; the elaborated value is the one judged.`);
	}
	return { ok: problems.length === 0, problems, notes };
}

function resetProbe(c, r) {
	const T = 10;
	const sw = r.polarity === "high" ? 1 : 0, swOff = 1 - sw;
	const obsOn = r.obsActive === "high" ? 1 : 0, obsOff = 1 - obsOn;
	const clocks = c.clockPorts.length > 1 ? `.${c.clockPorts[0]}(clk_p), .${c.clockPorts[1]}(clk_n)` : `.${c.clockPorts[0]}(clk_p)`;
	return `\`timescale 1ns/1ps
module ab_probe;
	reg clk_p = 1'b0; wire clk_n = ~clk_p; reg sw = 1'b${swOff};
	always #${T / 2} clk_p = ~clk_p;
	${c.top} dut(${clocks}, .${r.port}(sw));
	wire obs = dut.${r.observe};
	realtime last_pos = -1.0, t_dea = 0; integer edges = 0, async_rel = 0, async_ass = 0, since = 0;
	always @(posedge clk_p) begin last_pos = $realtime; edges = edges + 1; end
	always @(obs) if ($time > 0) begin
		if (obs === 1'b${obsOff} && $realtime != last_pos) async_rel = async_rel + 1;
		if (obs === 1'b${obsOn} && $realtime != last_pos) async_ass = async_ass + 1;
	end
	task automatic release_at(input real phase, input integer tag);
		integer seen, base, k;
		begin
			#1.3 sw = 1'b${sw};
			repeat (8) @(posedge clk_p);
			#0.5 if (obs !== 1'b${obsOn}) $display("AB_ASSERT tag=%0d held=0 obs=%b", tag, obs); else $display("AB_ASSERT tag=%0d held=1", tag);
			@(posedge clk_p); #(phase);
			sw = 1'b${swOff}; base = edges; seen = -1;
			for (k = 0; k < 40 && seen < 0; k = k + 1) begin
				if (obs === 1'b${obsOff}) seen = edges - base;
				else @(negedge clk_p);
			end
			if (seen < 0) $display("AB_RELEASE tag=%0d edges=-1", tag); else $display("AB_RELEASE tag=%0d edges=%0d", tag, seen);
			repeat (4) @(posedge clk_p);
		end
	endtask
	initial begin
		repeat (4) @(posedge clk_p);
		release_at(${(T * 0.35).toFixed(3)}, 1);
		release_at(${(T * 0.8).toFixed(3)}, 2);
		$display("AB_ASYNC release=%0d assert=%0d", async_rel, async_ass);
		$finish;
	end
endmodule
`;
}

/** Reset must arrive, release after at least N clock edges and only on a clock edge. */
export function checkResetSynchronizer(contract, { cwd = process.cwd(), tools = resolveIcarus() } = {}) {
	const problems = [], notes = [];
	const missing = contract.sources.filter(f => !existsSync(join(cwd, f)));
	if (missing.length) return { ok: false, problems: [`design files missing: ${missing.join(", ")}`], notes };
	for (const r of contract.resets) {
		const run = compileAndRun(resetProbe(contract, r), contract, cwd, tools);
		if (!run.ok) { problems.push(`${r.name}: cannot probe ${r.port} -> ${r.observe} (${run.stage}: ${firstError(run.output)}). The design must keep the hierarchy ${r.observe} and the port ${r.port}.`); continue; }
		const out = run.output;
		const held = [...out.matchAll(/AB_ASSERT tag=(\d) held=(\d)/g)];
		const rel = [...out.matchAll(/AB_RELEASE tag=(\d) edges=(-?\d+)/g)].map(m => Number(m[2]));
		const asy = /AB_ASYNC release=(\d+) assert=(\d+)/.exec(out);
		if (held.length !== 2 || rel.length !== 2 || !asy) { problems.push(`${r.name}: the probe did not complete: ${out.slice(0, 160)}`); continue; }
		if (held.some(h => h[2] !== "1")) problems.push(`${r.name}: holding ${r.port} ${r.polarity} did not drive ${r.observe} active, so the reset never reaches the core.`);
		const worst = Math.min(...rel);
		if (rel.some(e => e < 0)) problems.push(`${r.name}: ${r.observe} never released after ${r.port} went inactive.`);
		else if (worst < r.stages) problems.push(`${r.name}: ${r.port} reaches ${r.observe} after ${worst} clock edge(s) when it releases (${rel.join(", ")} at the two probed phases); the specification requires a synchronizer of at least ${r.stages} stages, so at least ${r.stages} edges.`);
		if (Number(asy[1]) > 0) problems.push(`${r.name}: ${r.observe} released ${asy[1]} time(s) between clock edges: the release is asynchronous, so ${r.port} reaches clocked logic without passing through the synchronizer.`);
		if (!problems.some(p => p.startsWith(`${r.name}:`))) notes.push(`${r.name}: ${r.port} releases ${r.observe} after ${rel.join(" and ")} clock edges (needs >= ${r.stages}), every release on a clock edge; assertion ${Number(asy[2]) > 0 ? "is asynchronous" : "is synchronous"}.`);
	}
	return { ok: problems.length === 0, problems, notes };
}

export function runFactCheck(contract, options) {
	if (contract.check === "divider_rate") return checkDividerRate(contract, options);
	if (contract.check === "reset_synchronizer") return checkResetSynchronizer(contract, options);
	return { ok: false, problems: [`unknown fact check ${contract.check}`], notes: [] };
}

// Driver: node checks/fact_check.mjs <check>
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const name = process.argv[2] ?? "";
	if (!/^[a-z0-9_]+$/.test(name) || !existsSync(`checks/${name}.check.json`)) { console.error(`ERROR: no frozen fact-check contract for "${name}".`); process.exit(1); }
	const contract = JSON.parse(readFileSync(`checks/${name}.check.json`, "utf8"));
	const r = runFactCheck(contract);
	for (const n of r.notes) console.log(n);
	for (const p of r.problems) console.log("ERROR: " + p);
	if (!r.ok) process.exit(1);
	console.log(`FACT_CHECK ok check=${name}`);
}
