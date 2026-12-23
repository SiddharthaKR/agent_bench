# AXI protocols: AXI4, AXI4-Lite, AXI4-Stream

Use this when: you need to know what AXI is, which AXI type to use, or what the AXI channels and signals mean.

日本語キーワード: AXI プロトコル, バス, チャネル, 信号の意味

## What is AXI?

AXI (Advanced eXtensible Interface, part of Arm AMBA) is the standard on-chip bus in Xilinx/AMD designs. Every channel uses the same **VALID / READY handshake**: data moves on a clock edge where both VALID and READY are 1.

## Which one should I use?

| Type | Use it for | Address? | Bursts? |
|---|---|---|---|
| AXI4 (full) | Memory and DMA: DDR, BRAM, large transfers | yes | yes, up to 256 beats |
| AXI4-Lite | Control registers: start, status, settings | yes | no, one word per transfer |
| AXI4-Stream | Continuous data: ADC/DAC samples, video, packets | no | no addresses, just a stream |

## AXI4 and AXI4-Lite: the five channels

| Channel | Direction | Main signals |
|---|---|---|
| Write address (AW) | master → slave | AWADDR, AWVALID, AWREADY (AXI4 also AWLEN, AWSIZE, AWBURST) |
| Write data (W) | master → slave | WDATA, WSTRB, WVALID, WREADY (AXI4 also WLAST) |
| Write response (B) | slave → master | BRESP, BVALID, BREADY |
| Read address (AR) | master → slave | ARADDR, ARVALID, ARREADY |
| Read data (R) | slave → master | RDATA, RRESP, RVALID, RREADY (AXI4 also RLAST) |

- A write is: address on AW, data on W, then one response on B.
- A read is: address on AR, then data on R.
- RESP values: 0 = OKAY, 2 = SLVERR (slave error), 3 = DECERR (no slave at that address).
- WSTRB has one bit per byte of WDATA. Write only the bytes whose bit is 1.

## AXI4-Stream signals

| Signal | Meaning |
|---|---|
| TVALID | source has data this cycle |
| TREADY | sink can take data this cycle |
| TDATA | the data (multiple of 8 bits) |
| TLAST | last beat of a packet (optional) |
| TKEEP | which bytes of TDATA are valid (optional) |
| TUSER, TID, TDEST | side information and routing (optional) |

See axi-stream-handshake.md for the rules and a Verilog example.

## Naming in Vivado

- Master interfaces: `M_AXI`, `M_AXIS`, `m00_axis`. Slave interfaces: `S_AXI`, `S_AXIS`, `s00_axis`.
- Clock and reset of an AXI interface: `aclk` and `aresetn` (reset active low).
- A master connects to a slave of the same type with `connect_bd_intf_net`.
- AXI4-Lite slaves need an address: run `assign_bd_address`.
