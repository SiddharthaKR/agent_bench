# Agent Bench 0.3.0-preview.1 server test

This preview combines the REL2 Agent with FPGA Factory. The two modes have separate
Work sessions. Existing General and FPGA Agent sessions remain available.
Use the preview in a fresh folder and keep the previous installation for rollback.

## Start on the server

Use Node 22.19 or newer. Install Icarus with vvp for simulation and make Vivado
available in the launching shell for Vivado stages. See [server setup](server.md)
for config.local.json. Keep model IDs and personal settings out of the tracked config.

```sh
npm ci
npm --prefix web ci
npm run web:build
npm run app -- --host 127.0.0.1 --port 4600 --folder "/absolute/path/to/test-project"
```

Connect locally or use an SSH tunnel. Open Work, select a configured server
and its exact loaded model. Use a disposable copy of a small Vivado project
with a known failing test and a working baseline for comparison.

## Acceptance for each model

1. Open General, then FPGA Agent. Ask for an investigation without edits.
   Confirm the diagnosis cites code that was actually read. Check the diff is empty.
2. Start FPGA Factory from the same open folder. Use a separate session for
   each model and the same project snapshot, request and limits.
3. Request a specific repair through simulation only. Inspect project, top,
   permitted files and stop stage in the plan. Cancel once. Check the original.
4. Approve an isolated run through simulation. Compare the reported result
   to a separate regression. Decline apply and verify the original is unchanged.
5. Request synthesis on a verified candidate. Inspect the actual Vivado report
   and build top. Do not infer implementation, bitstream or board success.
6. Reopen a previous Agent chat. Repeat in Japanese using FPGA ファクトリー.
   Record app version, endpoint profile, model, context, elapsed time, tool
   versions, stopped stage, actual checks and whether apply was declined.

If Factory is absent, check the active FPGA agent profile includes run_workflow.
A saved profile may override the bundled one. Review permissions before enabling tools.

## 日本語

新しいフォルダーで起動し、作業用の複製プロジェクトを使ってください。
「FPGA エージェント」で編集なしの調査を確認し、「FPGA ファクトリー」で
対象ファイルと停止段階を承認します。まずシミュレーションまで実行し、
適用を辞退して元のプロジェクトに変更がないことを確認します。
合成は別途確認し、実装、ビットストリーム生成、実機検証とは区別してください。

