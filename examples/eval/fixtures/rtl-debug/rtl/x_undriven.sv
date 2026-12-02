module x_undriven (
    input  logic [7:0] data_i,
    input  logic       valid_i,
    output logic [7:0] data_o,
    output logic       valid_o
);
    always_comb begin
        data_o = data_i ^ 8'hA5;
    end
endmodule
