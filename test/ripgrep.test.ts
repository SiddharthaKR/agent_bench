import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { ripgrepCandidates, ripgrepNeedle } from "../src/tools/ripgrep.ts";

const folders: string[] = [];
afterEach(async () => { for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true }); });

it("accelerates only patterns whose fixed-text prefilter cannot miss a JavaScript match", () => {
	expect(ripgrepNeedle("data[7]", true, false)).toBe("data[7]");
	expect(ripgrepNeedle("foo(", false, false)).toBe("foo(");
	expect(ripgrepNeedle("信号", false, false)).toBe("信号");
	for (const pattern of ["\\bvalid\\s*=", "a|b", "^", "a\nb", "\ufffd", "😀"]) expect(ripgrepNeedle(pattern, false, false)).toBeUndefined();
	expect(ripgrepNeedle("clock", true, true)).toBeUndefined();
});

it("falls back when ripgrep is missing or a request was cancelled", async () => {
	expect(await ripgrepCandidates(["a.sv"], "x", { cwd: tmpdir(), executable: path.join(tmpdir(), "absent-rg-executable"), deadline: Date.now() + 1000 })).toBeUndefined();
	const controller = new AbortController(); controller.abort();
	expect(await ripgrepCandidates(["a.sv"], "x", { cwd: tmpdir(), signal: controller.signal, deadline: Date.now() + 1000 })).toBeUndefined();
});

let installed = false;
try { installed = execFileSync("rg", ["--version"], { windowsHide: true }).toString().startsWith("ripgrep "); } catch { /* optional dependency */ }
it.skipIf(!installed)("uses argv, disables user config, and handles Japanese names, spaces, dash names and NUL data", async () => {
	const cwd = await mkdtemp(path.join(tmpdir(), "rg-実測-")); folders.push(cwd);
	await writeFile(path.join(cwd, "日本 語.sv"), "wire 信号;\n");
	await writeFile(path.join(cwd, "-danger.sv"), "wire 信号;\0\n");
	await writeFile(path.join(cwd, "other.sv"), "wire other;\n");
	const matches = await ripgrepCandidates(["日本 語.sv", "-danger.sv", "other.sv"], "信号", { cwd, deadline: Date.now() + 5000 });
	expect([...matches!].sort()).toEqual(["-danger.sv", "日本 語.sv"]);
	expect(await ripgrepCandidates(["other.sv"], "--pre=anything", { cwd, deadline: Date.now() + 5000 })).toEqual(new Set());
});
