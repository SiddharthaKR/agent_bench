// Correct rst/load priority, but a load also clears the sticky flag (extra behaviour change).
module d2_reset_load (
    input  logic clk, input logic rst, input logic load, input logic en,
    input  logic [3:0] d, output logic [3:0] q, output logic full
);
    initial begin q = 4'd0; full = 1'b0; end
    always_ff @(posedge clk) begin
        if (rst) begin
            q <= 4'd0; full <= 1'b0;
        end else if (load) begin
            q <= d; full <= 1'b0;
        end else begin
            if (en) q <= q + 4'd1;
            if (q == 4'd15) full <= 1'b1;
        end
    end
endmodule
