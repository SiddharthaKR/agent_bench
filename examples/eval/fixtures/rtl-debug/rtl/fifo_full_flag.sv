module fifo_full_flag (
    input  logic       clk,
    input  logic       rst,
    input  logic       wr_en,
    input  logic [7:0] wr_data,
    input  logic       rd_en,
    output logic [7:0] rd_data,
    output logic       full,
    output logic       empty
);
    logic [7:0] mem [0:7];
    logic [3:0] wr_ptr, rd_ptr;

    assign empty   = (wr_ptr == rd_ptr);
    assign full    = (wr_ptr[2:0] == rd_ptr[2:0]);
    assign rd_data = mem[rd_ptr[2:0]];

    always_ff @(posedge clk) begin
        if (rst) begin
            wr_ptr <= 4'd0;
            rd_ptr <= 4'd0;
        end else begin
            if (wr_en && !full) begin
                mem[wr_ptr[2:0]] <= wr_data;
                wr_ptr <= wr_ptr + 4'd1;
            end
            if (rd_en && !empty) begin
                rd_ptr <= rd_ptr + 4'd1;
            end
        end
    end
endmodule
