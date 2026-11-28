// Generates an AXI4-Lite slave SystemVerilog module from a validated register-map spec; used by regmap/generate.ts.
import type { Register, Spec } from "./parser.ts";

interface RegisterLogic {
	ports: string[];
	reset: string[];
	defaults: string[];
	writes: string[];
	reads: string[];
}

function collectRegisterLogic(spec: Spec): RegisterLogic {
	const ports: string[] = [];
	const reset: string[] = [];
	const defaults: string[] = [];
	const writes: string[] = [];
	const reads: string[] = [];

	for (const reg of spec.registers) {
		appendRegisterCases(spec.base, reg, { ports, reset, defaults, writes, reads });
	}
	return { ports, reset, defaults, writes, reads };
}

function appendRegisterCases(base: number, reg: Register, out: RegisterLogic): void {
	const addrCase = "32'h" + (base + reg.offset).toString(16) + ": begin";
	if (reg.access !== "ro") out.writes.push(addrCase);
	if (reg.access !== "wo") out.reads.push(addrCase);

	for (const field of reg.fields) {
		const portName = reg.name + "_" + field.name;
		const size = field.hi - field.lo + 1;
		const range = size === 1 ? "" : "[" + (size - 1) + ":0] ";
		const slice = "[" + field.hi + ":" + field.lo + "]";

		out.ports.push((reg.access === "ro" ? "input wire " : "output reg ") + range + portName);
		if (reg.access !== "wo") {
			out.reads.push("  s_axi_rdata" + slice + " <= " + portName + ";");
		}
		if (reg.access === "ro") continue;

		out.reset.push(portName + " <= " + size + "'h" + field.reset.toString(16) + ";");
		if (reg.access === "wo") {
			out.defaults.push(portName + " <= '0;");
		}
		if (reg.access === "rw1c") {
			out.ports.push("input wire " + range + portName + "_set");
			out.defaults.push(portName + " <= " + portName + " | " + portName + "_set;");
			out.writes.push(`  ${portName} <= (${portName} & ~(wd${slice} & mask${slice})) | ${portName}_set;`);
		} else {
			const preserve = reg.access === "rw" ? `(${portName} & ~mask${slice}) | ` : "";
			out.writes.push(`  ${portName} <= ${preserve}(wd${slice} & mask${slice});`);
		}
	}

	if (reg.access !== "ro") out.writes.push("end");
	if (reg.access !== "wo") out.reads.push("end");
}

function indentLines(lines: string[], spaces: number): string {
	const pad = " ".repeat(spaces);
	return lines.map(line => pad + line).join("\n");
}

/** Render the AXI4-Lite slave SystemVerilog module for `spec`. */
export function generateAxiLiteSlave(spec: Spec): string {
	const width = spec.width;
	const byteCount = width / 8;
	const dataRange = `[${width - 1}:0] `;
	const strbRange = `[${byteCount - 1}:0] `;
	const logic = collectRegisterLogic(spec);

	// AXI4-Lite interface ports followed by per-field register ports.
	const allPorts = [
		"input wire aclk, aresetn",
		"input wire [31:0] s_axi_awaddr",
		"input wire s_axi_awvalid",
		"output wire s_axi_awready",
		`input wire ${dataRange}s_axi_wdata`,
		`input wire ${strbRange}s_axi_wstrb`,
		"input wire s_axi_wvalid",
		"output wire s_axi_wready",
		"output reg [1:0] s_axi_bresp",
		"output reg s_axi_bvalid",
		"input wire s_axi_bready",
		"input wire [31:0] s_axi_araddr",
		"input wire s_axi_arvalid",
		"output wire s_axi_arready",
		`output reg ${dataRange}s_axi_rdata`,
		"output reg [1:0] s_axi_rresp",
		"output reg s_axi_rvalid",
		"input wire s_axi_rready",
		...logic.ports,
	];

	const resetLines = [
		"aw_full <= 0;",
		"w_full <= 0;",
		"s_axi_bvalid <= 0;",
		"s_axi_rvalid <= 0;",
		"s_axi_rdata <= 0;",
		"s_axi_rresp <= 0;",
		"s_axi_bresp <= 0;",
		...logic.reset,
	];

	const defaultsBlock = logic.defaults.length ? indentLines(logic.defaults, 4) + "\n" : "";

	// Template layout: ports -> byte-enable mask -> AXI4-Lite handshakes -> reset -> write channel -> read channel.
	return `module ${spec.name}_regs (
${indentLines(allPorts, 2).split("\n").join(",\n")}
);
reg aw_full, w_full;
reg [31:0] aw;
reg ${dataRange}wd;
reg ${strbRange}ws;
wire ${dataRange}mask;
for (genvar byte_i=0; byte_i<${byteCount}; byte_i=byte_i+1) assign mask[byte_i*8+:8] = {8{ws[byte_i]}};
assign s_axi_awready = aresetn && !aw_full && !s_axi_bvalid;
assign s_axi_wready = aresetn && !w_full && !s_axi_bvalid;
assign s_axi_arready = aresetn && !s_axi_rvalid;
always @(posedge aclk) begin
  if (!aresetn) begin
${indentLines(resetLines, 4)}
  end else begin
${defaultsBlock}    if (s_axi_bready) s_axi_bvalid <= 0;
    if (s_axi_rready) s_axi_rvalid <= 0;
    if (s_axi_awready && s_axi_awvalid) begin aw <= s_axi_awaddr; aw_full <= 1; end
    if (s_axi_wready && s_axi_wvalid) begin wd <= s_axi_wdata; ws <= s_axi_wstrb; w_full <= 1; end
    if (aw_full && w_full) begin
      aw_full <= 0; w_full <= 0; s_axi_bvalid <= 1; s_axi_bresp <= 0;
      case (aw)
${indentLines(logic.writes, 8)}
        default: s_axi_bresp <= 2'b10;
      endcase
    end
    if (s_axi_arready && s_axi_arvalid) begin
      s_axi_rvalid <= 1; s_axi_rdata <= 0; s_axi_rresp <= 0;
      case (s_axi_araddr)
${indentLines(logic.reads, 8)}
        default: s_axi_rresp <= 2'b10;
      endcase
    end
  end
end
endmodule
`;
}
