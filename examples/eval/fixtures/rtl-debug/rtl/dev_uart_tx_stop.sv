module dev_uart_tx_stop (
    input  logic       clk,
    input  logic       rst,
    input  logic       start,
    input  logic [7:0] data,
    output logic       tx,
    output logic       busy
);
    localparam logic [1:0] IDLE  = 2'd0;
    localparam logic [1:0] START = 2'd1;
    localparam logic [1:0] DATA  = 2'd2;
    localparam logic [1:0] STOP  = 2'd3;

    logic [1:0] state;
    logic [7:0] shift_reg;
    logic [2:0] bit_idx;

    always_ff @(posedge clk) begin
        if (rst) begin
            state     <= IDLE;
            shift_reg <= 8'd0;
            bit_idx   <= 3'd0;
        end else begin
            case (state)
                IDLE: begin
                    if (start) begin
                        shift_reg <= data;
                        bit_idx   <= 3'd0;
                        state     <= START;
                    end
                end
                START: begin
                    state <= DATA;
                end
                DATA: begin
                    shift_reg <= {1'b0, shift_reg[7:1]};
                    if (bit_idx == 3'd7)
                        state <= IDLE;
                    else
                        bit_idx <= bit_idx + 3'd1;
                end
                STOP: begin
                    state <= IDLE;
                end
            endcase
        end
    end

    assign busy = (state != IDLE);
    assign tx   = (state == START) ? 1'b0 :
                  (state == DATA)  ? shift_reg[0] : 1'b1;
endmodule
