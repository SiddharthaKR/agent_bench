Implement `TopModule(input clk, input sel, input [7:0] a, b, output [7:0] q)`.
On each rising edge of `clk`, capture `a` into `q` when `sel` is 0, and `b`
when `sel` is 1. Hold `q` between rising edges. Use one clocked process to
drive `q` with a nonblocking assignment. There is no reset.
