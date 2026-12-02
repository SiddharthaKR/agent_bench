module one_cycle (
    input  logic       clk,
    input  logic       rst,
    input  logic       in_valid,
    input  logic [7:0] in_data,
    output logic       out_valid,
    output logic [7:0] out_data
);
    logic       valid_d;
    logic [7:0] data_d;

    always_ff @(posedge clk) begin
        if (rst) begin
            valid_d   <= 1'b0;
            out_valid <= 1'b0;
            out_data  <= 8'd0;
        end else begin
            valid_d   <= in_valid;
            data_d    <= in_data;
            out_valid <= in_valid;
            if (valid_d)
                out_data <= data_d + 8'd1;
        end
    end
endmodule
