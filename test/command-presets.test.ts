import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { installPreset, templates } from "../src/command-presets.ts";
import { ja } from "../web/src/ja.ts";

const dirs: string[] = [];
afterEach(async () => { while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true }); });

async function installed(name: string): Promise<string> {
	const dir = await mkdtemp(path.join(os.tmpdir(), "presets-"));
	dirs.push(dir);
	await installPreset(dir, name);
	return readFile(path.join(dir, "scripts/agentbench", `${name}.tcl`), "utf8");
}

describe("block design presets", () => {
	it("offers bd_info and bd_apply next to validate_bd as Vivado batch commands", () => {
		for (const name of ["bd_info", "bd_apply", "validate_bd"]) {
			expect(templates.find((t) => t.name === name)?.run).toBe(`vivado -mode batch -source scripts/agentbench/${name}.tcl`);
		}
	});

	it("bd_info opens the design and writes a short summary of cells, debug cores, clocks and streams", async () => {
		const script = await installed("bd_info");
		expect(script).toMatch(/open_project \$project\nopen_bd_design \[get_files \$\{bd_name\}\.bd\]/);
		for (const section of ["== Cells", "== Debug cores", "== Clock nets", "== AXI4-Stream nets"]) expect(script).toContain(section);
		expect(script).toContain("reports/bd_info.txt");
		expect(script).not.toMatch(/save_bd_design|create_bd_cell|delete_bd_objs/);
	});

	it("bd_apply runs only the change script on the opened design, then validates and saves it", async () => {
		const script = await installed("bd_apply");
		const order = ["open_bd_design", "source $_change", "validate_bd_design", "save_bd_design"].map((s) => script.indexOf(s));
		expect(order.every((i) => i >= 0)).toBe(true);
		expect([...order].sort((a, b) => a - b)).toEqual(order);
		expect(script).toContain("scripts/bd_change.tcl");
		expect(script).toMatch(/if \{!\[file exists \$_change\]\} \{ error /);
	});

	it("validate_bd and report_timing write whole JSON objects, as their readers expect", async () => {
		const validate = await installed("validate_bd");
		expect(validate).toContain('proc _obj {s} { return "\\{$s\\}" }');
		expect(validate).toContain("lappend _segs [_obj [format");
		expect(validate).toContain('puts $_fp [_obj "\\"segments\\":\\[[join $_segs ,]\\]"]');
		expect(validate).not.toContain('format {"segments":');
		const timing = await installed("report_timing");
		expect(timing).toContain("lappend out [_obj [format");
		expect(timing).toContain("puts $_fp [_obj [format {\"part\":");
		expect(timing).not.toContain("-unconstrained");
	});

	it("has a Japanese label for every preset", () => {
		expect(templates.filter((t) => !ja[t.label]).map((t) => t.label)).toEqual([]);
	});
});
