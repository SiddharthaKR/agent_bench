# Spec: 4-bit loadable counter

Module name: `counter` (file `rtl/counter.sv`)

| Port | Direction | Width | Meaning |
|------|-----------|-------|---------|
| clk  | input  | 1 | clock, everything happens on the rising edge |
| rst  | input  | 1 | synchronous reset, active high |
| load | input  | 1 | load `d` into `q` |
| en   | input  | 1 | count enable |
| d    | input  | 4 | load value |
| q    | output | 4 | counter value (registered) |

On each rising edge of `clk`, in this priority order:

1. if `rst` is 1: `q` becomes 0
2. else if `load` is 1: `q` becomes `d` (even when `en` is 0)
3. else if `en` is 1: `q` becomes `q + 1`, wrapping from 15 to 0
4. else: `q` holds its value

`q` changes only on a rising clock edge. There is no asynchronous reset or load.
