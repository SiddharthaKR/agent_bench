module sat_add_overflow (
    input  logic signed [7:0] a,
    input  logic signed [7:0] b,
    output logic signed [7:0] sum
);
    logic [8:0] ext_sum;
    logic       pos_ovf, neg_ovf;

    assign ext_sum = {a[7], a} + {b[7], b};
    assign pos_ovf = !a[7] && !b[7] && ext_sum[8];
    assign neg_ovf = a[7] && b[7] && !ext_sum[8];
    assign sum     = pos_ovf ? 8'sh7F : (neg_ovf ? -8'sd128 : ext_sum[7:0]);
endmodule
