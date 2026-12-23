import { expect, it } from "vitest";
import { mkdtemp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createSession } from "../src/session.ts";

// Chain-11 gate: tests deleted a session's runs folder after close() while the turn was still writing its trace and
// checkpoint (rmdir ENOTEMPTY on Windows). close() stops the working turn and resolves once nothing more is written.
it("close() stops a working turn and resolves after its last write", async () => {
	const root = await mkdtemp(path.join(os.tmpdir(), "session-close-"));
	const agentDir = path.join(root, "agent"); await mkdir(agentDir);
	await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "fixture", tools: ["write_file"] }));
	await writeFile(path.join(agentDir, "prompt.md"), "Edit.");
	const runsDir = path.join(root, "runs");
	let asked!: () => void;
	const firstRequest = new Promise<void>((r) => { asked = r; });
	const session = await createSession({ id: "close", agentDir, workspace: root, runsDir, server: { baseUrl: "http://fake", model: "fixture" }, commands: { compile: [], simulate: [] }, askFirst: false,
		fetchFn: async (_url, init) => {
			asked();
			// A slow model: the reply arrives well after close().
			await new Promise((r) => setTimeout(r, 300));
			if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError");
			return Response.json({ choices: [{ message: { content: "@tool write_file\npath: late.v\n---\nmodule late; endmodule\n@end" }, finish_reason: "stop" }] });
		} });
	try {
		session.send("go");
		await firstRequest;
		await session.close();
		const snapshot = async () => JSON.stringify(await Promise.all((await readdir(runsDir, { recursive: true })).sort()));
		const before = await snapshot();
		const sizes = async () => (await readdir(runsDir, { recursive: true, withFileTypes: true })).filter((d) => d.isFile()).length;
		const count = await sizes();
		await new Promise((r) => setTimeout(r, 800));
		expect(await snapshot()).toBe(before);
		expect(await sizes()).toBe(count);
		await expect(readdir(root)).resolves.not.toContain("late.v");
	} finally {
		await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
	}
});
