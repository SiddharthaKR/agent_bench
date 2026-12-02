module axi_lite_write (
    input  logic        clk,
    input  logic        rst,
    input  logic [3:0]  s_axi_awaddr,
    input  logic        s_axi_awvalid,
    output logic        s_axi_awready,
    input  logic [31:0] s_axi_wdata,
    input  logic        s_axi_wvalid,
    output logic        s_axi_wready,
    output logic [1:0]  s_axi_bresp,
    output logic        s_axi_bvalid,
    input  logic        s_axi_bready,
    output logic [31:0] reg0,
    output logic [31:0] reg1
);
    assign s_axi_bresp   = 2'b00;
    assign s_axi_awready = !s_axi_bvalid;
    assign s_axi_wready  = !s_axi_bvalid;

    always_ff @(posedge clk) begin
        if (rst) begin
            s_axi_bvalid <= 1'b0;
            reg0         <= 32'd0;
            reg1         <= 32'd0;
        end else begin
            if (s_axi_bvalid && s_axi_bready)
                s_axi_bvalid <= 1'b0;
            if (s_axi_awvalid && s_axi_awready && s_axi_wvalid && s_axi_wready) begin
                if (s_axi_awaddr[2])
                    reg1 <= s_axi_wdata;
                else
                    reg0 <= s_axi_wdata;
                s_axi_bvalid <= 1'b1;
            end
        end
    end
endmodule
