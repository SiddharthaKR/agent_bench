import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { startServer } from "../src/server/main.ts";

const dirs: string[] = [];
afterEach(() => {
	vi.restoreAllMocks();
	while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

// examples/ are optional add-ons: one that fails to load must never stop the app from starting.
it("starts the app and warns when the eval example's plug-in fails to load", async () => {
	const root = mkdtempSync(path.join(tmpdir(), "ab-plugin-"));
	dirs.push(root);
	mkdirSync(path.join(root, "agents"));
	mkdirSync(path.join(root, "examples", "eval"), { recursive: true });
	writeFileSync(path.join(root, "examples", "eval", "plugin.ts"), "throw new Error('broken example');\n");
	const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

	const server = await startServer({ root, port: 0, host: "127.0.0.1", folder: root });
	try {
		const response = await fetch(`${server.url}/api/agents`);
		expect(response.status).toBe(200);
		expect(warn.mock.calls.flat().join(" ")).toMatch(/eval example.*broken example/i);
	} finally {
		await server.close();
	}
});

// A desktop test build (--with-evals) ships plugin.bundle.mjs without plugin.ts: the server loads the bundle.
it("loads the bundled eval add-on when plugin.ts is absent", async () => {
	const root = mkdtempSync(path.join(tmpdir(), "ab-plugin-"));
	dirs.push(root);
	mkdirSync(path.join(root, "agents"));
	mkdirSync(path.join(root, "examples", "eval"), { recursive: true });
	writeFileSync(path.join(root, "examples", "eval", "plugin.bundle.mjs"), [
		"export function registerEval(options) {",
		"\toptions.extraRoutes.push(async ({ pathname, response, sendJson }) => {",
		"\t\tif (pathname !== '/api/verilog-eval/problems') return false;",
		"\t\tsendJson(response, { from: 'bundle' });",
		"\t\treturn true;",
		"\t});",
		"}",
	].join("\n"));

	const server = await startServer({ root, port: 0, host: "127.0.0.1", folder: root });
	try {
		const response = await fetch(`${server.url}/api/verilog-eval/problems`);
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ from: "bundle" });
	} finally {
		await server.close();
	}
});
