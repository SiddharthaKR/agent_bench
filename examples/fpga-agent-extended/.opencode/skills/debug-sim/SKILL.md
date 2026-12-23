---
name: Debug a failing simulation
description: Use when tclsh check.tcl fails. Turns a FAIL line or compile error into one small RTL fix.
---

# Debug a failing simulation

1. Take only the FIRST error or `FAIL` line.
2. From a `FAIL` line, write down: expected value, actual value, time, inputs, and the cycle if printed.
3. Find the signal that is wrong, then the one `always` block that drives it.
4. Walk that block with the printed inputs. Compare each branch with the matching line of `spec.md`.
5. Change one thing. Lint and check again before changing anything else.

## Usual causes

| What you see | Look for |
|--------------|----------|
| Right value, one cycle late | An extra register stage, or a value registered before it is used |
| Right value, one cycle early | Combinational logic where the spec says registered |
| Wrong only just after reset | A register that reset does not clear |
| Wrong only when an input changes mid-operation | The input is used directly where the spec says to sample it once |
| Wrong only at 0 or at the largest value | `<` against `<=`, or a counter that is too narrow |
| `x` in the output | A register never assigned, or two drivers |
