module dev_crc8_shift (
    input  logic       clk,
    input  logic       rst,
    input  logic       valid_i,
    input  logic       data_i,
    output logic [7:0] crc
);
    logic fb;

    assign fb = crc[7] ^ data_i;

    always_ff @(posedge clk) begin
        if (rst)
            crc <= 8'h00;
        else if (valid_i)
            crc <= {1'b0, crc[7:1]} ^ (fb ? 8'h07 : 8'h00);
    end
endmodule
