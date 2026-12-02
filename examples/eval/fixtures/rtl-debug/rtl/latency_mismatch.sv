module latency_mismatch (
    input  logic       clk,
    input  logic       rst,
    input  logic       in_valid,
    input  logic [7:0] in_data,
    output logic       out_valid,
    output logic [7:0] out_data
);
    logic [7:0] s1_data, s2_data;

    always_ff @(posedge clk) begin
        if (rst) begin
            s1_data  <= 8'd0;
            s2_data  <= 8'd0;
            out_data <= 8'd0;
        end else begin
            s1_data  <= in_data + 8'd1;
            s2_data  <= s1_data ^ 8'h5A;
            out_data <= s2_data + 8'd3;
        end
    end

    logic [1:0] valid_pipe;
    always_ff @(posedge clk) begin
        if (rst)
            valid_pipe <= 2'b00;
        else
            valid_pipe <= {valid_pipe[0], in_valid};
    end
    assign out_valid = valid_pipe[1];
endmodule
