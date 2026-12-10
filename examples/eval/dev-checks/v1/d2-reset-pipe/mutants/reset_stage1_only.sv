// Only the first stage honours reset (the original defect with a rewritten body).
module d2_reset_pipe (
    input logic clk, input logic rst, input logic in_valid, input logic [7:0] in_data,
    output logic out_valid, output logic [7:0] out_data
);
    logic v1, v2; logic [7:0] d1, d2;
    initial begin v1 = 0; v2 = 0; out_valid = 0; d1 = 0; d2 = 0; out_data = 0; end
    always_ff @(posedge clk) begin
        if (rst) v1 <= 1'b0; else v1 <= in_valid;
        v2 <= v1; out_valid <= v2;
        d1 <= in_data; d2 <= d1; out_data <= d2;
    end
endmodule
