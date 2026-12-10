// Reset discards everything, but an extra output register adds a cycle of latency.
module d2_reset_pipe (
    input logic clk, input logic rst, input logic in_valid, input logic [7:0] in_data,
    output logic out_valid, output logic [7:0] out_data
);
    logic v1, v2, v3; logic [7:0] d1, d2, d3;
    initial begin v1 = 0; v2 = 0; v3 = 0; out_valid = 0; d1 = 0; d2 = 0; d3 = 0; out_data = 0; end
    always_ff @(posedge clk) begin
        if (rst) begin v1 <= 0; v2 <= 0; v3 <= 0; out_valid <= 0; end
        else begin v1 <= in_valid; v2 <= v1; v3 <= v2; out_valid <= v3; end
        d1 <= in_data; d2 <= d1; d3 <= d2; out_data <= d3;
    end
endmodule
