module d2_integ_acc #(
    parameter int W = 8
) (
    input  logic         clk,
    input  logic         rst,
    input  logic         en,
    input  logic [W-1:0] din,
    output logic [W-1:0] total
);
    always_ff @(posedge clk) begin
        if (rst)
            total <= '0;
        else if (en)
            total <= total + din;
    end
endmodule

module d2_integ_polarity_top #(
    parameter int W = 8
) (
    input  logic         clk,
    input  logic         rst_n,
    input  logic         en,
    input  logic [W-1:0] din,
    output logic [W-1:0] total
);
    d2_integ_acc #(.W(W)) u_acc (
        .clk(clk),
        .rst(rst_n),
        .en(en),
        .din(din),
        .total(total)
    );
endmodule
