import type { Spec } from "./parser.ts";

export function slave(spec: Spec) {
	const w = spec.width, data = "[" + (w - 1) + ":0] ", strb = "[" + (w / 8 - 1) + ":0] ";
	const ports = ["input wire aclk, aresetn", "input wire [31:0] s_axi_awaddr", "input wire s_axi_awvalid", "output wire s_axi_awready",
		"input wire " + data + "s_axi_wdata", "input wire " + strb + "s_axi_wstrb", "input wire s_axi_wvalid", "output wire s_axi_wready",
		"output reg [1:0] s_axi_bresp", "output reg s_axi_bvalid", "input wire s_axi_bready", "input wire [31:0] s_axi_araddr",
		"input wire s_axi_arvalid", "output wire s_axi_arready", "output reg " + data + "s_axi_rdata", "output reg [1:0] s_axi_rresp", "output reg s_axi_rvalid", "input wire s_axi_rready"];
	const reset: string[] = [], defaults: string[] = [], writes: string[] = [], reads: string[] = [];
	for (const r of spec.registers) {
		const addr = "32'h" + (spec.base + r.offset).toString(16) + ": begin";
		if (r.access !== "ro") writes.push(addr);
		if (r.access !== "wo") reads.push(addr);
		for (const f of r.fields) {
			const n = r.name + "_" + f.name, size = f.hi - f.lo + 1, range = size === 1 ? "" : "[" + (size - 1) + ":0] ", slice = "[" + f.hi + ":" + f.lo + "]";
			ports.push((r.access === "ro" ? "input wire " : "output reg ") + range + n);
			if (r.access !== "wo") reads.push("  s_axi_rdata" + slice + " <= " + n + ";");
			if (r.access === "ro") continue;
			reset.push(n + " <= " + size + "'h" + f.reset.toString(16) + ";");
			if (r.access === "wo") defaults.push(n + " <= '0;");
			if (r.access === "rw1c") {
				ports.push("input wire " + range + n + "_set"); defaults.push(n + " <= " + n + " | " + n + "_set;");
				writes.push("  " + n + " <= (" + n + " & ~(wd" + slice + " & mask" + slice + ")) | " + n + "_set;");
			} else writes.push("  " + n + " <= " + (r.access === "rw" ? "(" + n + " & ~mask" + slice + ") | " : "") + "(wd" + slice + " & mask" + slice + ");");
		}
		if (r.access !== "ro") writes.push("end");
		if (r.access !== "wo") reads.push("end");
	}
	return ["module " + spec.name + "_regs (", ports.map(p => "  " + p).join(",\n"), ");",
		"reg aw_full, w_full;", "reg [31:0] aw;", "reg " + data + "wd;", "reg " + strb + "ws;", "wire " + data + "mask;",
	"for (genvar byte_i=0; byte_i<" + w / 8 + "; byte_i=byte_i+1) assign mask[byte_i*8+:8] = {8{ws[byte_i]}};",
		"assign s_axi_awready = aresetn && !aw_full && !s_axi_bvalid;", "assign s_axi_wready = aresetn && !w_full && !s_axi_bvalid;",
		"assign s_axi_arready = aresetn && !s_axi_rvalid;", "always @(posedge aclk) begin", "  if (!aresetn) begin",
	...["aw_full <= 0;", "w_full <= 0;", "s_axi_bvalid <= 0;", "s_axi_rvalid <= 0;", "s_axi_rdata <= 0;", "s_axi_rresp <= 0;", "s_axi_bresp <= 0;", ...reset].map(s => "    " + s),
		"  end else begin", ...defaults.map(s => "    " + s), "    if (s_axi_bready) s_axi_bvalid <= 0;", "    if (s_axi_rready) s_axi_rvalid <= 0;",
		"    if (s_axi_awready && s_axi_awvalid) begin aw <= s_axi_awaddr; aw_full <= 1; end",
		"    if (s_axi_wready && s_axi_wvalid) begin wd <= s_axi_wdata; ws <= s_axi_wstrb; w_full <= 1; end",
		"    if (aw_full && w_full) begin", "      aw_full <= 0; w_full <= 0; s_axi_bvalid <= 1; s_axi_bresp <= 0;", "      case (aw)",
	...writes.map(s => "        " + s), "        default: s_axi_bresp <= 2'b10;", "      endcase", "    end",
		"    if (s_axi_arready && s_axi_arvalid) begin", "      s_axi_rvalid <= 1; s_axi_rdata <= 0; s_axi_rresp <= 0;", "      case (s_axi_araddr)",
	...reads.map(s => "        " + s), "        default: s_axi_rresp <= 2'b10;", "      endcase", "    end", "  end", "end", "endmodule", ""].join("\n");
}

