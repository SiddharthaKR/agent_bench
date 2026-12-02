module reset_midwork (
    input  logic        clk,
    input  logic        rst,
    input  logic        valid,
    input  logic [7:0]  din,
    output logic [15:0] sum
);
    always_ff @(posedge clk) begin
        if (rst && !valid)
            sum <= 16'd0;
        else if (valid)
            sum <= sum + din;
    end
endmodule
