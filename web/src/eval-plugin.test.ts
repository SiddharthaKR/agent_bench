import { existsSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

// Regression: examples/eval/web/plugin.tsx used to call registerEval() in eval-plugin.ts. The eager glob runs the
// plug-in first, before eval-plugin.ts had made its variable, so the built page was blank. The plug-in must only
// export a value (and import types) so there is no import cycle.
const pluginPath = new URL("../../examples/eval/web/plugin.tsx", import.meta.url);

it.runIf(existsSync(pluginPath))("the eval web plug-in exports its screens without calling back into eval-plugin.ts", () => {
	const source = readFileSync(pluginPath, "utf8");
	expect(source).toMatch(/export const evalPlugin\b/);
	for (const line of source.split("\n").filter((l) => l.startsWith("import") && l.includes("eval-plugin"))) expect(line).toMatch(/^import type /);
	expect(readFileSync(new URL("./eval-plugin.ts", import.meta.url), "utf8")).toContain('import: "evalPlugin"');
});

it("shows the VerilogEval panel only for workflows that have a judge step", async () => {
	const { showsEvalPanel } = await import("./eval-panel.ts");
	expect(showsEvalPanel({ steps: [{ type: "agent" }, { type: "command" }] })).toBe(false);
	expect(showsEvalPanel({ steps: [{ type: "agent" }, { type: "judge" }] })).toBe(true);
});
