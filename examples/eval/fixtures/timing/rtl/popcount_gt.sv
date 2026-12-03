module popcount_gt (
    input  logic        clk,
    input  logic        in_valid,
    input  logic [95:0] in_data,
    input  logic [6:0]  thr,
    output logic        out_valid,
    output logic        out_gt
);
    logic [95:0] d0, d1;
    logic [6:0]  t0, t1;
    logic [2:0]  v;

    always_ff @(posedge clk) begin
        d0 <= in_data;
        t0 <= thr;
        v[0] <= in_valid;

        d1 <= d0;
        t1 <= t0;
        v[1] <= v[0];

        out_gt <= ($countones(d1) > t1);
        v[2] <= v[1];
    end

    assign out_valid = v[2];
endmodule
