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
    logic [WIDTH-1:0] mem [DEPTH];
    logic [AW:0] wr_ptr, rd_ptr;
    logic full_reg;
    assign empty = wr_ptr == rd_ptr;
    assign full = full_reg;
    assign rd_data = mem[rd_ptr[AW-1:0]];
    always_ff @(posedge clk) begin
        if (rst) begin
            wr_ptr <= '0;
            rd_ptr <= '0;
            full_reg <= 1'b0;
        end else begin
            logic [AW:0] new_wr_ptr = wr_ptr;
            if (wr_en && !full_reg) begin
                mem[wr_ptr[AW-1:0]] <= wr_data;
                new_wr_ptr <= wr_ptr + 1'b1;
            end
            if (rd_en && !empty) rd_ptr <= rd_ptr + 1'b1;
            // Update full flag based on new write pointer
            full_reg <= (new_wr_ptr - rd_ptr) == DEPTH;
        end
    end
endmodule
