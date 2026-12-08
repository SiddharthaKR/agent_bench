module scu35_counter (
    input wire clk_p,
    input wire clk_n,
    input wire [2:0] sw,
    output wire [3:0] led
);
    wire clk;
    IBUFDS clock_input (.I(clk_p), .IB(clk_n), .O(clk));

    // The board switches are asynchronous to the 100 MHz oscillator.
    (* ASYNC_REG = "TRUE" *) reg [2:0] sync_first = 0;
    (* ASYNC_REG = "TRUE" *) reg [2:0] sync_second = 0;

    // A one-cycle enable makes each count visible without creating a second clock.
    reg [23:0] divider = 0;
    wire tick = divider == 24'd9_999_999;
    always @(posedge clk) begin
        sync_first <= sw;
        sync_second <= sync_first;
        if (tick) divider <= 0;
        else divider <= divider + 1'b1;
    end

    stream_counter counter (
        .clk(clk),
        .rst(sync_second[0]),
        .valid(sync_second[1] && tick),
        .ready(sync_second[2]),
        .count(led)
    );
endmodule
