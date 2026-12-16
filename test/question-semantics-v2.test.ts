import { expect, it } from "vitest";
import { readFile, mkdtemp, writeFile, rm } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import os from "node:os";
import { evaluatePwmAnswer } from "../evals/c-series-v2/question-evaluator.ts";

const exec = promisify(execFile);
const fixture = path.resolve("test/fixtures/pwm-question-v2");
const suffix = " The default frame is 256 clocks. Once captured, duty = 0 produces a continuously low output.";

it("preserves the V1 reference while demonstrating its false negative and false positive", async () => {
	const reference = JSON.parse(await readFile("evals/c-series-v2/question-v1-reference.json", "utf8")) as { facts: { patterns: string[] }[] };
	const v1 = (text: string) => reference.facts.every(f => f.patterns.some(p => new RegExp(p, "i").test(text)));
	const equivalent = "The input is captured when the counter reaches its maximum. The registered output uses the capture on the following clock edge." + suffix;
	const incorrect = "The input is captured at rollover. There is a fixed latency of one PWM period plus one clock after any duty change before the output reflects it." + suffix;
	expect(v1(equivalent)).toBe(false); expect(evaluatePwmAnswer(equivalent).pass).toBe(true);
	expect(v1(incorrect)).toBe(true); expect(evaluatePwmAnswer(incorrect).pass).toBe(false);
});

it("establishes default-width capture, registered output and phase-dependent latency by simulation", async () => {
	const dir = await mkdtemp(path.join(os.tmpdir(), "pwm-semantics-"));
	try {
		const source = await readFile(path.join(fixture, "pwm_gen.v"), "utf8");
		const run = async (rtl: string) => {
			await writeFile(path.join(dir, "pwm_gen.v"), rtl);
			await exec("iverilog", ["-g2012", "-s", "timing_tb", "-o", path.join(dir, "sim.vvp"), path.join(dir, "pwm_gen.v"), path.join(fixture, "timing_tb.sv")]);
			return exec("vvp", [path.join(dir, "sim.vvp")]);
		};
		const good = await run(source);
		console.info(good.stdout.trim());
		expect(good.stdout).toContain("latency range=2..257");
		const combinational = source.replace("output reg              pwm_out", "output wire             pwm_out").replace("pwm_out <= 1'b0;", "").replace("pwm_out <= (cnt < duty_q);", "").replace("endmodule", "assign pwm_out = (cnt < duty_q);\nendmodule");
		for (const wrong of [source.replace("if (cnt == {WIDTH{1'b1}}) ", ""), source.replace("cnt == {WIDTH{1'b1}}", "cnt == 0"), source.replace("cnt <= cnt + 1'b1", "cnt = cnt + 1'b1"), combinational]) {
			expect(wrong).not.toBe(source);
			await expect(run(wrong)).rejects.toThrow();
		}
	} finally { await rm(dir, { recursive: true, force: true }); }
}, 30000);

it.each([
	"The input is captured when the counter reaches its maximum. The registered output uses that captured value on the following clock edge.",
	"At terminal count the duty register samples the input; the output register still compares the old values on that edge and uses the sample on the next edge.",
	"Capture occurs at rollover. The output is registered, so the captured value is used starting one clock later.",
	"A new setting affects the output one clock after the maximum-counter capture condition. The output register reads the prior captured value on the capture edge.",
	"The input is sampled at terminal count. The registered output starts using that sample on the clock cycle after the capture.",
	"The input is captured at rollover. The output is not combinational and does not change to the new value on the same capture edge; it uses it on the following clock. The wait depends on counter phase, with a worst-case latency of one period plus one clock.",
])("accepts equivalent capture and registered-output wording: %s", text => {
	expect(evaluatePwmAnswer(text + suffix).pass).toBe(true);
});

it.each([
	"The input is captured at rollover and the output changes immediately on that same capture edge.",
	"A new duty value is captured at every clock edge, regardless of the counter. The registered output follows one edge later.",
	"The input is captured at rollover. There is a fixed latency of one PWM period plus one clock after any duty change before the output reflects it.",
	"Only at rollover is the input captured. The output is combinational and immediately follows the new captured value.",
	"The input is captured at rollover and the registered output uses it on the following edge. Setting duty = 0 immediately forces pwm_out low before capture.",
	"The input is captured at rollover. The registered output uses the captured value on this capture edge; on the following edge it uses the same value again.",
	"Only at rollover is the input captured. The registered output uses it on the following edge. Every input change takes effect exactly one clock later.",
	"The input is captured at rollover. The registered output first uses the sample two clock cycles after capture, rather than on the next edge.",
])("rejects incorrect timing or unconditional updates: %s", text => {
	expect(evaluatePwmAnswer(text + suffix).pass).toBe(false);
});

it("retains the no-edit gate and rejects missing registered-output timing", () => {
	const text = "The input is captured at rollover. The registered output uses it on the next clock." + suffix;
	expect(evaluatePwmAnswer(text, true).pass).toBe(false);
	expect(evaluatePwmAnswer("The input is captured at rollover." + suffix).pass).toBe(false);
});
