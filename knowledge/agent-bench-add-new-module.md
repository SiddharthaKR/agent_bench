# Add a new Verilog module with Agent Bench tools

Use this when: the user asks for a new module, a new RTL block, or new logic in its own file.

日本語キーワード: 新しいモジュールを追加, モジュール作成, RTL を書く, ツールの手順

## Steps

1. Look at how the project does it. Find a similar module and read its header and ports:
   ```
   @tool repo_map
   @end
   ```
   Then read one neighbour file with read_file (`from: 1`, `to: 60`). Copy its style: clock name, reset name and polarity, port naming.
2. Write the new file with write_file. One module per file, file named like the module:
   ```
   @tool write_file
   path: rtl/my_filter.v
   ---
   module my_filter ( ... );
   ...
   endmodule
   @end
   ```
3. Compile it straight away and fix every error:
   ```
   @tool compile
   files: rtl/my_filter.v
   @end
   ```
4. Test it only if the task gives a testbench or asks for one. With a given testbench, run it and never edit it:
   ```
   @tool run_sim
   files: rtl/my_filter.v tb/tb_my_filter.sv
   @end
   ```
   To create a new testbench, use tb_skeleton, then tb_checks. Do not write the testbench by hand.
5. Lint it: `@tool rtl_lint` with `files: rtl/my_filter.v`.
6. Connect it where it is used. In Verilog: edit the parent with edit_text and compile the parent and the new file together. In a block design: bd_apply with `create_bd_cell -type module -reference my_filter my_filter_0` (see agent-bench-change-block-design.md).

## Checklist

- Ports one per line with direction and width.
- Reset style matches the rest of the project.
- Every output is assigned in every branch.
- compile is clean before you finish.
