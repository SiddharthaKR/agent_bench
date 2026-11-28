import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";

it("points readers to the current scoring scripts and external eval guides", () => {
	const externalGuide = "examples/eval/evals-external/README.md";
	const docs = ["README.md", externalGuide, ...fs.readdirSync("docs", { encoding: "utf8" })
		.filter(file => file.endsWith(".md")).map(file => path.join("docs", file))];
	const stale: string[] = [];
	for (const file of docs) {
		const source = fs.readFileSync(file, "utf8");
		for (const [script] of source.matchAll(/(?<![\w/.-])scripts\/[\w./-]+/g)) {
			if (!fs.existsSync(script) && fs.existsSync(path.join("examples/eval", script))) stale.push(file + " " + script);
		}
		if (file === "README.md" || file === externalGuide) {
			for (const [, link] of source.matchAll(/\]\(([^():]+\.md)\)/g)) {
				if (!fs.existsSync(path.resolve(path.dirname(file), link!))) stale.push(file + " " + link);
			}
		}
	}
	expect(stale).toEqual([]);
});
