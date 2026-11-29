module counter (
    input clk,
    input rst,
    input en,
    output reg [7:0] q
);

    // Counter logic:
    // If reset is high, count resets to 0.
    // If enabled and not reset, count increments.
    // Otherwise, count holds its value.
    always @(posedge clk) begin
        if (rst) begin
            q <= 8'b0;
        end else if (en) begin
            // Up counter: count <= count + 1
            q <= q + 1'b1;
        end
        // Implicit else: q <= q (hold state)
    end

endmodule
