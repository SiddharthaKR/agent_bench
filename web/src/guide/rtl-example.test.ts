import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { createElement, createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseProjectConfig } from "../../../src/project.ts";
import ContextualTutorial from "./ContextualTutorial.tsx";
import { freeRtlTutorialFolder, RTL_TUTORIAL_FILES, RTL_TUTORIAL_FOLDER_BASE } from "./rtl-example.ts";
import { CONTEXTUAL_TUTORIALS, tutorialTargetIds } from "./contextual-tutorials.ts";

function hasIverilog(): boolean {
	try { execFileSync("iverilog", ["-V"], { stdio: "ignore" }); return true; } catch { return false; }
}

it("provides a self-contained counter project whose sim command writes a VCD", () => {
	expect(RTL_TUTORIAL_FILES).toHaveProperty("README.md");
	expect(RTL_TUTORIAL_FILES).toHaveProperty("counter.v");
	expect(RTL_TUTORIAL_FILES).toHaveProperty("tb_counter.v");
	expect(RTL_TUTORIAL_FILES["tb_counter.v"]).toContain('$dumpfile("counter.vcd")');
	expect(RTL_TUTORIAL_FILES["tb_counter.v"]).toContain("$dumpvars(0, tb_counter)");
	const project = parseProjectConfig(RTL_TUTORIAL_FILES["project.json"]!);
	expect(project.ok).toBe(true);
	if (project.ok) expect(project.config.commands.find((command) => command.name === "sim")?.run).toContain("vvp counter.out");
});

it("chooses an unused waveform example folder without replacing an existing one", () => {
	expect(freeRtlTutorialFolder(() => false)).toBe(RTL_TUTORIAL_FOLDER_BASE);
	expect(freeRtlTutorialFolder((name) => name === RTL_TUTORIAL_FOLDER_BASE || name === `${RTL_TUTORIAL_FOLDER_BASE}-2`)).toBe(`${RTL_TUTORIAL_FOLDER_BASE}-3`);
});

it.runIf(hasIverilog())("the manual sim command generates the counter VCD", () => {
	const folder = mkdtempSync(path.join(os.tmpdir(), "rtl-wave-example-"));
	try {
		for (const name of ["counter.v", "tb_counter.v"]) writeFileSync(path.join(folder, name), RTL_TUTORIAL_FILES[name]!);
		execFileSync("iverilog", ["-g2012", "-o", "counter.out", "counter.v", "tb_counter.v"], { cwd: folder });
		execFileSync("vvp", ["counter.out"], { cwd: folder });
		expect(existsSync(path.join(folder, "counter.vcd"))).toBe(true);
	} finally {
		rmSync(folder, { recursive: true, force: true });
	}
});

it("guides users through explicit preparation, manual simulation, and waveform inspection", () => {
	expect(tutorialTargetIds("rtl")).toEqual(["rtl-run-sim", "network-files", "rtl-wave-view", "rtl-wave-signals", "rtl-wave-cursor", "rtl-wave-values", "rtl-open-gtkwave"]);
	const copy = CONTEXTUAL_TUTORIALS.rtl.map((step) => `${step.body}\n${step.code ?? ""}`).join("\n");
	expect(copy).toContain("never runs the command");
	expect(copy).toMatch(/fixed-point/i);
	expect(copy).toContain("Open in GTKWave");
});

it("shows an explicit create action before preparing the practice files", () => {
	let prepared = false;
	const html = renderToStaticMarkup(createElement(ContextualTutorial, {
		kind: "rtl",
		onClose: () => {},
		rootRef: createRef<HTMLElement>(),
		onPrepareExample: () => { prepared = true; },
	}));
	expect(html).toContain("Create example");
	expect(prepared).toBe(false);
});
