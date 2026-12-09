Implement `TopModule(input clk, input reset, input d, output q)`.
On each rising edge of `clk`, set `q` to zero when `reset` is high and
otherwise sample `d`. The active-high reset is synchronous. Between rising
edges `q` must hold, even when `reset` changes.
