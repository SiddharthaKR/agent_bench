module acceptance_tb;
    // Clock generation
    logic clk;
    initial clk = 0;
    always #5 clk = ~clk; // 100MHz clock, period 10ns

    // DUT signals
    logic rst;
    logic wr_en;
    logic [7:0] wr_data;
    logic rd_en;
    logic [7:0] rd_data;
    logic full;
    logic empty;

    // Instantiate the FIFO with DEPTH=16, WIDTH=8
    sync_fifo #(
        .WIDTH(8),
        .DEPTH(16)
    ) u_fifo (
        .clk(clk),
        .rst(rst),
        .wr_en(wr_en),
        .wr_data(wr_data),
        .rd_en(rd_en),
        .rd_data(rd_data),
        .full(full),
        .empty(empty)
    );

    initial begin
        // Reset sequence
        rst = 1;
        wr_en = 0;
        rd_en = 0;
        @(posedge clk);
        #1 rst = 0;

        // Write 16 words into FIFO and check full status
        for (int i = 0; i < 16; i++) begin
            @(negedge clk); // set inputs before rising edge
            wr_data = i[7:0];
            wr_en   = 1;
            @(posedge clk);
            if (i == 15) begin
                if (full !== 0)
                    $fatal(1, "FAIL: FIFO reported full on last write at %0d", i);
            end else begin
                if (full === 1)
                    $fatal(1, "FAIL: FIFO reported full too early at %0d", i);
            end
            wr_en   = 0;
        end

        // Read back all words and check data
        for (int i = 0; i < 16; i++) begin
            @(negedge clk);
            rd_en = 1;
            @(posedge clk);
            if (rd_data !== i[7:0])
                $fatal(1, "FAIL: read mismatch at %0d expected %h got %h", i, i[7:0], rd_data);
            rd_en = 0;
        end

        // FIFO should be empty now
        if (!empty)
            $fatal(1, "FAIL: FIFO not empty after reads");

        $display("PASS");
        $finish;
    end
endmodule
