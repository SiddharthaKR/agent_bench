module dev_pwm_off_by_one (
    input  logic       clk,
    input  logic       rst,
    input  logic       en,
    input  logic [3:0] duty,
    output logic       pwm
);
    logic [3:0] cnt;

    assign pwm = en && (cnt <= duty);

    always_ff @(posedge clk) begin
        if (rst) begin
            cnt <= 4'd0;
        end else if (en) begin
            if (cnt == 4'd7)
                cnt <= 4'd0;
            else
                cnt <= cnt + 4'd1;
        end
    end
endmodule
