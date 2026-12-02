module axi_lite_bresp_hold (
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
    output logic [31:0] reg0
);
    logic        aw_seen, w_seen;
    logic [3:0]  awaddr_q;
    logic [31:0] wdata_q;
    logic        aw_fire, w_fire;
    logic        aw_have, w_have;
    logic [3:0]  eff_awaddr;
    logic [31:0] eff_wdata;

    assign s_axi_bresp   = 2'b00;
    assign s_axi_awready = !s_axi_bvalid && !aw_seen;
    assign s_axi_wready  = !s_axi_bvalid && !w_seen;

    assign aw_fire    = s_axi_awvalid && s_axi_awready;
    assign w_fire     = s_axi_wvalid  && s_axi_wready;
    assign aw_have    = aw_seen || aw_fire;
    assign w_have     = w_seen  || w_fire;
    assign eff_awaddr = aw_seen ? awaddr_q : s_axi_awaddr;
    assign eff_wdata  = w_seen  ? wdata_q  : s_axi_wdata;

    always_ff @(posedge clk) begin
        if (rst) begin
            aw_seen      <= 1'b0;
            w_seen       <= 1'b0;
            awaddr_q     <= 4'd0;
            wdata_q      <= 32'd0;
            s_axi_bvalid <= 1'b0;
            reg0         <= 32'd0;
        end else begin
            if (s_axi_bvalid)
                s_axi_bvalid <= 1'b0;
            if (aw_have && w_have) begin
                if (eff_awaddr == 4'h0)
                    reg0 <= eff_wdata;
                s_axi_bvalid <= 1'b1;
                aw_seen      <= 1'b0;
                w_seen       <= 1'b0;
            end else begin
                if (aw_fire) begin
                    aw_seen  <= 1'b1;
                    awaddr_q <= s_axi_awaddr;
                end
                if (w_fire) begin
                    w_seen  <= 1'b1;
                    wdata_q <= s_axi_wdata;
                end
            end
        end
    end
endmodule
