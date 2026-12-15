// Faulty DUT: the count wraps one step early (at 3 instead of 4 enabled cycles it skips a value).
module counter(input clk, input rst, input en, output reg [3:0] count);
  always @(posedge clk) begin
    if (rst) count <= 0;
    else if (en) count <= (count == 4'd2) ? 4'd4 : count + 1;
  end
endmodule
