import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("desktop package resources", () => {
	it("ships the error library beside the bundled server", () => {
		const manifest = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { build?: { extraResources?: Array<{ from: string; to: string }> } };
		expect(manifest.build?.extraResources).toContainEqual({ from: "library", to: "library" });
	});
});
