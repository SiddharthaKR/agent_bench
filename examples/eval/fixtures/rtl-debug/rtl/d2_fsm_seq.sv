module d2_fsm_seq (
    input  logic clk,
    input  logic rst,
    input  logic bit_in,
    output logic hit
);
    localparam logic [2:0] S0 = 3'd0;
    localparam logic [2:0] S1 = 3'd1;
    localparam logic [2:0] S2 = 3'd2;
    localparam logic [2:0] S3 = 3'd3;
    localparam logic [2:0] S4 = 3'd4;

    logic [2:0] state;

    always_ff @(posedge clk) begin
        if (rst) begin
            state <= S0;
        end else begin
            case (state)
                S0:      state <= bit_in ? S1 : S0;
                S1:      state <= bit_in ? S1 : S2;
                S2:      state <= bit_in ? S3 : S0;
                S3:      state <= bit_in ? S4 : S0;
                S4:      state <= bit_in ? S1 : S2;
                default: state <= S0;
            endcase
        end
    end

    assign hit = (state == S4);
endmodule
