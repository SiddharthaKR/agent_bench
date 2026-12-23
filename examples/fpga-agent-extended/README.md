# fpga-agent-extended

The small [fpga-agent](../../fpga-agent/README.md) with one custom tool, one skill and a different task: a PWM generator with a 16-cycle period.

| Added | File | What it does |
|---|---|---|
| Tool `rtl_lint` | `.opencode/plugins/rtl-lint.ts` | Compiles `rtl/` on its own and returns errors and warnings. It runs one fixed command (`tclsh check.tcl lint`). |
| Skill `debug-sim` | `.opencode/skills/debug-sim/SKILL.md` | How to turn a `FAIL` line into one small fix. Loaded only when a check fails. |
| Stricter check | `check.tcl` | Also compiles the RTL without the testbench, so RTL cannot reach into the testbench and fake a pass. |

## Run

Prerequisites are the same as for [fpga-agent](../../fpga-agent/README.md). From inside this folder (replace `PROVIDER/MODEL`):

```
opencode run --standalone --model PROVIDER/MODEL "Read task.md and follow it."
```

Check the result yourself with `tclsh check.tcl`. To start again, delete `rtl/` and `build/`.

## Two things to know

- **A plugin tool needs `options: { codemode: false }`.** Without it, OpenCode 2.1.4 did not list the tool and reported no error.
- **Each new tool or skill needs its own rule in `opencode.json`**, because this folder denies everything by default.

A pass means simulation only, not synthesis, timing or hardware. Tried on Windows 11 with OpenCode 2.1.4 and the model `opencode/big-pickle`. Linux is untested.

---

# fpga-agent-extended (日本語)

小さな [fpga-agent](../../fpga-agent/README.md) に、独自ツール 1 個、スキル 1 個、別の課題（周期 16 サイクルの PWM 生成器）を加えたサンプルです。

| 追加したもの | ファイル | 内容 |
|---|---|---|
| ツール `rtl_lint` | `.opencode/plugins/rtl-lint.ts` | `rtl/` だけをコンパイルし、エラーと警告を返します。固定のコマンド（`tclsh check.tcl lint`）だけを実行します。 |
| スキル `debug-sim` | `.opencode/skills/debug-sim/SKILL.md` | `FAIL` 行から小さな修正を 1 つ導く手順です。チェックが失敗したときだけ読み込まれます。 |
| 厳しくしたチェック | `check.tcl` | テストベンチなしでも RTL をコンパイルします。RTL がテストベンチを書き換えて合格を偽装することを防ぎます。 |

## 実行

前提条件は [fpga-agent](../../fpga-agent/README.md) と同じです。このフォルダー内で実行します（`PROVIDER/MODEL` は置き換えてください）。

```
opencode run --standalone --model PROVIDER/MODEL "Read task.md and follow it."
```

結果は `tclsh check.tcl` で自分でも確認できます。最初からやり直すには `rtl/` と `build/` を削除します。

## 知っておくこと

- **プラグインのツールには `options: { codemode: false }` が必要です。** これがないと、OpenCode 2.1.4 ではツールが一覧に出ず、エラーも表示されませんでした。
- **ツールやスキルを追加するたびに、`opencode.json` に許可ルールが必要です。** このフォルダーは既定ですべて拒否します。

合格はシミュレーションのみを意味し、論理合成、タイミング、実機動作は確認していません。Windows 11、OpenCode 2.1.4、モデル `opencode/big-pickle` で確認しました。Linux は未確認です。
