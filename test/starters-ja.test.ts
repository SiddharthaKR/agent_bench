import { expect, it } from "vitest";
import { detectStarter, listStarters } from "../src/starters/index.ts";
import { ja } from "../web/src/ja.ts";

// The project setup dialog passes these server labels through t(); a new starter or field needs a Japanese entry.
it("has a Japanese label for every starter, summary, field and prose option", () => {
	const texts = new Set<string>();
	for (const starter of listStarters()) {
		texts.add(starter.label);
		texts.add(starter.summary);
		for (const field of starter.fields) {
			texts.add(field.label);
			if (field.placeholder) texts.add(field.placeholder);
			// Options that are only identifiers (SystemVerilog, psu_cortexa53_0, linux, ZCU102 (xczu9eg-…)) stay verbatim.
			for (const option of field.options ?? []) if (/\s/.test(option.label) && !/\(x[a-z0-9-]+\)/.test(option.label) && !/^[A-Za-z0-9-]+ \([a-z_]+\)$/.test(option.label)) texts.add(option.label);
		}
	}
	expect([...texts].filter((text) => !ja[text])).toEqual([]);
});

it("translates the fixed detection messages", async () => {
	expect(ja[(await detectStarter("/no/such/folder/for/agent-bench")).reason]).toBeTruthy();
});
