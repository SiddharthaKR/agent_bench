module stream_counter (
    input wire clk, rst, valid, ready,
    output reg [3:0] count
);
    always @(posedge clk) begin
        if (rst) count <= 4'd0;
        else if (valid && ready) count <= count + 4'd1;
    end
endmodule
