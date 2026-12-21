// factory/tests/acceptance_tb.sv
//
// Self‑checking bench for sync_fifo.
// Fails on current design (full asserted after 15 writes).
// Passes once the FIFO accepts all 16 words.

`timescale 1ns/1ps

module acceptance_tb;

    // Parameters matching the DUT
    localparam int WIDTH = 8;
    localparam int DEPTH = 16;

    // Clock and reset
    logic clk;
    logic rst;

    // FIFO ports
    logic wr_en;
    logic [WIDTH-1:0] wr_data;
    logic rd_en;
    logic [WIDTH-1:0] rd_data;
    logic full;
    logic empty;

    // Instantiate the DUT exactly as in stream_top
    sync_fifo #(
        .WIDTH(WIDTH),
        .DEPTH(DEPTH)
    ) u_fifo (
        .clk   (clk),
        .rst   (rst),
        .wr_en (wr_en),
        .wr_data(wr_data),
        .rd_en (rd_en),
        .rd_data(rd_data),
        .full  (full),
        .empty (empty)
    );

    // Clock generation: 10‑ns period
    always #5 clk = ~clk;

    // Test stimulus
    initial begin
        // Initialize signals
        clk   = 0;
        rst   = 1;
        wr_en = 0;
        rd_en = 0;
        wr_data = '0;

        // Hold reset for two cycles
        #20;
        rst = 0;

        // Write 16 words, one per cycle
        repeat (DEPTH) begin
            @(negedge clk);          // set inputs before rising edge
            wr_en   = 1;
            wr_data = $urandom_range(0, 255);
            #0;                      // allow nonblocking assignments to take effect
            @(posedge clk);          // wait for the cycle to complete

            // Check that full is asserted only after the last write
            if (full && ($countones(wr_en) < DEPTH)) begin
                $fatal(1, "FAIL: FIFO reported full too early at count %0d", $countones(wr_en));
            end
        end

        // After 16 writes, full should be asserted
        @(negedge clk);
        wr_en = 0;   // stop writing
        #0;
        if (!full) begin
            $fatal(1, "FAIL: FIFO did not report full after %0d writes", DEPTH);
        end

        // Verify that the FIFO can still accept a read (empty should be false)
        rd_en = 1;
        @(posedge clk);
        if (empty) begin
            $fatal(1, "FAIL: FIFO reported empty when data is present");
        end

        // All checks passed
        $display("PASS: sync_fifo accepts all %0d words correctly", DEPTH);
        $finish;
    end

endmodule
