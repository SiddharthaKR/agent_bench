import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { reindent, replaceLines } from "../src/tools/replace_lines.ts";
import type { ToolContext } from "../src/types.ts";

let ws: string;
let ctx: ToolContext;
beforeEach(async () => {
	ws = await fs.mkdtemp(path.join(os.tmpdir(), "rl-indent-"));
	ctx = { workspace: ws, editViews: new Map() } as unknown as ToolContext;
});
afterEach(() => fs.rm(ws, { recursive: true, force: true }));

it("re-applies the replaced line's indentation when the model sends a flush-left line", async () => {
	await fs.writeFile(path.join(ws, "cli.py"), "def main(argv):\n    if len(argv) < 2:\n        print(\"ERR: missing\")\n        return 2\n");
	const r = await replaceLines.run({ path: "cli.py", from: 3, to: 3, content: "print(\"ERROR: missing\")" }, ctx);
	expect(r.ok).toBe(true);
	expect(await fs.readFile(path.join(ws, "cli.py"), "utf8")).toBe("def main(argv):\n    if len(argv) < 2:\n        print(\"ERROR: missing\")\n        return 2\n");
});

it("keeps relative indentation of a flush-left block and leaves indented or top-level edits alone", () => {
	expect(reindent(["if x:", "    y()", "", "z()"], ["    old()"])).toEqual(["    if x:", "        y()", "", "    z()"]);
	expect(reindent(["\tfoo();"], ["\tbar();"])).toEqual(["\tfoo();"]);
	expect(reindent(["  foo"], ["    bar"])).toEqual(["  foo"]);
	expect(reindent(["foo"], ["bar"])).toEqual(["foo"]);
	expect(reindent([], ["    bar"])).toEqual([]);
});
