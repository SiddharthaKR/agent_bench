module acc_fsm_arb (
    input  logic       clk,
    input  logic       rst,
    input  logic [1:0] req,
    output logic [1:0] gnt
);
    logic last;

    initial begin
        gnt  = 2'b00;
        last = 1'b1;
    end

    always_ff @(posedge clk) begin
        if (rst) begin
            gnt  <= 2'b00;
            last <= 1'b1;
        end else begin
            case (req)
                2'b01: gnt <= 2'b01;
                2'b10: gnt <= 2'b10;
                2'b11: begin
                    if (last) begin
                        gnt  <= 2'b01;
                        last <= 1'b0;
                    end else begin
                        gnt  <= 2'b10;
                        last <= 1'b1;
                    end
                end
                default: gnt <= 2'b00;
            endcase
        end
    end
endmodule
