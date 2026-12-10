module d2_integ_mod #(
    parameter int W = 8,
    parameter int LIMIT = 10
) (
    input  logic         clk,
    input  logic         rst,
    input  logic         en,
    output logic [W-1:0] count,
    output logic         wrap
);
    assign wrap = (count == LIMIT - 1);

    always_ff @(posedge clk) begin
        if (rst)
            count <= '0;
        else if (en)
            count <= wrap ? '0 : count + 1'b1;
    end
endmodule

module d2_integ_wrapcnt_top #(
    parameter int W = 8,
    parameter int LIMIT = 10
) (
    input  logic         clk,
    input  logic         rst,
    input  logic         en,
    output logic [W-1:0] count,
    output logic         wrap
);
    d2_integ_mod #(LIMIT, W) u_mod (
        .clk(clk),
        .rst(rst),
        .en(en),
        .count(count),
        .wrap(wrap)
    );
endmodule
