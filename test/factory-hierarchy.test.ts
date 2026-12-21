import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { prepareAutoFactory } from "../src/factory/auto.ts";
import { describe, expect, it } from "vitest";
import { collectProjectFacts } from "../src/fpga/project-facts.ts";
import { childCandidates, hierarchyText, parameterOnlyRequest, reachableInstances, resolveTargetChoice } from "../src/factory/hierarchy.ts";

const en = "The FIFO in stream_top holds only 15 words instead of 16. Fix it and run synthesis only.";
const ja = "stream_top の FIFO が 16 ワードではなく 15 ワードしか保持しません。修正して、合成のみ実行してください。";
const mod = (name: string, instances: { name: string; module: string; params?: Record<string, string> }[] = [], file = `hw/rtl/${name}.sv`) => ({ name, file, instances });
const simple = [
	mod("stream_top", [{ name: "u_fifo", module: "sync_fifo", params: { WIDTH: "8", DEPTH: "16" } }]),
	mod("sync_fifo"),
];

describe("factory hierarchy", () => {
	it.each([en, ja])("uses the selected nested instance's parent definition for %s", async (request) => {
		const root = await mkdtemp(path.join(tmpdir(), "nested-target-"));
		try {
			await cp(path.resolve(import.meta.dirname, "fixtures", "projects", "fifo-active-srcset"), root, { recursive: true });
			await writeFile(path.join(root, "hw/rtl/stream_top.sv"), `
module stream_top();
	core_a u_left();
	core_b u_right();
endmodule
module core_a();
	sync_fifo #(.WIDTH(8), .DEPTH(64)) u_fifo();
endmodule
module core_b();
	sync_fifo #(.WIDTH(8), .DEPTH(16)) u_fifo();
endmodule
`);
			const target = "stream_top.u_right.u_fifo";
			const sibling = "stream_top.u_left.u_fifo";
			expect(await prepareAutoFactory(root, request)).toMatchObject({ ok: false, reason: "ambiguous-target", candidates: expect.arrayContaining([sibling, target]) });
			const result = await prepareAutoFactory(root, request, { target });
			if (!result.ok) throw new Error(result.text);
			expect(result.plan.scope).toMatchObject({ path: target, buildTop: "stream_top", siblings: [sibling] });
			expect(result.plan.editable).toEqual(["hw/rtl/sync_fifo.sv"]);
			expect(result.plan.target.instances).toMatchObject([{ parent: "core_b", name: "u_fifo", params: { DEPTH: "16" } }]);
			const conflict = await prepareAutoFactory(root, request, { target: sibling });
			expect(conflict).toMatchObject({ ok: false, reason: "unclear", text: expect.stringMatching(request === en ? /16.*64.*which/i : /16.*64.*どちら/) });
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	it("offers the child of the real fixture for English and Japanese requests", async () => {
		const facts = await collectProjectFacts(path.resolve(import.meta.dirname, "fixtures", "projects", "fifo-active-srcset"));
		for (const request of [en, ja]) {
			// Facts files are relative to the .xpr; the factory maps them to project-root paths the same way.
			const modules = facts.modules.map((m) => ({ ...m, file: path.posix.normalize(path.posix.join(path.posix.dirname(facts.xpr ?? ""), m.file)) }));
			const found = childCandidates(request, "stream_top", modules);
			expect(found).toHaveLength(1);
			expect(found[0]).toMatchObject({ path: "stream_top.u_fifo", module: "sync_fifo", file: "hw/rtl/sync_fifo.sv", params: { DEPTH: "16", WIDTH: "8" }, siblings: [], sharedWith: [] });
			expect(hierarchyText(found[0]!, "stream_top")).toBe("stream_top → u_fifo → sync_fifo (hw/rtl/sync_fifo.sv)");
		}
	});

	it("offers nothing when the request matches no child, and one choice per matching child", () => {
		expect(childCandidates("Rename the clock in stream_top", "stream_top", simple)).toEqual([]);
		const two = [mod("top", [{ name: "u_a", module: "fifo_a" }, { name: "u_b", module: "fifo_b" }]), mod("fifo_a"), mod("fifo_b")];
		expect(childCandidates("The FIFO in top is wrong", "top", two).map((c) => c.path)).toEqual(["top.u_a", "top.u_b"]);
	});

	it("keeps same instance names under different parents apart", () => {
		const mods = [
			mod("top", [{ name: "u_core", module: "core_a" }, { name: "u_core2", module: "core_b" }]),
			mod("core_a", [{ name: "u_fifo", module: "sync_fifo" }]),
			mod("core_b", [{ name: "u_fifo", module: "sync_fifo" }]),
			mod("sync_fifo"),
		];
		const nodes = reachableInstances(mods, "top").nodes.map((n) => n.path);
		expect(nodes).toContain("top.u_core.u_fifo");
		expect(nodes).toContain("top.u_core2.u_fifo");
		const r = resolveTargetChoice("top.u_core2.u_fifo", "top", mods);
		expect(r.ok && r.selection.path).toBe("top.u_core2.u_fifo");
		expect(r.ok && r.selection.siblings.map((s) => s.path)).toEqual(["top.u_core.u_fifo"]);
	});

	it("lists siblings of a shared definition with different overrides", () => {
		const mods = [
			mod("top", [{ name: "u_a", module: "sync_fifo", params: { DEPTH: "16" } }, { name: "u_b", module: "sync_fifo", params: { DEPTH: "64" } }]),
			mod("sync_fifo"),
		];
		const [a, b] = childCandidates("The FIFO holds 15 words", "top", mods);
		expect(a).toMatchObject({ path: "top.u_a", params: { DEPTH: "16" }, sharedWith: ["top.u_b"] });
		expect(b).toMatchObject({ path: "top.u_b", params: { DEPTH: "64" }, sharedWith: ["top.u_a"] });
		const byModule = resolveTargetChoice("sync_fifo", "top", mods);
		expect(byModule.ok).toBe(false);
		const same = [mod("top", [{ name: "u_a", module: "sync_fifo" }, { name: "u_b", module: "sync_fifo" }]), mod("sync_fifo")];
		const ok = resolveTargetChoice("sync_fifo", "top", same);
		expect(ok.ok && ok.selection.siblings).toHaveLength(1);
	});

	it("never guesses unresolved or duplicate definitions", () => {
		const mods = [mod("top", [{ name: "u_fifo", module: "vendor_fifo" }, { name: "u_x", module: "dup" }]), mod("dup"), mod("dup", [], "hw/other/dup.sv")];
		const r = reachableInstances(mods, "top");
		expect(r.unresolved.map((u) => u.path).sort()).toEqual(["top.u_fifo", "top.u_x"]);
		expect(childCandidates("the FIFO is wrong", "top", mods)).toEqual([]);
		const res = resolveTargetChoice("top.u_fifo", "top", mods);
		expect(res.ok).toBe(false);
		expect(!res.ok && res.reason).toMatch(/no definition|ambiguous|unresolved/i);
	});

	it("resolves the wrapper and rejects unknown, foreign and changed paths", () => {
		const w = resolveTargetChoice("stream_top", "stream_top", simple);
		expect(w.ok && w.selection).toMatchObject({ scope: "wrapper", buildTop: "stream_top", module: "stream_top" });
		const c = resolveTargetChoice("stream_top.u_fifo", "stream_top", simple);
		expect(c.ok && c.selection).toMatchObject({ scope: "child", buildTop: "stream_top", module: "sync_fifo", file: "hw/rtl/sync_fifo.sv", params: { DEPTH: "16", WIDTH: "8" } });
		for (const bad of ["stream_top.u_nope", "other_top.u_fifo", "u_fifo", ""]) expect(resolveTargetChoice(bad, "stream_top", simple).ok).toBe(false);
		const changed = [mod("stream_top", []), mod("sync_fifo")];
		const gone = resolveTargetChoice("stream_top.u_fifo", "stream_top", changed);
		expect(gone.ok).toBe(false);
		expect(!gone.ok && gone.reason).toMatch(/no longer|not found|does not exist/i);
	});

	it("keeps a parameter override request parameter-only", () => {
		const [choice] = childCandidates("Set the FIFO DEPTH in stream_top to 32", "stream_top", simple);
		expect(parameterOnlyRequest("Set the FIFO DEPTH in stream_top to 32", choice!)).toBe(true);
		expect(parameterOnlyRequest("stream_top の FIFO の DEPTH を 32 に設定してください", choice!)).toBe(true);
		expect(parameterOnlyRequest(en, choice!)).toBe(false);
		expect(parameterOnlyRequest(ja, choice!)).toBe(false);
	});

	it("stops at cycles and the depth limit", () => {
		const cyc = [mod("a", [{ name: "u_b", module: "b" }]), mod("b", [{ name: "u_a", module: "a" }])];
		const r = reachableInstances(cyc, "a");
		expect(r.nodes.map((n) => n.path)).toEqual(["a.u_b"]);
		const chain = [mod("a", [{ name: "u", module: "b" }]), mod("b", [{ name: "u", module: "c" }]), mod("c", [{ name: "u", module: "d" }]), mod("d")];
		expect(reachableInstances(chain, "a", 2).nodes.map((n) => n.path)).toEqual(["a.u", "a.u.u"]);
	});
});
