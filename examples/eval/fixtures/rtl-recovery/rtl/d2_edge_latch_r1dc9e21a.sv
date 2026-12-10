module d2_edge_latch (
    input  logic clk,
    input  logic rst,
    input  logic ev,
    input  logic ack,
    output logic seen
);
    // seen is high when an event (ev) has been seen and not yet acknowledged (ack).
    // It should stay high if both ev and ack are high on the same clock edge.
    always_ff @(posedge clk)
    begin
        if (rst) 
            seen <= 1'b0;
        else if (ack) 
            seen <= 1'b0; // Acknowledge clears the flag
        else if (ev && !seen) 
            seen <= 1'b1; // Set flag only if it's not already set and ev is high
        // If ev is high and seen is already high, seen remains high (handled by default behavior if no assignment)
        // If ev is high and seen is high, seen remains high.
        // If ev is low, seen remains as is (unless ack clears it).
    end
endmodule