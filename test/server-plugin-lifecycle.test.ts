import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { startServer } from "../src/server/main.ts";

it("stops optional plugin jobs once when the app server closes", async () => {
	const root = await mkdtemp(path.join(os.tmpdir(), "plugin-close-"));
	const marker = path.join(root, "closed.txt");
	let handle: Awaited<ReturnType<typeof startServer>> | undefined;
	try {
		await mkdir(path.join(root, "examples", "eval"), { recursive: true });
		await writeFile(path.join(root, "package.json"), JSON.stringify({ type: "module" }));
		await writeFile(path.join(root, "examples", "eval", "plugin.ts"), `import { appendFileSync } from "node:fs";\nexport function registerEval() { return () => appendFileSync(${JSON.stringify(marker)}, "closed\\n"); }\n`);
		handle = await startServer({ root, dataDir: root, folder: root, host: "127.0.0.1", port: 0 });
		await handle.close();
		await handle.close();
		expect(await readFile(marker, "utf8")).toBe("closed\n");
	} finally {
		await handle?.close();
		await rm(root, { recursive: true, force: true });
	}
});
