import { describe, expect, it } from "vitest";
import { commandResultOnData, commandResultOnExit, commandResultOnStart, initialCommandResults } from "./project-commands.ts";

describe("project command last-result state machine", () => {
	it("transitions through not_run, running, pass, warnings, and fail", () => {
		let map = initialCommandResults(["sim", "synth"]);
		expect(map.sim).toEqual({ status: "not_run", hasErrors: false, hasWarnings: false });

		map = commandResultOnStart(map, "sim");
		expect(map.sim?.status).toBe("running");

		map = commandResultOnData(map, "sim", "WARNING: [VRFC 10-3091] width mismatch [ip/top.sv:40]\n");
		map = commandResultOnExit(map, "sim", 0);
		expect(map.sim?.status).toBe("warnings");

		map = commandResultOnStart(map, "sim");
		map = commandResultOnExit(map, "sim", 0);
		expect(map.sim?.status).toBe("pass");

		map = commandResultOnStart(map, "synth");
		map = commandResultOnExit(map, "synth", 1);
		expect(map.synth?.status).toBe("fail");
	});
});
