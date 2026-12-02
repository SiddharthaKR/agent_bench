module dev_x_default_output (
    input  logic [1:0] op,
    input  logic [7:0] a,
    input  logic [7:0] b,
    output logic [7:0] y,
    output logic       err
);
    always_comb begin
        case (op)
            2'b00: begin
                y   = a + b;
                err = 1'b0;
            end
            2'b01: begin
                y   = a - b;
                err = 1'b0;
            end
            2'b10: begin
                y = a & b;
            end
            default: begin
                y   = 8'd0;
                err = 1'b1;
            end
        endcase
    end
endmodule
