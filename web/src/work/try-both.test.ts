import { describe, expect, it } from "vitest";
import { canTryOnBoth, defaultTryServers } from "./try-both.ts";

describe("try on both UI helpers", () => {
	it("hides the button when fewer than 2 servers are configured", () => {
		expect(canTryOnBoth([])).toBe(false);
		expect(canTryOnBoth([{ id: "s1" }])).toBe(false);
		expect(canTryOnBoth([{ id: "s1" }, { id: "s2" }])).toBe(true);
	});

	it("picks the current server and the next server by default", () => {
		const servers = [{ id: "s1" }, { id: "s2" }, { id: "s3" }];
		expect(defaultTryServers(servers, "s1")).toEqual(["s1", "s2"]);
		expect(defaultTryServers(servers, "s3")).toEqual(["s3", "s1"]);
	});
});
