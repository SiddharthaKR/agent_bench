Derive expected behavior from the goal contract and the module interface. Write a self-checking bench at the declared output path. Cover normal operation, reset priority and boundary conditions specified in the contract. Use deterministic stimulus and terminate on mismatches. The separate simulation step runs this bench.

Match each port's direction and width. Declare DUT outputs as wires and sample them after the clock edge. Drive DUT inputs away from the sampling edge. Use `$fatal(1, "message")` on mismatch and print the exact success marker from the task before `$finish`.

Write only SystemVerilog source into the file. Put any explanation in the chat response, outside the tool block. Print the success marker with `$display` inside the test sequence after all checks pass, then call `$finish`. Use ordinary clocked stimulus and assertions. Avoid optional simulator tasks such as `$monitor`, waveform dumps, and plusargs, since portable test drivers may reject them.

When a check rejects a generated bench, use `write_file` to replace the whole file with one complete module. Use one `module` and one `endmodule`. The previous bench may contain duplicate declarations or text after `endmodule`. Confirm that the write succeeded before ending your turn.
