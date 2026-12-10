module d2_integ_step #(
    parameter int W = 8,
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

module d2_integ_chain_top #(
    parameter int W = 8,
    parameter int S1 = 3,
    parameter int S2 = 10
) (
    input  logic         clk,
    input  logic         rst,
    input  logic [W-1:0] d,
    output logic [W-1:0] q
);
    logic [W-1:0] mid;

    d2_integ_step #(.W(W), .STEP(S1)) u_first (
        .clk(clk),
        .rst(rst),
        .d(d),
        .q(mid)
    );

    d2_integ_step #(.W(W), .STEP(S2)) u_second (
        .clk(clk),
        .rst(rst),
        .d(d),
        .q(q)
    );
endmodule
