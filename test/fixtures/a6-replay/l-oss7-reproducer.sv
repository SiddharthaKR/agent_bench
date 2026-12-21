module acceptance_tb;
    // Parameters
    localparam int WIDTH = 8;
    localparam int DEPTH = 16;

    // DUT signals
    logic clk;
    logic rst;
    logic wr_en;
    logic [WIDTH-1:0] wr_data;
    logic rd_en;
    logic [WIDTH-1:0] rd_data;
    logic full;
    logic empty;

    // Instantiate DUT
    sync_fifo #(
        .WIDTH(WIDTH),
        .DEPTH(DEPTH)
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

    // Clock generation
    initial clk = 0;
    always #5 clk = ~clk; // 100MHz

    integer cycle;

    initial begin
        // Reset sequence
        rst = 1;
        wr_en = 0;
        rd_en = 0;
        wr_data = '0;
        cycle = 0;
        @(negedge clk);
        rst = 0;
        #10; // wait a few cycles

        // Write DEPTH+1 words to trigger overflow detection
        for (int i=0;i<DEPTH+1;i++) begin
            wr_data = i[WIDTH-1:0];
            @(negedge clk);
            wr_en = 1;
            #1; // hold before rising edge
            @(posedge clk);
            if (full !== ((i>=DEPTH)?1'b1:1'b0)) begin
                $fatal(1,"FAIL: full mismatch cycle %0d: expected %b observed %b",cycle,(i>=DEPTH?1'b1:1'b0),full);
            end
            if (empty !== 1'b0) begin
                $fatal(1,"FAIL: empty asserted after first write cycle %0d: expected 0 observed %b",cycle,empty);
            end
            wr_en = 0;
            cycle++;
        end

        // Read all words and check data order
        for (int i=0;i<DEPTH;i++) begin
            rd_en = 1;
            @(negedge clk);
            #1;
            @(posedge clk);
            if (rd_data !== i[WIDTH-1:0]) begin
                $fatal(1,"FAIL: data mismatch cycle %0d: expected %h observed %h",cycle,i[WIDTH-1:0],rd_data);
            end
            rd_en = 0;
            cycle++;
        end

        // After reads, FIFO should be empty
        if (empty !== 1'b1) begin
            $fatal(1,"FAIL: FIFO not empty after all reads cycle %0d: expected 1 observed %b",cycle,empty);
        end

        $display("PASS");
        $finish;
    end
endmodule
