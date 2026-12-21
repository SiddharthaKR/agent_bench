// Synchronous FIFO with a power-of-two depth.
module sync_fifo #(
    parameter int WIDTH = 8,
    parameter int DEPTH = 16
) (
    input  logic             clk,
    input  logic             rst,
    input  logic             wr_en,
    input  logic [WIDTH-1:0] wr_data,
    input  logic             rd_en,
    output logic [WIDTH-1:0] rd_data,
    output logic             full,
    output logic             empty
);
    localparam int AW = $clog2(DEPTH);
    // Memory array
    logic [WIDTH-1:0] mem [DEPTH];
    // Pointers with one extra bit for wrap detection
    logic [AW:0] wr_ptr, rd_ptr;
    // Count of stored words (needs DEPTH+1 bits to detect full)
    localparam int COUNT_W = $clog2(DEPTH + 1);
    logic [COUNT_W-1:0] cnt;

    // Status signals
    assign empty = (cnt == '0);
    assign full  = (cnt == DEPTH[COUNT_W-1:0]);
    assign rd_data = mem[rd_ptr[AW-1:0]];

    always_ff @(posedge clk) begin
        if (rst) begin
            wr_ptr <= '0;
            rd_ptr <= '0;
            cnt   <= '0;
        end else begin
            // Write logic
            if (wr_en && !full) begin
                mem[wr_ptr[AW-1:0]] <= wr_data;
                wr_ptr <= wr_ptr + 1'b1;
            end
            // Read logic
            if (rd_en && !empty) begin
                rd_ptr <= rd_ptr + 1'b1;
            end
            // Update count
            cnt <= cnt + ((wr_en && !full)?1:0) - ((rd_en && !empty)?1:0);
    end
endmodule
