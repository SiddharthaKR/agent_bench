import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkHdlStructure } from "../src/tools/hdl_check.ts";
import { readFile as readTool } from "../src/tools/read_file.ts";
import { replaceLines } from "../src/tools/replace_lines.ts";
import { writeFile as writeTool } from "../src/tools/write_file.ts";
import type { ToolContext } from "../src/types.ts";

const FIXTURE = path.resolve("examples/eval/fixtures/rtl-debug/rtl/d2_reset_pipe.sv");
let dir: string;
let ctx: ToolContext;
const rel = "rtl/d2_reset_pipe.sv";
const file = () => path.join(dir, rel);
const text = () => readFile(file(), "utf8");
const edit = (from: number, to: number, content: string) => replaceLines.run({ path: rel, from, to, content }, ctx);
const read = (from?: number, to?: number) => readTool.run({ path: rel, ...(from ? { from } : {}), ...(to ? { to } : {}) }, ctx);
/** Ten numbered lines, so line n is "L<n>" until edited. */
const TEN = Array.from({ length: 10 }, (_, i) => `L${i + 1}`).join("\n") + "\n";

beforeEach(async () => {
	dir = await mkdtemp(path.join(os.tmpdir(), "stale-"));
	await cp(FIXTURE, file(), { recursive: true, force: true }).catch(async () => {
		const { mkdir } = await import("node:fs/promises");
		await mkdir(path.dirname(file()), { recursive: true });
		await cp(FIXTURE, file());
	});
	ctx = { workspace: dir, exec: (async () => ({ code: 0, stdout: "", stderr: "" })) as never, commands: {} as never, editViews: new Map() };
});
afterEach(() => rm(dir, { recursive: true, force: true }));

describe("replace_lines with stale line numbers", () => {
	it("replays the d2-reset-pipe sequence: first call applies, repeats are refused, file still parses", async () => {
		const body = [
			"        if (rst) begin", "            v1 <= 1'b0; v2 <= 1'b0; out_valid <= 1'b0;", "        end else begin",
			"            v1 <= in_valid; v2 <= v1; out_valid <= v2;", "        end", "        d1 <= in_data;", "        d2 <= d1;",
			"        out_data  <= d2;", "    end", "    // reset done",
		].join("\n");
		const first = await edit(18, 27, body);
		expect(first.ok).toBe(true);
		const after = await text();
		expect(checkHdlStructure(after)).toBeUndefined();
		const count = after.trimEnd().split("\n").length;
		for (let i = 0; i < 4; i++) {
			const again = await edit(18, 27, body);
			expect(again.ok).toBe(false);
			expect(again.text).toContain(`now has ${count} lines`);
			expect(again.text).toContain("same replace_lines call");
		}
		expect(await text()).toBe(after);
	});

	it("refuses shifted ranges after an edit without a read, quoting the line count, without touching the file", async () => {
		await writeFile(file(), TEN);
		expect((await edit(2, 3, "A\nB\nC\nD")).ok).toBe(true); // 12 lines now, lines 2-5 echoed
		const before = await text();
		const r = await edit(9, 10, "X");
		expect(r.ok).toBe(false);
		expect(r.text).toBe("Not applied: an earlier edit in this run changed rtl/d2_reset_pipe.sv, so lines 9-10 may no longer be the lines you meant. rtl/d2_reset_pipe.sv now has 12 lines. Read the file again (read_file with path rtl/d2_reset_pipe.sv), then repeat the edit with the new line numbers.");
		expect(await text()).toBe(before);
	});

	it("allows a first edit, a first edit after a read, and a single edit unchanged", async () => {
		await writeFile(file(), TEN);
		await read();
		expect((await edit(5, 6, "X")).ok).toBe(true);
		expect((await text()).split("\n")[4]).toBe("X");
	});

	it("allows an edit strictly above an earlier edit", async () => {
		await writeFile(file(), TEN);
		expect((await edit(6, 7, "A\nB\nC")).ok).toBe(true);
		expect((await edit(1, 2, "P\nQ")).ok).toBe(true); // to=2 < 6
	});

	it("refuses an edit below an earlier edit without a read, allows it after read_file", async () => {
		await writeFile(file(), TEN);
		expect((await edit(2, 2, "A\nB\nC\nD\nE\nF")).ok).toBe(true); // 15 lines; echo covers 1-9
		expect((await edit(12, 13, "Z")).ok).toBe(false);
		await read(10, 15);
		expect((await edit(12, 13, "Z")).ok).toBe(true);
	});

	it("an unread range outside a partial read stays refused", async () => {
		await writeFile(file(), TEN);
		expect((await edit(2, 2, "A\nB\nC\nD\nE\nF")).ok).toBe(true);
		await read(10, 12);
		expect((await edit(12, 14, "Z")).ok).toBe(false); // 13-14 not read
	});

	it("counts exactly the lines the result echoed as seen", async () => {
		await writeFile(file(), TEN);
		// Replace line 5 with 2 lines: echo shows lines 3..8 (two context lines each side) of the 11-line file.
		const r = await edit(5, 5, "N1\nN2");
		expect(r.ok).toBe(true);
		expect(r.text).toContain("8| L7");
		expect(r.text).not.toContain("9| ");
		expect((await edit(7, 8, "S")).ok).toBe(true); // 7-8 echoed
		await writeFile(file(), TEN);
		ctx.editViews!.clear();
		expect((await edit(5, 5, "N1\nN2")).ok).toBe(true);
		expect((await edit(8, 9, "S")).ok).toBe(false); // 9 was not echoed
	});

	it("write_file resets tracking, and a file changed outside the tool is not judged", async () => {
		await writeFile(file(), TEN);
		expect((await edit(2, 2, "A\nB\nC\nD")).ok).toBe(true);
		await writeTool.run({ path: rel, content: TEN }, ctx);
		expect((await edit(9, 10, "X")).ok).toBe(true);
		await writeFile(file(), TEN);
		expect((await edit(9, 10, "Y")).ok).toBe(true); // changed on disk: view dropped
	});

	it("a deliberate repeat after a read is allowed", async () => {
		await writeFile(file(), TEN);
		expect((await edit(2, 2, "A")).ok).toBe(true);
		await read();
		expect((await edit(2, 2, "A")).ok).toBe(true);
	});
});
