# Modify existing code safely

Use this when: the user asks to change, fix or extend an existing module or file.

日本語キーワード: 既存コードの修正, 変更, 編集, バグ修正, 最小限の変更

## Steps

1. Find the place: search_code for the signal or module, then read_file around the line it gives.
2. Change only what is wrong. For a small change use edit_text: exact old text, a line `=======`, then the new text.
   ```
   @tool edit_text
   path: rtl/my_filter.v
   ---
   assign out_valid = in_valid;
   =======
   assign out_valid = in_valid & enable;
   @end
   ```
   The old text must match the file exactly, spaces included. Copy it from read_file output (without the line numbers).
3. Compile after every edit:
   ```
   @tool compile
   files: rtl/my_filter.v
   @end
   ```
4. If the project has a testbench for this module, run it with run_sim. The testbench is the judge: never change it to make it pass.
5. If edit_text says the text was not found, read the file again. The file may have changed after your last edit.

## Keep working behaviour

- Keep every other assignment, reset value, enable and handshake as it was.
- Do not rename ports or signals unless the user asks.
- Use replace_lines only after a fresh read_file: line numbers move after every edit.
- For a file of 150 lines or less, rewriting it with write_file is fine, but keep everything that was not wrong.
