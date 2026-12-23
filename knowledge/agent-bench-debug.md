# Debug a failure with Agent Bench tools

Use this when: compile fails, a simulation fails, a check fails, or Vivado reports an error.

日本語キーワード: デバッグ, エラーの原因, シミュレーション失敗, コンパイルエラー, 波形

## Compile error

1. Read the error line: it names the file and line. Open those lines with read_file (`from`/`to` around the line).
2. Fix that one error with edit_text, then compile again. Fix errors in order: the first one often causes the rest.

## Simulation fails

1. Read the run_sim output: which check failed, at which time, expected and actual values.
2. Find what drives the wrong signal:
   ```
   @tool trace_drivers
   signal: out_data
   @end
   ```
3. If the simulation wrote a waveform (.vcd), look at the signals around the failure time:
   ```
   @tool wave_find
   file: sim/dump.vcd
   expr: rose(clk) && out_valid
   @end
   ```
   Then `wave_window` with `signals: clk,in_valid,out_valid,out_data` and `from`/`to` around that time.
4. Change one thing, run run_sim again. If two fixes did not help, ask the verifier agent to diagnose instead of guessing a third time.

## Vivado or block design error

1. Search the library with the error code: `@tool knowledge_search` with `query: BD 41-701` (or the message words).
2. "not found" or "cannot be empty" means a name was wrong. Look the real name up again (bd_info for the design, ip_pins for an IP) and copy it exactly.
3. "invalid command name" means the command does not exist there. Use only the commands the tool lists.

## Never

- Never edit a given testbench or a check script to make it pass.
- Never repeat the same failing call unchanged.
