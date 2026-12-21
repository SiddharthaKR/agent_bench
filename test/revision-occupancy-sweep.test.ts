import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// REL3-A6 K7 control, from the plan's "Independent RTL control". Isolated from worker prompts: nothing here is exported.
const iverilog = spawnSync("iverilog", ["-V"], { encoding: "utf8" });
const available = iverilog.status === 0;

const bench = `module t;
  localparam int DEPTH = 16, AW = 4;
  logic [AW:0] wr_ptr, rd_ptr;
  wire f_ge = (wr_ptr - rd_ptr) >= DEPTH;
  wire f_eq = (wr_ptr - rd_ptr) == DEPTH;
  wire f_ex = (wr_ptr[AW-1:0] == rd_ptr[AW-1:0]) && (wr_ptr[AW] != rd_ptr[AW]);
  int ge_bad = 0, eq_bad = 0, ex_bad = 0, total = 0;
  initial begin
    for (int r = 0; r < 32; r++) for (int occ = 0; occ <= 16; occ++) begin
      rd_ptr = r[AW:0]; wr_ptr = (r + occ) % 32;
      #1;
      total++;
      if (f_ge !== (occ == DEPTH)) ge_bad++;
      if (f_eq !== (occ == DEPTH)) eq_bad++;
      if (f_ex !== (occ == DEPTH)) ex_bad++;
    end
    $display("RESULT total=%0d ge=%0d eq=%0d ex=%0d", total, ge_bad, eq_bad, ex_bad);
  end
endmodule
`;

describe("occupancy state sweep (REL3-A6 K7 control)", () => {
	it.skipIf(!available)("measures both rejected full expressions and the extra-bit control over 544 states", () => {
		const dir = mkdtempSync(join(tmpdir(), "k7-sweep-"));
		try {
			writeFileSync(join(dir, "t.sv"), bench);
			execFileSync("iverilog", ["-g2012", "-o", join(dir, "t.vvp"), join(dir, "t.sv")]);
			const out = execFileSync("vvp", [join(dir, "t.vvp")], { encoding: "utf8" });
			expect(out).toContain("RESULT total=544 ge=120 eq=16 ex=0");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
