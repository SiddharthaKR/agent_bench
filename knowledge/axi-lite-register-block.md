# AXI4-Lite register block

Use this when: you need control or status registers that the processor (PS) reads and writes, or you write an AXI4-Lite slave in Verilog.

日本語キーワード: レジスタ, AXI-Lite, 制御レジスタ, ソフトウェアから読み書き

## How does a write work?

1. Master puts the address on AWADDR with AWVALID = 1, and the data on WDATA with WVALID = 1 (WSTRB says which bytes).
2. Slave accepts the address (AWREADY = 1) and the data (WREADY = 1). They may arrive in either order or together.
3. Slave writes the register, then sets BVALID = 1 with BRESP = 0 (OKAY) until BREADY = 1.

## How does a read work?

1. Master puts the address on ARADDR with ARVALID = 1.
2. Slave accepts it (ARREADY = 1), then sets RVALID = 1 with RDATA and RRESP = 0 until RREADY = 1.

## Verilog skeleton (4 registers, 32 bits)

```verilog
module axil_regs #(parameter ADDR_W = 4) (
  input  wire              s_axi_aclk,
  input  wire              s_axi_aresetn,
  input  wire [ADDR_W-1:0] s_axi_awaddr, input wire s_axi_awvalid, output reg  s_axi_awready,
  input  wire [31:0]       s_axi_wdata,  input wire [3:0] s_axi_wstrb, input wire s_axi_wvalid, output reg s_axi_wready,
  output reg  [1:0]        s_axi_bresp,  output reg  s_axi_bvalid, input  wire s_axi_bready,
  input  wire [ADDR_W-1:0] s_axi_araddr, input wire s_axi_arvalid, output reg  s_axi_arready,
  output reg  [31:0]       s_axi_rdata,  output reg  [1:0] s_axi_rresp, output reg s_axi_rvalid, input wire s_axi_rready,
  output reg  [31:0]       ctrl,          // register 0: written by software
  input  wire [31:0]       status         // register 1: read by software
);
  reg [31:0] scratch;                     // register 2
  integer i;
  wire do_write = s_axi_awvalid && s_axi_wvalid && !s_axi_bvalid;
  always @(posedge s_axi_aclk) begin
    if (!s_axi_aresetn) begin
      s_axi_awready <= 0; s_axi_wready <= 0; s_axi_bvalid <= 0; s_axi_bresp <= 0;
      s_axi_arready <= 0; s_axi_rvalid <= 0; s_axi_rresp <= 0; s_axi_rdata <= 0;
      ctrl <= 0; scratch <= 0;
    end else begin
      // write: take address and data together, answer once
      s_axi_awready <= do_write; s_axi_wready <= do_write;
      if (do_write) begin
        for (i = 0; i < 4; i = i + 1) if (s_axi_wstrb[i]) case (s_axi_awaddr[3:2])
          2'd0: ctrl[8*i +: 8]    <= s_axi_wdata[8*i +: 8];
          2'd2: scratch[8*i +: 8] <= s_axi_wdata[8*i +: 8];
          default: ;
        endcase
        s_axi_bvalid <= 1; s_axi_bresp <= 2'b00;
      end else if (s_axi_bvalid && s_axi_bready) s_axi_bvalid <= 0;
      // read
      s_axi_arready <= s_axi_arvalid && !s_axi_rvalid && !s_axi_arready;
      if (s_axi_arvalid && !s_axi_rvalid && !s_axi_arready) begin
        case (s_axi_araddr[3:2])
          2'd0: s_axi_rdata <= ctrl;  2'd1: s_axi_rdata <= status;
          2'd2: s_axi_rdata <= scratch; default: s_axi_rdata <= 32'h0;
        endcase
        s_axi_rvalid <= 1; s_axi_rresp <= 2'b00;
      end else if (s_axi_rvalid && s_axi_rready) s_axi_rvalid <= 0;
    end
  end
endmodule
```

Registers are 4 bytes apart: register n is at offset 4·n. Address bits [1:0] are always 0.

## Add it to a block design

1. Add the file to the project, then `create_bd_cell -type module -reference axil_regs axil_regs_0`.
2. Connect `S_AXI` to an AXI Interconnect or SmartConnect master port; connect `s_axi_aclk` and `s_axi_aresetn`.
3. Run `assign_bd_address`; the address appears in the Address Editor and in the exported hardware.

## Read and write from software

- Bare metal: `Xil_Out32(BASE + 0x0, value);` and `Xil_In32(BASE + 0x4);` (include `xil_io.h`; BASE comes from `xparameters.h`).
- Linux/PYNQ: `MMIO(base, size).write(0x0, value)` and `.read(0x4)`.

## Tips

- An easy alternative for a few signals: AXI GPIO IP (`axi_gpio`).
- Vivado can generate a register skeleton: Tools → Create and Package New IP → AXI4 peripheral.
