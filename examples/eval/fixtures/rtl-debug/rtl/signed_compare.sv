module signed_compare (
    input  logic signed [15:0] sample,
    input  logic signed [15:0] threshold,
    output logic signed [15:0] out_sample,
    output logic               limited
);
    always_comb begin
        if ($unsigned(sample) < $unsigned(threshold)) begin
            out_sample = threshold;
            limited    = 1'b1;
        end else begin
            out_sample = sample;
            limited    = 1'b0;
        end
    end
endmodule
