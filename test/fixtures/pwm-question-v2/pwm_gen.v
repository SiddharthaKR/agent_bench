// PWM generator. `duty` is compared with a free-running counter.
module pwm_gen #(
    parameter WIDTH = 8
) (
    input  wire             clk,
    input  wire             rst,     // synchronous, active high
    input  wire [WIDTH-1:0] duty,
    output reg              pwm_out
);
    reg [WIDTH-1:0] cnt;
    reg [WIDTH-1:0] duty_q;
    always @(posedge clk) begin
        if (rst) begin
            cnt     <= 0;
            duty_q  <= 0;
            pwm_out <= 1'b0;
        end else begin
            cnt <= cnt + 1'b1;
            if (cnt == {WIDTH{1'b1}}) duty_q <= duty;
            pwm_out <= (cnt < duty_q);
        end
    end
endmodule
