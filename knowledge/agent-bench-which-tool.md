# Agent Bench: which tool to call for each job

Use this when: you are not sure which tool to use, or how to start a task in Agent Bench.

日本語キーワード: どのツールを使うか, ツール一覧, 手順, 始め方

Every tool call has this form. Arguments are `key: value` lines. Text after `---` is the body.

```
@tool read_file
path: rtl/my_filter.v
from: 1
to: 80
@end
```

## Which tool for which job

| Job | Tool | Example |
|---|---|---|
| See the project: files, modules, ports | repo_map | `@tool repo_map` / `query: my_filter` |
| Find text or a signal in many files | search_code | `pattern: data_valid` / `glob: *.v` |
| Read part of a file | read_file | `path: rtl/top.v` / `from: 100` / `to: 160` |
| Find what drives a signal | trace_drivers | `signal: out_valid` |
| Small change in a file | edit_text | body: old text, `=======`, new text |
| Create a new file | write_file | `path: rtl/new_block.v`, body: the whole file |
| Check Verilog compiles | compile | `files: rtl/my_filter.v` |
| Run a testbench | run_sim | `files: rtl/my_filter.v tb/tb_my_filter.sv` |
| Lint RTL | rtl_lint | `files: rtl/my_filter.v` |
| Find a Vivado IP and its VLNV | ip_search | `query: system_ila` |
| Real pins of an IP | ip_pins | `name: system_ila` |
| Parameters of an IP | ip_params | `name: system_ila` / `filter: SLOT` |
| Read a block design | bd_info | `project: prj/my.xpr` |
| Change a block design | bd_edit | body: one change per line (add, set, connect, disconnect) |
| Change a block design in a way a list cannot say | bd_apply | body: block design Tcl only |
| Look up how to do something | knowledge_search | `query: add ila to block design` |
| Look at a waveform | wave_signals, wave_find, wave_window | `file: sim/dump.vcd` |

## Rules that save time

- Look before you write. Read the file, the design or the IP pins first; then write code that uses only names you have seen.
- One question per tool call. Small reads are better than one huge read.
- After an error, read the error and look up the right name again. Do not guess a new name.
- Ask the user when two choices are both possible (which project, which stream).
