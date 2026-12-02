module tb;
logic clk=0; always #5 clk=~clk;
logic rst=1, valid_i=0, data_i=0;
logic [7:0] crc;
dev_crc8_shift dut(.*);
task tick; @(posedge clk); #1; endtask
function automatic [7:0] ref_crc_byte(input [7:0] c, input [7:0] d);
    integer b;
    logic fb;
    begin
        ref_crc_byte = c;
        for (b = 7; b >= 0; b = b - 1) begin
            fb = ref_crc_byte[7] ^ d[b];
            ref_crc_byte = {ref_crc_byte[6:0], 1'b0} ^ (fb ? 8'h07 : 8'h00);
        end
    end
endfunction
task send_byte(input [7:0] d);
    integer b;
    for (b = 7; b >= 0; b = b - 1) begin
        valid_i = 1'b1;
        data_i  = d[b];
        tick;
    end
    valid_i = 1'b0;
endtask
logic [7:0] exp_crc;
initial begin
    tick; rst=0;
    if (crc !== 8'h00) $fatal(1, "FAIL reset crc=%h", crc);

    // Idle with valid_i=0 must hold crc
    data_i = 1'b1;
    tick;
    if (crc !== 8'h00) $fatal(1, "FAIL valid_i=0 moved crc=%h", crc);

    send_byte(8'h01);
    if (crc !== 8'h07) $fatal(1, "FAIL 0x01 crc=%h expected=07", crc);

    rst = 1; tick; rst = 0;
    send_byte(8'h02);
    if (crc !== 8'h0e) $fatal(1, "FAIL 0x02 crc=%h expected=0e", crc);

    rst = 1; tick; rst = 0;
    exp_crc = 8'h00;
    send_byte(8'hA5); exp_crc = ref_crc_byte(exp_crc, 8'hA5);
    if (crc !== exp_crc) $fatal(1, "FAIL 0xA5 crc=%h expected=%h", crc, exp_crc);
    send_byte(8'h3C); exp_crc = ref_crc_byte(exp_crc, 8'h3C);
    if (crc !== exp_crc) $fatal(1, "FAIL 0xA5+0x3C crc=%h expected=%h", crc, exp_crc);

    $display("PASS dev-crc8-shift"); $finish;
end
endmodule
