module d2_cnt_core #(
    parameter int W = 8,
    parameter int DIV = 4
) (
    input  logic         clk,
    input  logic         rst,
    input  logic         en,
    output logic [W-1:0] count,
    output logic         tick
);
    logic [7:0] phase;

    assign tick = en && (phase == DIV - 1);

    always_ff @(posedge clk) begin
        if (rst) begin
            count <= '0;
            phase <= 8'd0;
        end else if (en) begin
            count <= count + 1'b1;
            if (phase == DIV - 1)
                phase <= 8'd0;
            else
                phase <= phase + 8'd1;
        end
    end
endmodule

module d2_cnt_top #(
    parameter int W = 8,
    parameter int DIV = 4
) (
    input  logic         clk,
    input  logic         rst,
    input  logic         en,
    output logic [W-1:0] count,
    output logic         tick
);
    logic tick_core;

    d2_cnt_core #(.W(W), .DIV(DIV)) u_core (
        .clk(clk),
        .rst(rst),
        .en(en),
        .count(count),
        .tick(tick_core)
    );
endmodule
