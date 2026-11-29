import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { decodePngData, sanitizePlotName, savePlotPng } from "../src/server/plot-export.ts";

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const PNG_DATA_URL = `data:image/png;base64,${PNG_BYTES.toString("base64")}`;

const tempDirs: string[] = [];
afterEach(async () => {
	while (tempDirs.length) await rm(tempDirs.pop()!, { recursive: true, force: true });
});

describe("plot PNG export helper", () => {
	it("sanitizes plot names and rejects traversal", () => {
		expect(sanitizePlotName("my plot.png")).toEqual({ name: "my-plot", relPath: "plots/my-plot.png" });
		expect(() => sanitizePlotName("")).toThrow(/name/i);
		expect(() => sanitizePlotName("../escape")).toThrow(/invalid|traversal/i);
		expect(() => sanitizePlotName("a/b")).toThrow(/invalid|traversal/i);
	});

	it("validates PNG signature and size bounds", () => {
		const buf = decodePngData(PNG_DATA_URL);
		expect(buf.equals(PNG_BYTES)).toBe(true);
		expect(() => decodePngData("data:image/png;base64,not-a-png")).toThrow(/PNG/i);
		expect(() => decodePngData(PNG_DATA_URL, 4)).toThrow(/large|limit/i);
	});

	it("writes PNG under plots/, detects collisions unless overwrite is true", async () => {
		const dir = await mkdtemp(path.join(os.tmpdir(), "ab-plot-"));
		tempDirs.push(dir);

		const first = await savePlotPng({ folder: dir, name: "gain-output", data: PNG_DATA_URL });
		expect(first).toEqual({ ok: true, path: "plots/gain-output.png" });
		expect((await readFile(path.join(dir, "plots", "gain-output.png"))).equals(PNG_BYTES)).toBe(true);

		const collision = await savePlotPng({ folder: dir, name: "gain-output", data: PNG_DATA_URL });
		expect(collision).toMatchObject({ ok: false, exists: true, path: "plots/gain-output.png" });

		const overwritten = await savePlotPng({ folder: dir, name: "gain-output", data: PNG_DATA_URL, overwrite: true });
		expect(overwritten).toEqual({ ok: true, path: "plots/gain-output.png" });
	});
});
