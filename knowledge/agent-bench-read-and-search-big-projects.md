# Read and search a big project efficiently

Use this when: the project has many files and you need to find a module, a signal, a register, or where something is used.

日本語キーワード: 大きなプロジェクト, コード検索, ファイルを読む, 信号を探す, モジュールを探す

## Steps

1. Get the map first. It lists files, modules and ports without reading every file.
   ```
   @tool repo_map
   @end
   ```
   To rank files for one name, give a query:
   ```
   @tool repo_map
   query: adc_capture
   @end
   ```
2. Search for the exact name. Narrow it with `glob` or `path`:
   ```
   @tool search_code
   pattern: adc_capture
   glob: *.v
   @end
   ```
   For text with brackets or dots, add `literal: true` (for example `data[7]`).
3. Read only the lines you need. search_code prints `path:line`, so read around that line:
   ```
   @tool read_file
   path: rtl/adc_capture.v
   from: 40
   to: 90
   @end
   ```
4. To find where a signal gets its value, trace it instead of reading every file:
   ```
   @tool trace_drivers
   signal: sample_valid
   depth: 2
   @end
   ```

## Tips

- Generated Vivado folders (`.Xil`, `*.runs`, `*.cache`, `*.sim`) are skipped by search_code. Search them only when you name them as `path`.
- Search for the module name to find where it is instantiated: `pattern: adc_capture\s+\w+` (module, then instance name).
- Search for a port name with `literal: true` to see both the module and every connection to it.
- A block design is not Verilog. Use bd_info to read it, not read_file on the .bd file.
