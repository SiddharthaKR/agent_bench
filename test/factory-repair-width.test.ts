import { expect, it } from "vitest";
import { repairWidthHint } from "../src/factory/repair-width.ts";

const rtl = `module guard #(parameter int LIMIT = 6) (output logic trip);
logic [3:0] t, ref_t;
assign trip = (t - ref_t) >= LIMIT;
endmodule`;

it("explains comparison sizing without assuming parameter defaults or suggesting a patch", () => {
	const hint = repairWidthHint(rtl, "cycle 9: trip expected 1 observed 0");
	expect(hint).toContain("unsigned t - ref_t (both [3:0]) against int LIMIT");
	expect(hint).toContain("at least 32 bits");
	expect(hint).not.toMatch(/6|assign|>=/);
});

it.each(["different expected 0 observed 1", "trip expected 0 observed 0", "trip expected 1 got x", "timed out"])(
	"withholds a hint without a named measured mismatch (%s)", failure => {
		expect(repairWidthHint(rtl, failure)).toBeUndefined();
	},
);

it.each([
	rtl.replace("logic [", "logic signed ["),
	rtl.replace("parameter int", "parameter"),
	rtl.replace("assign", "// assign"),
	rtl.replace("t -", "$signed(t) -"),
	rtl + rtl,
])("skips unsupported or ambiguous declarations and expressions (%#)", source => {
	expect(repairWidthHint(source, "trip expected 0 got 1")).toBeUndefined();
});
