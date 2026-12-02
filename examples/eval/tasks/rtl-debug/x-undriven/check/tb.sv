module tb;
logic [7:0] data_i;
logic valid_i;
logic [7:0] data_o;
logic valid_o;
x_undriven dut(.*);
initial begin
    data_i=8'h3C; valid_i=0; #1;
    if(data_o !== 8'h99) $fatal(1,"FAIL data transform low data=%h",data_o);
    if(valid_o !== 1'b0) $fatal(1,"FAIL valid low valid_o=%b",valid_o);
    data_i=8'hA5; valid_i=1; #1;
    if(data_o !== 8'h00) $fatal(1,"FAIL data transform high data=%h",data_o);
    if(valid_o !== 1'b1) $fatal(1,"FAIL valid high valid_o=%b",valid_o);
    $display("PASS x-undriven"); $finish;
end
endmodule
