Derive expected behavior from the goal contract and the module interface. Write a self-checking bench at the declared output path. Cover normal operation, reset priority and boundary conditions specified in the contract. Use deterministic stimulus and terminate on mismatches. The separate simulation step runs this bench.

When the task asks for JSON stimulus, write the requested data format exactly. The project's testbench handles clock timing and expected results. Apply the SystemVerilog guidance below when the task requests HDL.

Match each port's direction and width. Declare DUT outputs as wires. For a positive-edge DUT, set inputs at the preceding falling edge and wait a nonzero delay after the rising edge before sampling. An immediate check after `@(posedge clk)` can read the value before nonblocking assignments take effect. Use `$fatal(1, "message")` on mismatch and print the exact success marker from the task before `$finish`.

Write only SystemVerilog source into the file. Put any explanation in the chat response, outside the tool block. Print the success marker with `$display` inside the test sequence after all checks pass, then call `$finish`. Use ordinary clocked stimulus and assertions. Avoid optional simulator tasks such as `$monitor`, waveform dumps, and plusargs, since portable test drivers may reject them.

When a check rejects a generated bench, use `write_file` to replace the whole file with one complete module. Use one `module` and one `endmodule`. The previous bench may contain duplicate declarations or text after `endmodule`. Confirm that the write succeeded before ending your turn.
