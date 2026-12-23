# Vivado errors and what to do

Use this when: Vivado or bd_apply reports an ERROR and you need to know what it means and how to fix it.

日本語キーワード: エラー, エラーメッセージ, 対処方法, 失敗

## invalid command name "get_cells" (or get_ports, get_pins, then)

The command does not exist here. In a block design use `get_bd_cells`, `get_bd_ports`, `get_bd_pins`, `get_bd_intf_pins`, `get_bd_nets`. A word like `then` is not Tcl: write one command per line.

## ERROR: [Common 17-170] Unknown option '-name'

The command has no such option. Example: `connect_bd_net` has no `-name`. Run `<command> -help` in your head: connect_bd_net takes `-net <net>` and pins.

## ERROR: [Common 17-165] Too many positional options when parsing 'x'

Two names were given where one is allowed, for example `[get_bd_ports a b]` without braces. Use one name per call, or a list in braces: `[get_bd_ports {a b}]`.

## ERROR: [BD 41-701] connect_bd_net requires at least two pins/ports, or one pin/port and a net

One side of the connection was not found, usually a wrong pin name. List the real pins: `get_bd_pins -of_objects [get_bd_cells my_block]`. Then connect two pins, or one pin plus `-net <existing net>`.

## ERROR: [BD 41-84] Exec TCL: required object is not specified

A `get_bd_...` call returned nothing because the name does not exist. Find the right name with `get_bd_cells`, `get_bd_pins`, `get_bd_intf_pins` first.

## ERROR: [BD 17-3926] when connecting a monitor slot

For a System ILA slot, connect the stream's master pin to the slot: `connect_bd_intf_net [get_bd_intf_pins -of_objects [get_bd_intf_nets my_link] -filter {MODE == Master}] [get_bd_intf_pins my_ila/SLOT_0_AXIS]`.

## Interface pin is already connected

An AXI-Stream master can feed only one slave directly. To also monitor it, use a System ILA slot (it listens), or an AXI4-Stream Broadcaster to copy the stream.

## CRITICAL WARNING: bus interface property FREQ_HZ does not match

Usually a clock frequency (FREQ_HZ) differs between two connected pins. Make both use the same clock, or set the correct FREQ_HZ on the port.

## Validation warnings about unconnected reset or clock

Every AXI block needs a clock and, usually, an active-low reset (aresetn). Connect them from the clocking block and a Processor System Reset block.

## License error during synthesis (or "no valid license")

Building for this device needs a licence. Block design edits and simulation do not. Tell the user; do not retry the build.

## The script printed errors but the exit code was 0

`vivado -mode tcl -source script.tcl` can exit 0 after a script error. Always read the ERROR lines in the log, not only the exit code.
