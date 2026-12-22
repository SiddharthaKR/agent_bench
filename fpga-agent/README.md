# fpga-agent

A very small FPGA agent: [OpenCode](https://opencode.ai) reads `spec.md`, writes SystemVerilog into `rtl/`, simulates it with Icarus Verilog against the testbench in `tb/`, and repairs the RTL until the check passes (at most 5 repair attempts). This folder is all you need. The example design is a 4-bit loadable counter.

## Prerequisites

- [OpenCode](https://opencode.ai) 2.x with a model set up (`opencode models` lists them). Developed with 2.1.4; 1.x is untested.
- [Icarus Verilog](https://steveicarus.github.io/iverilog/) (`iverilog`, `vvp`) on `PATH`, in `C:\iverilog\bin` on Windows, or in the folder named by `IVERILOG_BIN`.
- `tclsh` on `PATH`. Linux: `sudo apt install iverilog tcl`. Windows: Git for Windows ships it; in PowerShell run `$env:PATH += ';C:\Program Files\Git\mingw64\bin'`.

## Run

From inside this folder (replace `PROVIDER/MODEL`):

```
opencode run --standalone --model PROVIDER/MODEL "Read task.md and follow it."
```

Check the result yourself at any time with `tclsh check.tcl`. It exits 0 only if the design compiled, the simulation ended cleanly, it printed a `PASS` line and no `FAIL` line.

`--auto` is not needed: `opencode.json` allows reading, editing `rtl/` and running exactly `tclsh check.tcl`, and denies everything else.

To start again, delete `rtl/` and `build/`. If `rtl/<top>.sv` already exists, the agent checks and repairs it instead.

## Architecture

```mermaid
flowchart TD
    U["You: opencode run"] --> O["OpenCode agent"]
    O <-->|"prompts and replies"| M["AI model you choose"]
    O -->|"reads"| I["task.md, spec.md, knowledge.md, tb/"]
    O -->|"writes and repairs"| R["rtl/*.sv"]
    O -->|"runs"| C["check.tcl"]
    R --> C
    T["tb/*.sv, your testbench"] --> C
    C --> K["1. Scan RTL for banned system tasks<br/>2. Compile with iverilog<br/>3. Simulate with vvp and a time limit"]
    K --> D{"Passed?"}
    D -->|"no, up to 5 repairs"| O
    D -->|"yes"| P["CHECK PASSED, simulation only"]
```

- **The model** writes and repairs the RTL. **`check.tcl` and your testbench** decide pass or fail.
- **You** supply the spec and the testbench. `opencode.json` lets the agent read them but not edit them.
- The agent may edit only `rtl/` and run only `tclsh check.tcl`.

## Your own design

1. Replace `spec.md`. State the module name, every port and width, reset behaviour and priorities.
2. Replace `tb/counter_tb.sv` with your self-checking testbench (`tb/*.sv`). It must print a line starting with `PASS` only when everything is correct, or `FAIL` with expected, actual and time, and then `$finish`. Give it a timeout.
3. Delete the old `rtl/` and run the same command.

`CHECK_TIMEOUT` sets the simulation wall-clock limit in seconds (default 30).

## Limits

- A pass means the RTL matches your testbench in simulation. It is not proof of correctness, synthesis, timing or hardware behaviour.
- The 5-attempt limit is an instruction to the model, not enforced by code.
- RTL may not use `$display`, `$write`, `$finish`, `$stop` and similar tasks, so it cannot fake a pass. This is a simple text filter, not a sandbox.
- The permissions are OpenCode settings, not an operating system sandbox. Your global OpenCode config still applies.
- OpenCode may take the project folder from the `PWD` environment variable. Start it from a shell that is really in this folder.
- Your files are sent to the model provider you choose.
- Tested on Windows 11. Linux is untested.

---

# fpga-agent (日本語)

とても小さな FPGA エージェントです。[OpenCode](https://opencode.ai) が `spec.md` を読み、`rtl/` に SystemVerilog を書き、Icarus Verilog で `tb/` のテストベンチを使ってシミュレーションし、チェックに合格するまで RTL を修正します（修正は最大 5 回）。このフォルダーだけで動きます。サンプル設計はロード機能付き 4 ビットカウンターです。

## 前提条件

- [OpenCode](https://opencode.ai) 2.x とモデルの設定（`opencode models` で一覧表示）。2.1.4 で開発しました。1.x は未確認です。
- [Icarus Verilog](https://steveicarus.github.io/iverilog/)（`iverilog`、`vvp`）。`PATH` 上、Windows の `C:\iverilog\bin`、または `IVERILOG_BIN` で指定したフォルダーに置いてください。
- `PATH` 上の `tclsh`。Linux は `sudo apt install iverilog tcl`。Windows は Git for Windows に含まれています。PowerShell では `$env:PATH += ';C:\Program Files\Git\mingw64\bin'` を実行してください。

## 実行

このフォルダー内で実行します（`PROVIDER/MODEL` は置き換えてください）。

```
opencode run --standalone --model PROVIDER/MODEL "Read task.md and follow it."
```

結果は `tclsh check.tcl` でいつでも自分で確認できます。コンパイルに成功し、シミュレーションが正常に終了し、`PASS` 行があり `FAIL` 行がない場合だけ終了コード 0 になります。

`--auto` は不要です。`opencode.json` は、読み取り、`rtl/` の編集、`tclsh check.tcl` の実行だけを許可し、それ以外は拒否します。

最初からやり直すには `rtl/` と `build/` を削除します。`rtl/<top>.sv` がすでにある場合、エージェントはそれをチェックして修正します。

## 構成

```mermaid
flowchart TD
    U["利用者: opencode run"] --> O["OpenCode エージェント"]
    O <-->|"プロンプトと応答"| M["選択した AI モデル"]
    O -->|"読み取り"| I["task.md, spec.md, knowledge.md, tb/"]
    O -->|"作成と修正"| R["rtl/*.sv"]
    O -->|"実行"| C["check.tcl"]
    R --> C
    T["tb/*.sv 利用者のテストベンチ"] --> C
    C --> K["1. RTL 内の禁止タスクを検査<br/>2. iverilog でコンパイル<br/>3. vvp で時間制限付きシミュレーション"]
    K --> D{"合格?"}
    D -->|"いいえ、修正は最大 5 回"| O
    D -->|"はい"| P["CHECK PASSED シミュレーションのみ"]
```

- **モデル**が RTL を作成・修正し、**`check.tcl` とテストベンチ**が合否を判定します。
- 仕様とテストベンチは**利用者**が用意します。`opencode.json` により、エージェントは読めますが編集できません。
- エージェントが編集できるのは `rtl/` だけ、実行できるのは `tclsh check.tcl` だけです。

## 自分の仕様とテストベンチを使う

1. `spec.md` を置き換えます。モジュール名、すべてのポートとビット幅、リセットの動作、優先順位を書いてください。
2. `tb/counter_tb.sv` を自分の自己チェック型テストベンチ（`tb/*.sv`）に置き換えます。すべて正しい場合だけ `PASS` で始まる行を出力し、誤りがあれば期待値・実際の値・時刻を含む `FAIL` 行を出力して `$finish` してください。タイムアウトも入れてください。
3. 古い `rtl/` を削除し、同じコマンドを実行します。

シミュレーションの実時間の上限（秒）は `CHECK_TIMEOUT` で指定できます（既定値 30）。

## 制限

- 合格は、RTL がシミュレーションでテストベンチと一致したことだけを意味します。正しさ、論理合成、タイミング、実機動作の証明ではありません。
- 「修正は最大 5 回」はモデルへの指示であり、コードで強制はしていません。
- 合格の偽装を防ぐため、RTL では `$display`、`$write`、`$finish`、`$stop` などは使えません。これは単純なテキスト検査で、サンドボックスではありません。
- 権限設定は OpenCode の設定であり、OS のサンドボックスではありません。グローバルの OpenCode 設定も適用されます。
- OpenCode は環境変数 `PWD` からプロジェクトフォルダーを決めることがあります。実際にこのフォルダーにいるシェルから起動してください。
- ファイルは選択したモデルの提供元に送信されます。
- Windows 11 で確認しています。Linux は未確認です。
