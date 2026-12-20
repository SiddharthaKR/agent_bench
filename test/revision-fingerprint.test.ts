import { describe, expect, it } from "vitest";
import { revisionFingerprint } from "../src/factory/revision-fingerprint.ts";

const fp = (text: string) => revisionFingerprint(text);
const A = "module m;\n  assign full = (wr_ptr - rd_ptr) >= DEPTH;\nendmodule\n";

describe("revisionFingerprint (REL3-A6 K7)", () => {
	it("ignores comments and formatting", () => {
		expect(fp(A)).toBeDefined();
		expect(fp("// why\nmodule m; assign full = (wr_ptr-rd_ptr)>=DEPTH; /* c */ endmodule")).toBe(fp(A));
		expect(fp(A.replace(">=", ">= /* w */"))).toBe(fp(A));
	});
	it.each([
		["operator", A, A.replace(">=", "==")],
		["statement order", "module m;\n assign b = 1;\n assign a = 2;\nendmodule", "module m;\n assign a = 2;\n assign b = 1;\nendmodule"],
		["signedness", "module m; logic signed [4:0] a; endmodule", "module m; logic [4:0] a; endmodule"],
		["literal width", "module m; assign a = 4'b1010; endmodule", "module m; assign a = 5'b1010; endmodule"],
		["token boundary", "module m; assign a = b c; endmodule", "module m; assign a = bc; endmodule"],
		["string text", 'module m; initial $display("a // b"); endmodule', 'module m; initial $display("a // c"); endmodule'],
		["escaped identifier", "module m; wire \\a+b ; endmodule", "module m; wire \\a+c ; endmodule"],
		["reset behavior", "module m; always @(posedge clk) if (!rst_n) q <= 0; endmodule", "module m; always @(posedge clk) if (rst_n) q <= 0; endmodule"],
	])("keeps a %s change distinct", (_n, a, b) => {
		expect(fp(a)).toBeDefined();
		expect(fp(a)).not.toBe(fp(b));
	});
	it("keeps text inside strings and does not read a comment marker there", () => {
		expect(fp('module m; initial $display("//x"); endmodule')).not.toBe(fp("module m; initial $display(); endmodule"));
	});
	it.each([
		["a compiler directive", "`define W 4\nmodule m; endmodule"],
		["a synthesis comment", "module m; // synthesis translate_off\nendmodule"],
		["a pragma comment", "module m; /* pragma attribute x */ endmodule"],
		["a synopsys comment", "module m; /* synopsys full_case */ endmodule"],
		["an unterminated block comment", "module m; /* oops endmodule"],
		["an unterminated string", 'module m; initial $display("x); endmodule'],
		["an unknown character", "module m; ¥ endmodule"],
	])("falls back to exact identity for %s", (_n, text) => {
		expect(fp(text)).toBeUndefined();
	});
});
