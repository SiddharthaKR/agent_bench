import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";

it("builds from existing repository sources with the CLI problem parser in the image", () => {
	const agent = "examples/eval/scripts/bench/cvdp_agent";
	const build = readFileSync(path.join(agent, "build.sh"), "utf8");
	const dockerfile = build.match(/docker build -f (\S+)/)?.[1];
	expect(dockerfile).toBe(path.join(agent, "Dockerfile").replaceAll("\\", "/"));
	const recipe = readFileSync(dockerfile!, "utf8");
	for (const [, sources] of recipe.matchAll(/^COPY (.+) \S+\s*$/gm)) {
		for (const source of sources!.split(" ")) expect(existsSync(source), source).toBe(true);
	}
	expect(recipe).toMatch(/^COPY web\/src\/work\/problems.ts \.\/web\/src\/work\/problems.ts$/m);
});
