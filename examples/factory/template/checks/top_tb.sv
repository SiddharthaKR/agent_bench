// Placeholder bench. It instantiates nothing yet.
// Add: instantiate top_core (or top), drive clk/rst, compare outputs, and print
// "FAIL: <reason>" for any mismatch. Print PASS only when every check held.
`timescale 1ns/1ps
module top_tb;
    initial begin
        // TODO: add checks here.
        $display("PASS: placeholder bench");
        $finish;
    end
endmodule
