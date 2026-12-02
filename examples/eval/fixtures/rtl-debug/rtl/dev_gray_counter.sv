module dev_gray_counter (
    input  logic       clk,
    input  logic       rst,
    input  logic       en,
    output logic [3:0] gray
);
    logic [3:0] bin_q;

    always_ff @(posedge clk) begin
        if (rst)
            bin_q <= 4'd0;
        else if (en)
            bin_q <= bin_q + 4'd1;
    end

    assign gray = {bin_q[3], bin_q[3] ^ bin_q[2], bin_q[2] ^ bin_q[0], bin_q[1] ^ bin_q[0]};
endmodule
