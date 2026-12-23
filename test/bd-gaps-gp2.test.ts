// GP2a: repeated bd_apply failures of one kind are counted over the turn; the third names the kind, the sixth stops.
// Synthetic Tcl and messages only (a monitor block, a pattern generator).
import { describe, expect, it } from "vitest";
import { bdFailureKind, bdTrialFailed } from "../src/tools/block_design.ts";
import { LoopGuard } from "../src/guard.ts";

const TCL = "set m [create_bd_cell -type ip -vlnv v:ip:monitor:1.0 mon_0]\nset_property CONFIG.SLOTS 2 $m\nconnect_bd_net [get_bd_pins mon_0/clk] [get_bd_pins pg_0/clk_out]";

describe("GP2a the kind of a failure", () => {
	it("is the first real error code and the command, without names and values", () => {
		const a = bdFailureKind("The Tcl failed on a copy: line 3: ERROR: [Common 17-161] Invalid option value '/mon_0/clk' specified for 'objects'.", TCL);
		const b = bdFailureKind("The Tcl failed on a copy: line 3: ERROR: [Common 17-161] Invalid option value '/pg_0/x' specified for 'objects'.", TCL);
		expect(a).toBe("connect_bd_net: Common 17-161");
		expect(b).toBe(a);
		expect(bdFailureKind("The Tcl failed on a copy: line 2: ERROR: [Common 17-161] Invalid option value '1' specified for 'objects'.", TCL)).toBe("set_property: Common 17-161");
	});
	it("skips the generic Common 17-39 line for the error under it", () => {
		expect(bdFailureKind("The Tcl failed on a copy: line 3: ERROR: [Common 17-39] 'connect_bd_net' failed due to earlier errors.\nERROR: [BD 41-701] connect_bd_net requires at least two pins/ports", TCL)).toBe("connect_bd_net: BD 41-701");
		expect(bdFailureKind("validate_bd_design failed on a copy: ERROR: [Common 17-39] 'validate_bd_design' failed due to earlier errors.\nERROR: [BD 41-758] The following clock pins are not connected: /mon_0/clk", TCL)).toBe("validate_bd_design: BD 41-758");
		expect(bdFailureKind("The Tcl failed on a copy: line 3: ERROR: [Common 17-39] 'connect_bd_net' failed due to earlier errors.", TCL)).toBe("connect_bd_net: Common 17-39");
	});
	it("uses the message without names and values when there is no code, whatever the language", () => {
		expect(bdFailureKind("The Tcl failed on a copy: line 3: get_bd_pins found nothing for /mon_0/clkx. /mon_0 has pins (get_bd_pins, connect_bd_net): clk, resetn.", TCL)).toBe("connect_bd_net: get_bd_pins found nothing for _");
		expect(bdFailureKind("The Tcl failed on a copy: line 2: invalid command name \"bogus\"", TCL)).toBe("set_property: invalid command name _");
		const ja = bdFailureKind("コピーで Tcl が失敗しました: line 2: invalid command name \"other\"", TCL);
		expect(ja).toBe("set_property: invalid command name _");
	});
});

describe("GP2a the last error", () => {
	it("adds the line of the error that named the kind when the first line is the generic one", () => {
		const text = "The Tcl failed on a copy: line 2: ERROR: [Common 17-39] 'connect_bd_net' failed due to earlier errors.\nERROR: [BD 41-701] connect_bd_net requires at least two pins/ports\nThe project was not touched.";
		expect(bdTrialFailed("connect_bd_net: BD 41-701", text).last).toBe("The Tcl failed on a copy: line 2: ERROR: [Common 17-39] 'connect_bd_net' failed due to earlier errors. ERROR: [BD 41-701] connect_bd_net requires at least two pins/ports");
		expect(bdTrialFailed("set_property: invalid command name _", "The Tcl failed on a copy: line 2: invalid command name \"bogus\"\nmore").last).toBe("The Tcl failed on a copy: line 2: invalid command name \"bogus\"");
		expect(bdTrialFailed("connect_bd_net: Common 17-161", "The Tcl failed on a copy: line 3: ERROR: [Common 17-161] Invalid option value").last).toBe("The Tcl failed on a copy: line 3: ERROR: [Common 17-161] Invalid option value");
	});
});

describe("GP2a counting over the turn", () => {
	const fail = (g: LoopGuard, kind: string, last = `last ${kind}`, ja = false) => g.noteBdTrial({ failed: true, kind, last }, ja);
	it("names the kind and the count at the third, without the rewrite-the-file text", () => {
		const g = new LoopGuard();
		expect(fail(g, "k1")).toEqual({});
		expect(fail(g, "k1")).toEqual({});
		const third = fail(g, "k1");
		expect(third.stop).toBeUndefined();
		expect(third.text).toBe("bd_apply failed 3 times with the same kind of error (k1). Sending it again will not fix it: read the block's real pins and settings (bd_info, ip_pins, ip_params) or try another way.");
		expect(third.text).not.toContain("write_file");
		expect(fail(g, "k1", "x", true).text).toBe("bd_apply が同じ種類のエラー (k1) で 4 回失敗しました。同じ呼び出しを繰り返しても直りません。ブロックの実際のピンと設定 (bd_info, ip_pins, ip_params) を読むか、別の方法を試してください。");
	});
	it("counts each kind separately, so two alternating errors are both seen, and stops at the sixth of one kind", () => {
		const g = new LoopGuard();
		for (let i = 0; i < 5; i++) { expect(fail(g, "a").stop).toBeUndefined(); expect(fail(g, "b").stop).toBeUndefined(); }
		const stop = fail(g, "a", "ERROR: [Common 17-161] Invalid option value '/mon_0/clk' specified for 'objects'.");
		expect(stop.stop).toBe(true);
		expect(stop.text).toBe("Nothing was changed. bd_apply was stopped for this turn after 6 failures of the same kind (a). The last error: ERROR: [Common 17-161] Invalid option value '/mon_0/clk' specified for 'objects'.");
	});
	it("a trial that validates resets every count", () => {
		const g = new LoopGuard();
		for (let i = 0; i < 5; i++) fail(g, "a");
		g.noteBdTrial({ failed: false }, false);
		for (let i = 0; i < 5; i++) expect(fail(g, "a").stop).toBeUndefined();
	});
	it("the stop in Japanese", () => {
		const g = new LoopGuard();
		for (let i = 0; i < 5; i++) fail(g, "a");
		expect(fail(g, "a", "E", true).text).toBe("何も変更していません。同じ種類のエラー (a) で 6 回失敗したため、このターンの bd_apply を止めました。最後のエラー: E");
	});
});

describe("GP3b the stop after a save earlier in the turn", () => {
	it("does not say nothing was changed; the failed calls changed nothing (EN/JA)", () => {
		for (const ja of [false, true]) {
			const g = new LoopGuard();
			g.noteBdTrial({ failed: false, saved: true }, ja);
			let last: { text?: string; stop?: true } = {};
			for (let i = 0; i < 6; i++) last = g.noteBdTrial({ failed: true, kind: "a", last: "E" }, ja);
			expect(last.stop).toBe(true);
			expect(last.text).toBe(ja
				? "同じ種類のエラー (a) で 6 回失敗したため、このターンの bd_apply を止めました。失敗した呼び出しは何も変更していません。このターンで先に保存した変更はそのままです。最後のエラー: E"
				: "bd_apply was stopped for this turn after 6 failures of the same kind (a); those calls changed nothing. The change saved earlier in this turn stays. The last error: E");
		}
	});
});
