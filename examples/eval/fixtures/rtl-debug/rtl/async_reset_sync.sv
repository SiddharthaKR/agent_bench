module async_reset_sync (
    input  logic clk,
    input  logic async_rst,
    output logic sync_rst
);
    logic ff0, ff1;

    always_ff @(posedge clk or posedge async_rst) begin
        if (async_rst) begin
            ff0 <= 1'b1;
            ff1 <= 1'b1;
        end else begin
            ff0 <= 1'b0;
            ff1 <= ff0;
        end
    end

    assign sync_rst = ff1 & async_rst;
endmodule
