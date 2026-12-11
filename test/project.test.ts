import { describe, expect, it } from "vitest";
import { parseProjectConfig, projectTemplateJson } from "../src/project.ts";

describe("parseProjectConfig", () => {
	it("parses required source facts and an optional command VCD", () => {
		const parsed=parseProjectConfig(JSON.stringify({commands:{sim:{run:"node sim.mjs",vcd:"sim.vcd"}},facts:[{id:"part",source:"checks/build.tcl",pattern:"-part\\s+(\\S+)"}]}));
		expect(parsed.ok).toBe(true);
		if (parsed.ok) { expect(parsed.config.commands[0]?.vcd).toBe("sim.vcd"); expect(parsed.config.facts).toEqual([{id:"part",source:"checks/build.tcl",pattern:"-part\\s+(\\S+)"}]); }
	});

	it("rejects an invalid required fact pattern", () => {
		const parsed=parseProjectConfig(JSON.stringify({facts:[{id:"part",source:"build.tcl",pattern:"("}]}));
		expect(parsed.ok).toBe(false);
	});

	it("parses both object and shorthand command forms", () => {
		const raw = JSON.stringify({
			commands: {
				sim: { run: "xsim top -runall", label: "Sim", seconds: 300 },
				lint: "verilator --lint-only top.sv",
			},
			agentTools: ["sim"],
		});
		const res = parseProjectConfig(raw);
		expect(res).toEqual({
			ok: true,
			config: {
				commands: [
					{ name: "sim", run: "xsim top -runall", label: "Sim", seconds: 300, agentTool: true },
					{ name: "lint", run: "verilator --lint-only top.sv", label: "lint", seconds: 600, agentTool: false },
				],
				agentTools: ["sim"],
			},
		});
	});

	it("rejects bad command names", () => {
		const res = parseProjectConfig(JSON.stringify({ commands: { BadName: "echo hi" } }));
		expect(res.ok).toBe(false);
		if (!res.ok) expect(res.error).toMatch(/BadName/);
	});

	it("rejects missing or empty run", () => {
		const res = parseProjectConfig(JSON.stringify({ commands: { sim: { label: "Sim" } } }));
		expect(res.ok).toBe(false);
		if (!res.ok) expect(res.error).toMatch(/run/i);
	});

	it("defaults seconds to 600 and caps at 7200", () => {
		const res = parseProjectConfig(JSON.stringify({
			commands: {
				a: { run: "echo a" },
				b: { run: "echo b", seconds: 99999 },
			},
		}));
		expect(res.ok).toBe(true);
		if (res.ok) {
			expect(res.config.commands[0]?.seconds).toBe(600);
			expect(res.config.commands[1]?.seconds).toBe(7200);
		}
	});

	it("rejects broken JSON with a clear error", () => {
		const res = parseProjectConfig("{ bad json");
		expect(res.ok).toBe(false);
		if (!res.ok) expect(res.error.length).toBeGreaterThan(0);
	});

	it("provides a valid Vivado/Vitis example template", () => {
		const tpl = projectTemplateJson();
		const res = parseProjectConfig(tpl);
		expect(res.ok).toBe(true);
		if (res.ok) {
			expect(res.config.commands.map((c) => c.name)).toEqual(["sim", "synth", "timing", "hls", "plot", "doca"]);
		}
	});
});

describe("requiredChecks", () => {
	it("parses declared required check kinds and rejects unknown ones", () => {
		const ok = parseProjectConfig(JSON.stringify({ commands: {}, requiredChecks: ["compile", "timing"] }));
		expect(ok).toMatchObject({ ok: true, config: { requiredChecks: ["compile", "timing"] } });
		expect(parseProjectConfig(JSON.stringify({ commands: {}, requiredChecks: ["nope"] })).ok).toBe(false);
		expect(parseProjectConfig(JSON.stringify({ commands: {} }))).toMatchObject({ ok: true, config: { commands: [] } });
	});
});

describe("HLS launcher", () => {
	it("prefers vitis-run when vitis_hls is absent", async () => {
		const { chooseHlsLauncher } = await import("../src/command-presets.ts");
		expect(chooseHlsLauncher((c) => c === "vitis_hls" || c === "vitis-run")).toBe("vitis_hls -f");
		expect(chooseHlsLauncher((c) => c === "vitis-run")).toBe("vitis-run --mode hls --tcl");
		expect(chooseHlsLauncher(() => false)).toBe("vitis-run --mode hls --tcl");
	});
});
