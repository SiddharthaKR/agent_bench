module kcu116_press_counter #(
    parameter integer STABLE_CYCLES = 300000
) (
    input wire clk_p,
    input wire clk_n,
    input wire reset_sw,
    input wire button,
    output wire [3:0] led
);
    wire clk;
    IBUFDS clock_input (.I(clk_p), .IB(clk_n), .O(clk));
    (* ASYNC_REG = "TRUE" *) reg [1:0] sync_first = 0;
    (* ASYNC_REG = "TRUE" *) reg [1:0] sync_second = 0;
    always @(posedge clk) begin
        sync_first <= {reset_sw, button};
        sync_second <= sync_first;
    end

    wire [3:0] press_count;
    press_counter #(.STABLE_CYCLES(STABLE_CYCLES)) filter (
        .clk(clk), .rst(sync_second[1]), .pressed(sync_second[0]), .count(press_count)
    );
    assign led = 4'd0;
endmodule
