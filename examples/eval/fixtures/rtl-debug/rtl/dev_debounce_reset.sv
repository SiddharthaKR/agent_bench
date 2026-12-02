module dev_debounce_reset #(
    parameter int STABLE_CYCLES = 4
) (
    input  logic clk,
    input  logic rst,
    input  logic noisy_in,
    output logic clean_out
);
    logic [3:0] cnt;

    always_ff @(posedge clk) begin
        if (rst) begin
            clean_out <= 1'b0;
        end else if (noisy_in == clean_out) begin
            cnt <= 4'd0;
        end else if (cnt == (STABLE_CYCLES[3:0] - 4'd1)) begin
            clean_out <= noisy_in;
            cnt       <= 4'd0;
        end else begin
            cnt <= cnt + 4'd1;
        end
    end
endmodule
