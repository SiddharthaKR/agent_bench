module dev_mac_sign_extend (
    input  logic               clk,
    input  logic               rst,
    input  logic               clear,
    input  logic               valid,
    input  logic signed [7:0]  a,
    input  logic signed [7:0]  b,
    output logic signed [23:0] acc
);
    logic signed [15:0] prod;
    logic signed [23:0] prod_ext;

    assign prod     = a * b;
    assign prod_ext = {8'd0, prod};

    always_ff @(posedge clk) begin
        if (rst) begin
            acc <= 24'sd0;
        end else if (clear) begin
            acc <= valid ? prod_ext : 24'sd0;
        end else if (valid) begin
            acc <= acc + prod_ext;
        end
    end
endmodule
