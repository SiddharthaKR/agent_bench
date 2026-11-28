import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { buildRepoTree } from "./repo-map-tree.ts";
import { RepoMapTree } from "./RepoMapTree.tsx";

const entries = [
	{ path: "rtl/core/alu.v", summary: "module alu" },
	{ path: "README.md", summary: "" },
	{ path: "rtl/top.v", summary: "module top" },
	{ path: "rtl/core/regs.v", summary: "" },
	{ path: "sim\\tb_top.sv", summary: "" },
];

it("groups paths into folders, folders first, then files, each sorted", () => {
	const tree = buildRepoTree(entries);
	expect(tree.map((n) => n.name)).toEqual(["rtl", "sim", "README.md"]);
	const rtl = tree[0]!;
	expect(rtl.children!.map((n) => n.name)).toEqual(["core", "top.v"]);
	expect(rtl.children![0]!.children!.map((n) => n.path)).toEqual(["rtl/core/alu.v", "rtl/core/regs.v"]);
	expect(tree[1]!.children![0]!.path).toBe("sim/tb_top.sv");
	expect(rtl.children![1]!.summary).toBe("module top");
	expect(rtl.fileCount).toBe(3);
});

it("renders folders open at the top level with file counts, and files with summaries", () => {
	const html = renderToStaticMarkup(createElement(RepoMapTree, { entries, open: () => {} }));
	for (const text of ["rtl", "(3)", "top.v", "module top", "README.md", 'aria-expanded="true"']) expect(html).toContain(text);
});
