module TopModule (
    input clk,
    input reset,
    input [7:0] d,
    output reg [7:0] q
);

    // The specification requires 8 D flip-flops with active high synchronous reset
    // setting the output to zero.

    always @(posedge clk) begin
        if (reset) begin
            // Synchronous reset sets output to zero
            q <= 8'b0;
        end else begin
            // Normal operation: DFF captures input D
            q <= d;
        end
    end

endmodule
