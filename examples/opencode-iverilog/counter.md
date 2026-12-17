4-bit up counter.

Ports:
- input clk: clock, count on the rising edge
- input rst: synchronous active-high reset, sets count to 0
- input en: count up by 1 when high, hold when low
- output [3:0] count: current value, wraps from 15 to 0
