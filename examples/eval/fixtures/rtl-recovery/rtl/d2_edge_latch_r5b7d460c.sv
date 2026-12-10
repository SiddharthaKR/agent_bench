module d2_edge_latch (
    input  logic clk,
    input  logic rst,
    input  logic ev,
    input  logic ack,
    output logic seen
);
    // seen should be high if ev was high and ack has not yet been seen high since ev.
    // The logic needs to track the state: seen is high if ev was high and ack hasn't cleared it.

    always_ff @(posedge clk)
    begin
        if (rst) 
            seen <= 1'b0;
        else if (ack) 
            seen <= 1'b0; // ack clears the event flag
        else if (ev && !seen) 
            seen <= 1'b1; // Set seen high only on the edge of ev when it's currently low
        // If ev is high and seen is already high, seen remains high (it stays high until ack)
        // If ev is low and seen is high, seen remains high until ack
    end
endmodule