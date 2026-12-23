import { mkdtemp, rm, writeFile as put } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { propertyCallHints } from "../src/tools/python_hints.ts";
import { writeFile } from "../src/tools/write_file.ts";
import { editText } from "../src/tools/edit_text.ts";
import type { ToolContext } from "../src/types.ts";

// Daily H3.3, c6d8-s1 t08: send() called self.transfer(1) where transfer is a @property, so the driver raised
// "'int' object is not callable" on first use, and the shell check that would show it was declined.
const driver = [
	"class PacketGenerator:",
	"    @property",
	"    def transfer(self):",
	"        return self.read(0x04)",
	"",
	"    @transfer.setter",
	"    def transfer(self, value):",
	"        self.write(0x4, int(value))",
	"",
	"    def reset(self):",
	"        self.read(0x00)",
	"",
].join("\n");

const HINT = "Hint: line 13 calls self.transfer(...), but transfer is a @property with a setter in class PacketGenerator, so the call does not set it: it calls the value the property returns. To set it, write self.transfer = value.";

it("names a call to a property with a setter in the same class, and nothing in correct code", () => {
	const wrong = `${driver}    def send(self, n):\n        self.transfer(1)  # pulse\n        self.reset()\n`;
	expect(propertyCallHints(wrong)).toEqual([HINT]);
	expect(propertyCallHints(`${driver}    def send(self, n):\n        self.transfer = 1\n        self.transfer = 0\n        self.reset()\n        # self.transfer(1) in a comment\n        print("self.transfer(1)")\n`)).toEqual([]);
	expect(propertyCallHints("def f():\n    return 1\n")).toEqual([]);
});

let root: string;
let ctx: ToolContext;
beforeEach(async () => {
	root = await mkdtemp(path.join(os.tmpdir(), "pyhints-"));
	ctx = { workspace: root, commands: { compile: [], simulate: [] }, exec: async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false }) };
	await put(path.join(root, "receiver.py"), driver);
});
afterEach(() => rm(root, { recursive: true, force: true }));

it("adds the hint to write_file and edit_text results for a Python file only", async () => {
	const written = await writeFile.run({ path: "receiver.py", content: `${driver}    def send(self, n):\n        self.transfer(1)\n` }, ctx);
	expect(written.ok).toBe(true);
	expect(written.text).toContain("transfer is a @property with a setter in class PacketGenerator");
	const edited = await editText.run({ path: "receiver.py", old_text: "        self.transfer(1)\n", new_text: "        self.transfer = 1\n" }, ctx);
	expect(edited.ok).toBe(true);
	expect(edited.text).not.toContain("@property");
	await put(path.join(root, "notes.txt"), "");
	expect((await writeFile.run({ path: "notes.txt", content: `${driver}    def send(self):\n        self.transfer(1)\n` }, ctx)).text).not.toContain("@property");
});

// Codex CR-10: only the same class, only a property with a setter, never inside a docstring.
it("does not flag another class's method, a read-only or callable property, or docstring text", () => {
	const twoClasses = `${driver}\nclass Other:\n    def transfer(self, n):\n        return n\n\n    def go(self):\n        self.transfer(1)\n`;
	expect(propertyCallHints(twoClasses)).toEqual([]);
	const readOnly = "class A:\n    @property\n    def handler(self):\n        return self._cb\n\n    def fire(self):\n        self.handler(1)\n";
	expect(propertyCallHints(readOnly)).toEqual([]);
	const docstring = `${driver}    def send(self, n):\n        """Pulse transfer.\n\n        Example: self.transfer(1) is wrong.\n        """\n        self.transfer = 1\n`;
	expect(propertyCallHints(docstring)).toEqual([]);
	expect(propertyCallHints(`${driver}    def send(self, n):\n        self.transfer(1)\n`)).toEqual([HINT]);
});
