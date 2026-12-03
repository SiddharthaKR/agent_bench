# Private target RFSoC design examples

This folder is a **sample** of the owner's private target RFSoC (RFSoC-PYNQ) work, not part of the core harness.

- `zcu208-base-design.md`: optional FPGA agent skill covering the private target RFSoC (RFSoC-PYNQ) base design (`base.tcl`, RFDC/DMA/INTC IPs, `0x80000000`–`0x8FFFFFFF` PL AXI-Lite map, and `.bit`/`.hwh` PYNQ handoff).
- `zcu208-update.json`: optional workflow tailored to that base design.

Deleting `examples/zcu208/` does not break the app, its build, or its tests.
The core general equivalents are `vivado-bd-ref` (starter), `block-design-address-map` (skill), and `workflows/bd-update.json` (workflow).

## ASG and oscilloscope example

Install `zcu208-asg-scope.json` and its matching skill using the [example setup instructions](../README.md#restore-a-deleted-example-or-workflow). In Workflows, select **Private target RFSoC ASG and scope update** and set the project folder to your own design, for example `designs/asg_scope_pyrpl`. That folder supplies the RTL, benches, constraints and block design.

Merge these entries into the project's existing `project.json`. Keep its `part`, `top`, `rtl`, `testbenches`, `constraints` and `bd_script` fields. The default top is `scope`. Set it to `asg` to check playback timing.

```json
{
	"commands": {
		"xsim_asg": "python scripts/asg_check.py tb_asg",
		"xsim_scope": "python scripts/asg_check.py tb_scope",
		"validate_bd": "python scripts/asg_check.py validate_bd",
		"ooc_timing": { "run": "python scripts/asg_check.py ooc_timing", "seconds": 1800 }
	}
}
```

Save the following two short drivers under `scripts/` in that project. Start the harness with Python 3 and the Vivado 2025.2 tools on PATH. Each command uses a fresh temporary directory, so a retry reads only its own logs.

**scripts/asg_check.py**

```python
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

root = Path.cwd()
cfg = json.loads((root / "project.json").read_text(encoding="utf-8"))
check = sys.argv[1]
markers = {"tb_asg": "ENGKB_ASG_PASS", "tb_scope": "ENGKB_SCOPE_PASS"}

with tempfile.TemporaryDirectory() as work:
    def run(tool, *args):
        exe = shutil.which(tool)
        if not exe:
            sys.exit(f"Missing tool: {tool}")
        result = subprocess.run([exe, *args], cwd=work, stdout=subprocess.PIPE,
                                stderr=subprocess.STDOUT, text=True, errors="replace")
        if result.returncode:
            sys.exit(result.stdout)
        return result.stdout

    if check in markers:
        run("xvlog", *(root / f for f in cfg["rtl"]))
        run("xvlog", "-sv", *(root / f for f in cfg["testbenches"]))
        run("xelab", "work." + check, "-s", check)
        run("xsim", check, "-runall", "-log", "bench.log")
        log = (Path(work) / "bench.log").read_text(errors="replace")
        if markers[check] not in log.splitlines() or "Fatal:" in log or "CHECK FAILED" in log:
            sys.exit(log or f"Missing {markers[check]}")
        print(markers[check])
    else:
        log = run("vivado", "-mode", "batch", "-notrace", "-source",
                  Path(__file__).with_name("asg_check.tcl").resolve(), "-tclargs",
                  check, cfg["part"], cfg["top"], root / cfg["bd_script"],
                  root / cfg["constraints"][0], *(root / f for f in cfg["rtl"]))
        verdict = [line for line in log.splitlines() if line.startswith("ASG_CHECK_OK ")]
        if not verdict or any(line.startswith("ERROR:") for line in log.splitlines()):
            sys.exit(log or "Missing Vivado verdict")
        print(verdict[-1])
```

**scripts/asg_check.tcl**

```tcl
lassign $argv check part top bd xdc
set rtl [lrange $argv 5 end]
if {[catch {
    if {$check eq "validate_bd"} {
        create_project check ./bd -part $part
        add_files -norecurse $rtl
        update_compile_order -fileset sources_1
        source $bd
        validate_bd_design
        puts "ASG_CHECK_OK Validated [current_bd_design]"
    } elseif {$check eq "ooc_timing"} {
        read_verilog $rtl
        read_xdc $xdc
        synth_design -mode out_of_context -part $part -top $top
        set clk [get_clocks clk]
        if {[get_property PERIOD $clk] != 4.0} { error "Expected a 4 ns clock" }
        set worst [get_timing_paths -from $clk -to $clk -delay_type max -max_paths 1]
        if {![llength $worst]} { error "No setup path for clk" }
        set slack [get_property SLACK $worst]
        if {![string is double -strict $slack] || $slack < 0} { error "Invalid or negative WNS: $slack" }
        puts "ASG_CHECK_OK $top at 250 MHz: worst setup slack = $slack ns"
    } else {
        error "Unknown check: $check"
    }
} reason]} {
    puts stderr $reason
    exit 1
}
exit 0
```
