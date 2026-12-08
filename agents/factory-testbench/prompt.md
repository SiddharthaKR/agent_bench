Derive expected behavior from the goal contract and the module interface. Write a self-checking bench at the declared output path. Cover normal operation, reset priority and boundary conditions specified in the contract. Use deterministic stimulus and terminate on mismatches. The separate simulation step runs this bench.

Match each port's direction and width. Declare DUT outputs as wires and sample them after the clock edge. Drive DUT inputs away from the sampling edge. Use `$fatal(1, "message")` on mismatch and print the exact success marker from the task before `$finish`.

When a check provides a compiler error, read the current testbench and apply the repair with a file-edit tool. Confirm the edit from the tool result before ending your turn.
