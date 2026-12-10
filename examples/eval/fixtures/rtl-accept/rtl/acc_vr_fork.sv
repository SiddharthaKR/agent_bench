module acc_vr_fork (
    input  logic       clk,
    input  logic       rst,
    input  logic       s_valid,
    output logic       s_ready,
    input  logic [7:0] s_data,
    output logic       a_valid,
    input  logic       a_ready,
    output logic [7:0] a_data,
    output logic       b_valid,
    input  logic       b_ready,
    output logic [7:0] b_data
);
    logic a_done, b_done;

    initial begin
        a_done = 1'b0;
        b_done = 1'b0;
    end

    assign a_data  = s_data;
    assign b_data  = s_data;
    assign a_valid = s_valid;
    assign b_valid = s_valid;
    assign s_ready = (a_ready | a_done) & (b_ready | b_done);

    always_ff @(posedge clk) begin
        if (rst) begin
            a_done <= 1'b0;
            b_done <= 1'b0;
        end else if (s_valid && s_ready) begin
            a_done <= 1'b0;
            b_done <= 1'b0;
        end else begin
            if (a_valid && a_ready) a_done <= 1'b1;
            if (b_valid && b_ready) b_done <= 1'b1;
        end
    end
endmodule
