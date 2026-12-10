module public_repro;
    localparam int L = 18;
    reg clk = 0, rst = 1;
    reg [1:0] req = 0;
    wire [1:0] gnt;
    acc_fsm_arb dut(.clk(clk), .rst(rst), .req(req), .gnt(gnt));

    integer seq [0:L-1];
    integer i, errors;
    reg last;
    reg [1:0] expv;

    task tick; #2 clk = 1; #1; clk = 0; #1; endtask

    initial begin
        seq[0] = 1;
        seq[1] = 3;
        seq[2] = 3;
        seq[3] = 0;
        seq[4] = 1;
        seq[5] = 3;
        seq[6] = 0;
        seq[7] = 1;
        seq[8] = 3;
        seq[9] = 3;
        seq[10] = 3;
        seq[11] = 0;
        seq[12] = 3;
        seq[13] = 1;
        seq[14] = 3;
        seq[15] = 0;
        seq[16] = 1;
        seq[17] = 3;
        errors = 0; last = 1;
        tick();
        rst = 0;
        for (i = 0; i < L; i = i + 1) begin
            req = seq[i];
            tick();
            case (req)
                2'b01: begin expv = 2'b01; last = 0; end
                2'b10: begin expv = 2'b10; last = 1; end
                2'b11: begin
                    if (last) begin expv = 2'b01; last = 0; end
                    else begin expv = 2'b10; last = 1; end
                end
                default: expv = 2'b00;
            endcase
            if (gnt !== expv) begin
                $display("cycle %0d: gnt expected %0d, got %0d (req=%0d)", i + 1, expv, gnt, req);
                errors = errors + 1;
            end
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
