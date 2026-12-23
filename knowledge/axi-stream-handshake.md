# AXI4-Stream handshake: TVALID and TREADY

Use this when: you write or debug an AXI-Stream source or sink, see lost or repeated samples, or need the handshake rules or backpressure.

日本語キーワード: ハンドシェイク, AXI ストリーム, バックプレッシャー, 転送

## When does a transfer happen?

A beat transfers on a rising clock edge where **TVALID = 1 and TREADY = 1**. Nothing transfers in any other cycle.

| TVALID | TREADY | What happens |
|---|---|---|
| 0 | 0 | nothing |
| 0 | 1 | sink is ready, source has nothing |
| 1 | 0 | source waits (backpressure); hold TDATA steady |
| 1 | 1 | one beat transfers |

## The rules

1. The source must not wait for TREADY before setting TVALID. (TVALID must not depend on TREADY.)
2. Once TVALID is 1, the source keeps TVALID, TDATA, TLAST stable until the beat transfers.
3. The sink may set TREADY before or after TVALID, and may depend on TVALID.
4. After reset (aresetn = 0), TVALID must be 0.
5. TLAST = 1 marks the last beat of a packet. Many data converters and ILAs do not need TLAST.

## Source example (Verilog)

```verilog
// Sends a counter; holds the value while the sink is not ready.
module axis_counter_src (
  input  wire        aclk,
  input  wire        aresetn,
  output reg  [15:0] m_axis_tdata,
  output reg         m_axis_tvalid,
  input  wire        m_axis_tready
);
  always @(posedge aclk) begin
    if (!aresetn) begin
      m_axis_tvalid <= 1'b0;
      m_axis_tdata  <= 16'd0;
    end else begin
      m_axis_tvalid <= 1'b1;                       // always has data
      if (m_axis_tvalid && m_axis_tready)          // beat taken: next value
        m_axis_tdata <= m_axis_tdata + 16'd1;
    end
  end
endmodule
```

## Sink example (Verilog)

```verilog
// Always ready; counts beats.
module axis_count_sink (
  input  wire aclk, input wire aresetn,
  input  wire [15:0] s_axis_tdata, input wire s_axis_tvalid, output wire s_axis_tready,
  output reg  [31:0] beats
);
  assign s_axis_tready = 1'b1;
  always @(posedge aclk)
    if (!aresetn) beats <= 0;
    else if (s_axis_tvalid && s_axis_tready) beats <= beats + 1;
endmodule
```

## Common bugs

- Changing TDATA while TVALID = 1 and TREADY = 0: the sink gets the wrong sample. Change data only after a transfer.
- Waiting for TREADY before raising TVALID: both sides wait forever (deadlock).
- Using TREADY combinationally through many stages: long timing paths. Add a register slice (AXI4-Stream Register Slice IP) or a skid buffer.
- Different clocks on source and sink: use an AXI4-Stream Data FIFO with independent clocks, or an AXI4-Stream Clock Converter.
- Counting transfers with TVALID only: count `TVALID && TREADY`.

## How do I check it in a testbench?

Drive TREADY randomly (sometimes 0) and check that every value appears once, in order. A sink that is always ready hides backpressure bugs.
