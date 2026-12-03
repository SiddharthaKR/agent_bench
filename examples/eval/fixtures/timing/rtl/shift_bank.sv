module shift_bank (
    input  logic          clk,
    input  logic          clr,
    input  logic          en,
    input  logic          hold,
    input  logic [127:0]  din,
    output logic [2047:0] dout
);
    // Control flops and the load strobe are kept so they stay visible in the netlist for debug probes.
    (* dont_touch = "true" *) logic clr_q;
    (* dont_touch = "true" *) logic en_q;
    (* dont_touch = "true" *) logic hold_q;
    (* dont_touch = "true" *) logic load;
    logic [127:0]  din_q;
    logic [2047:0] bank;

    assign load = en_q & ~hold_q;

    always_ff @(posedge clk) begin
        clr_q  <= clr;
        en_q   <= en;
        hold_q <= hold;
        din_q  <= din;

        if (clr_q)
            bank <= '0;
        else if (load)
            bank <= {bank[1919:0], din_q};
    end

    assign dout = bank;
endmodule
