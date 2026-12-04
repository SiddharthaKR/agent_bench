import { expect, it } from "vitest";
import { DEFAULT_CONTEXT_TOKENS } from "../src/context.ts";
import { usageLimits } from "../src/session.ts";

it("reports the context budget and temperature a session uses", () => {
	expect(usageLimits({ baseUrl: "http://x:1234/v1", model: "m", contextTokens: 65536, temperature: 0.2 })).toEqual({ contextLimit: 65536, temperature: 0.2 });
	expect(usageLimits({ baseUrl: "http://x:1234/v1", model: "m" })).toEqual({ contextLimit: DEFAULT_CONTEXT_TOKENS });
});
