// Bring-up experiment: table and multiplier were forced into fabric logic.
(* use_dsp = "no" *)
module scaled_lookup (
    input  logic        clk,
    input  logic        in_valid,
    input  logic [9:0]  idx,
    input  logic [17:0] x,
    output logic        out_valid,
    output logic [35:0] y
);
    // y = coef[idx ^ x[9:0]] * x
    (* rom_style = "distributed" *) logic [17:0] rom [0:1023];
    initial begin
        for (int i = 0; i < 1024; i++)
            rom[i] = 18'((i * i * 37 + 11 * i + 5) & 18'h3FFFF);
    end

    logic [9:0]  idx_q;
    logic [17:0] x_q;
    logic [1:0]  v;

    always_ff @(posedge clk) begin
        idx_q <= idx;
        x_q   <= x;
        v[0]  <= in_valid;

        y     <= rom[idx_q ^ x_q[9:0]] * x_q;
        v[1]  <= v[0];
    end

    assign out_valid = v[1];
endmodule
