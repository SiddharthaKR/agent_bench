module d2_edge_timing #( 
    parameter int THRESH = 3
) (
    input  logic clk,
    input  logic rst,
    input  logic din,
    output logic level
);
    logic [3:0] run;

    always_ff @(posedge clk)
    begin
        if (rst)
        begin
            run   <= 4'd0;
            level <= 1'b0;
        end
        else if (!din)
        begin
            run   <= 4'd0;
            level <= 1'b0;
        end
        else
        begin
            if (run != 4'd15)
                run <= run + 4'd1;
            // The level should be high as soon as run reaches THRESH.
            // Since run increments *after* sampling din, we check if the *new* run value meets the threshold.
            // If THRESH=1, level should be high on the first high din edge (run becomes 1).
            // If THRESH=3, level should be high on the third high din edge (run becomes 3).
            level <= (run >= THRESH);
        end
    end
endmodule