module acc_lane #(
    parameter int W = 4,
    parameter int STEP = 1
) (
    input  logic         clk,
    input  logic         rst,
    input  logic [W-1:0] d,
    output logic [W-1:0] q
);
    always_ff @(posedge clk) begin
        if (rst)
            q <= '0;
        else
            q <= d + STEP;
    end
endmodule

module acc_integ_lanes_top #(
    parameter int W = 4,
    parameter int N = 2
) (
    input  logic           clk,
    input  logic           rst,
    input  logic [N*W-1:0] din,
    output logic [N*W-1:0] dout
);
    for (genvar i = 0; i < N; i++) begin : g_lane
        acc_lane #(.W(W), .STEP(i + 1)) u_lane (
            .clk(clk),
            .rst(rst),
            .d(din[W-1:0]),
            .q(dout[i*W +: W])
        );
    end
endmodule
