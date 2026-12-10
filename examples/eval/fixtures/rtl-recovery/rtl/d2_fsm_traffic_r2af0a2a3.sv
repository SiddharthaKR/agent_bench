module d2_fsm_traffic #(
    parameter int R = 3,
    parameter int G = 4,
    parameter int Y = 2
) (
    input  logic       clk,
    input  logic       rst,
    output logic [1:0] light
);
    localparam logic [1:0] RED = 2'd0;
    localparam logic [1:0] GREEN = 2'd1;
    localparam logic [1:0] YELLOW = 2'd2;

    logic [7:0] cnt;
    logic [7:0] dur;
    logic [1:0] next;

    always_comb begin
        case (light)
            RED:     begin dur = R; next = GREEN; end
            GREEN:   begin dur = G; next = YELLOW; end
            default: begin dur = Y; next = RED; end
        endcase
    end

    always_ff @(posedge clk) begin
        if (rst) begin
            light <= RED;
            cnt <= 8'd0;
        end else if (cnt >= dur) begin
            light <= next;
            cnt <= 8'd0;
        end else begin
            cnt <= cnt + 8'd1;
        end
    end
endmodule
