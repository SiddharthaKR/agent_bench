module counter_wrap #(
    parameter int N = 10
) (
    input  logic       clk,
    input  logic       rst,
    input  logic       en,
    output logic [3:0] count,
    output logic       wrap
);
    logic terminal;

    assign terminal = (count == N[3:0]);
    assign wrap     = en && terminal;

    always_ff @(posedge clk) begin
        if (rst) begin
            count <= 4'd0;
        end else if (en) begin
            if (terminal)
                count <= 4'd0;
            else
                count <= count + 4'd1;
        end
    end
endmodule
