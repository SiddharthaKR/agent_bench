# OpenCode writes RTL, Icarus Verilog checks it

`opencode_rtl.py` asks [OpenCode](https://opencode.ai) to write a small Verilog module from a spec, has a separate OpenCode call write a self-checking testbench, simulates with `iverilog` and `vvp`, and sends failures back to OpenCode to fix the RTL. It only needs Python 3, `opencode` and Icarus Verilog.

## Set up (once)

```bash
sudo apt install iverilog
npm install -g opencode-ai
```

Copy `opencode.json` into your project folder and set `baseURL` and the model name to your model server (the example points at the LM Studio server on `172.20.1.187:1234` with `gpt-oss-120b`).

## Run

```bash
mkdir -p ~/rtl-demo && cp counter.md opencode.json ~/rtl-demo/
python3 opencode_rtl.py ~/rtl-demo/counter.md --top counter --workdir ~/rtl-demo --model lmstudio/gpt-oss-120b
```

It writes `rtl/counter.v`, `tb/counter_tb.v` and `sim/counter.vvp` in the work folder and exits 0 when the simulation prints `PASS`.

Options:

- `--tb my_tb.v`: use your own testbench (module `<top>_tb` that prints `PASS` or `FAIL`) instead of a generated one.
- `--tries 3`: simulation attempts, including fixes.
- `--verbose`: print what OpenCode says.
- `--ask`: do not pass `--auto`, so OpenCode asks before writing files.
- `--opencode PATH`: a different `opencode` command.

A generated testbench comes from the model too, so a pass shows the RTL matches that testbench, not that it is correct. For anything that matters, write or review the testbench yourself and pass it with `--tb`.
