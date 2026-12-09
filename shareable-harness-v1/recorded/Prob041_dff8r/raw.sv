module TopModule (
    input clk,
    input reset,
    input [7:0] d,
    output reg [7:0] q
);

    // Declare 8 D flip-flops (q[7:0])
    // The behavior is implemented using an always_ff block for synchronous logic

    always @(posedge clk or posedge reset) begin
        if (reset) begin
            // Active high synchronous reset sets output to zero
            q <= 8'b00000000;
        end else begin
            // On positive clock edge, load the input d
            q <= d;
        end
    end

endmodule
