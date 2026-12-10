module d2_edge_tick #( 
    parameter int PERIOD = 3
) (
    input  logic clk,
    input  logic rst,
    input  logic en,
    output logic tick
);
    logic [3:0] cnt;

    // Internal state to track if the counter should be reset/restarted
    // when 'en' goes low, or when 'rst' is asserted.
    logic en_was_low;

    always_ff @(posedge clk)
    begin
        if (rst)
        begin
            cnt  <= 4'd0;
            tick <= 1'b0;
            en_was_low <= 1'b0;
        end
        else
        begin
            // Logic for 'en' going low or staying low
            if (!en)
            begin
                tick <= 1'b0;
                // If en goes low, the count must be reset for the next period.
                // We set en_was_low to true to signal the next cycle's behavior.
                en_was_low <= 1'b1;
                cnt <= 4'd0;
            end
            // Logic for 'en' being high
            else if (en)
            begin
                // If en was low in the previous cycle, we reset the count now that en is high again.
                if (en_was_low)
                begin
                    cnt <= 4'd0;
                    en_was_low <= 1'b0;
                end
                // Normal counting logic
                else if (cnt == PERIOD - 1)
                begin
                    cnt  <= 4'd0;
                    tick <= 1'b1;
                    en_was_low <= 1'b0; // Ensure this is low if we just ticked
                end
                else
                begin
                    cnt  <= cnt + 4'd1;
                    tick <= 1'b0;
                    en_was_low <= 1'b0;
                end
            end
        end
    end

    // The tick output should only be high for one clock cycle when the count reaches PERIOD-1
    // and only when 'en' is high.
    // The logic above handles this by setting tick=1'b1 only when cnt == PERIOD - 1 and en is high.

endmodule