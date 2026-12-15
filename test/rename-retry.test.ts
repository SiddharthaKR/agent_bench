import { describe, expect, it } from "vitest";
import { renameWithRetry } from "../src/autonomous/package.ts";

const err = (code: string) => Object.assign(new Error(`${code}: rename`), { code });
const noSleep = async () => {};

describe("renameWithRetry", () => {
	it("retries a transient EPERM and then succeeds", async () => {
		let calls = 0;
		await renameWithRetry("a", "b", { rename: async () => { if (++calls <= 2) throw err("EPERM"); }, sleep: noSleep });
		expect(calls).toBe(3);
	});
	it("still fails after a persistent EPERM, with the original error", async () => {
		let calls = 0;
		await expect(renameWithRetry("a", "b", { rename: async () => { calls++; throw err("EPERM"); }, sleep: noSleep })).rejects.toMatchObject({ code: "EPERM" });
		expect(calls).toBe(5);
	});
	it("does not retry other errors", async () => {
		let calls = 0;
		await expect(renameWithRetry("a", "b", { rename: async () => { calls++; throw err("ENOENT"); }, sleep: noSleep })).rejects.toMatchObject({ code: "ENOENT" });
		expect(calls).toBe(1);
	});
	it("keeps total backoff under 2 s", async () => {
		const waits: number[] = [];
		await expect(renameWithRetry("a", "b", { rename: async () => { throw err("EBUSY"); }, sleep: async (ms: number) => { waits.push(ms); } })).rejects.toBeDefined();
		expect(waits.reduce((a, b) => a + b, 0)).toBeLessThan(2000);
	});
});
