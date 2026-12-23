import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { namesMatching, searchCode } from "../src/tools/search_code.ts";
import type { ToolContext } from "../src/types.ts";

// RV2 (chain-11 t01, all three runs): a search for a term inside one deep generated file listed names only under that
// file's grandparent, where none match, so names that carry the answer never appeared. With no text match and no name
// nearby, the name scan climbs one enclosing folder at a time, never to the project root; copies merge into one name.
let ws: string;
const put = async (rel: string, text = "x\n") => {
	await fs.mkdir(path.dirname(path.join(ws, rel)), { recursive: true });
	await fs.writeFile(path.join(ws, rel), text);
};
const search = (args: Record<string, string>) => searchCode.run(args, { workspace: ws } as ToolContext);
const nameLine = (text: string) => text.split("\n").find((l) => /whose names match/.test(l)) ?? "";

beforeEach(async () => { ws = await fs.mkdtemp(path.join(os.tmpdir(), "rv2-names-")); });
afterEach(() => fs.rm(ws, { recursive: true, force: true }));

describe("RV2 file names in every relevant search", () => {
	it("climbs from a deep file two and four folders up until names match", async () => {
		// An unrelated layout: a motor controller whose PWM tables exist only as file names.
		await put("hw/ctrl/gen/ip/core/cfg/core.xml", "<core/>\n");
		await put("hw/ctrl/gen/tables/PWM_20k.csv");
		const two = await search({ pattern: "PWM", path: "hw/ctrl/gen/ip/core/cfg/core.xml" });
		expect(two.text).toContain("No matches for PWM");
		expect(nameLine(two.text)).toBe("Files under hw/ctrl/gen whose names match PWM: hw/ctrl/gen/tables/PWM_20k.csv.");
		await fs.rm(path.join(ws, "hw/ctrl/gen/tables"), { recursive: true });
		await put("hw/tables/PWM_40k.csv");
		const four = await search({ pattern: "PWM", path: "hw/ctrl/gen/ip/core/cfg/core.xml" });
		expect(nameLine(four.text)).toBe("Files under hw whose names match PWM: hw/tables/PWM_40k.csv.");
	});
	it("merges copies in three folders into one name and caps after merging", async () => {
		for (const dir of ["a/files", "b/files", "c/files"]) await put(`proj/${dir}/PWM_20k.csv`);
		for (let i = 0; i < 14; i++) await put(`proj/tables/PWM_${String(i).padStart(2, "0")}.csv`);
		await put("proj/src/drive.c", "int main(void) { return 0; }\n");
		const line = nameLine((await search({ pattern: "PWM", path: "proj/src/drive.c" })).text);
		expect(line).toContain("proj/a/files/PWM_20k.csv (also in 2 other folders)");
		expect(line.match(/PWM_20k\.csv/g)).toHaveLength(1);
		expect(line.match(/\.csv/g)).toHaveLength(12);
		expect(line).toMatch(/, \.\.\. \(3 more names\)\.$/);
		expect(line).not.toContain("can carry");
	});
	it("lists nothing when no name matches anywhere, and never a name found only at the project root", async () => {
		await put("proj/deep/inner/main.c", "int x;\n");
		expect(nameLine((await search({ pattern: "PWM", path: "proj/deep/inner/main.c" })).text)).toBe("");
		await put("PWM_root.csv");
		const text = (await search({ pattern: "PWM", path: "proj/deep/inner/main.c" })).text;
		expect(text).not.toContain("PWM_root");
		expect(nameLine(text)).toBe("");
	});
	it("does not climb when the text search matched, and applies the glob to names", async () => {
		await put("proj/deep/inner/main.c", "// PWM setup\n");
		await put("proj/tables/PWM_20k.csv");
		await put("proj/deep/PWM_notes.c");
		await put("proj/deep/inner/data.csv", "1,2\n");
		const hit = (await search({ pattern: "PWM", path: "proj/deep/inner/main.c" })).text;
		expect(hit).toContain("main.c:1:");
		expect(nameLine(hit)).toBe("Files under proj/deep whose names match PWM: proj/deep/PWM_notes.c.");
		const globbed = (await search({ pattern: "PWM", path: "proj/deep/inner", glob: "*.csv" })).text;
		expect(globbed).not.toContain("PWM_notes.c");
		expect(nameLine(globbed)).toBe("Files under proj whose names match PWM: proj/tables/PWM_20k.csv.");
	});
	it("says when the name scan stopped at its time or entry limit", async () => {
		for (let i = 0; i < 30; i++) await put(`proj/many/f${i}.txt`);
		await put("proj/x/PWM.csv");
		expect(await namesMatching("proj/many/f0.txt", false, /PWM/, ws, { climb: true, limits: { entries: 10 } })).toBe("No file names under proj matched PWM before the name scan stopped after 10 entries.");
		expect(await namesMatching("proj/many/f0.txt", false, /PWM/, ws, { climb: true, limits: { ms: 0 } })).toBe("No file names under proj matched PWM before the name scan stopped after 0 s.");
		expect(await namesMatching("proj/many/f0.txt", false, /PWM/, ws, { climb: true })).toBe("Files under proj whose names match PWM: proj/x/PWM.csv.");
	});
});
