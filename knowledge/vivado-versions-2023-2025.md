# Working with Vivado 2023.2 and 2025.2

Use this when: a project was made in one Vivado version and is opened in another, IP is locked or out of date, or you need the right IP version for this release.

日本語キーワード: バージョン, アップグレード, IP のロック, 古いプロジェクト

## Which version made this project?

Open the `.xpr` in a text editor: the first lines say `Vivado v2023.2` or `v2025.2`. A block design Tcl script (`write_bd_tcl`) checks the version at the top (`set scripts_vivado_version 2023.2`).

## Opening an older project in a newer Vivado

1. Make a copy first. Opening in a newer version upgrades the project and it cannot be opened in the old version afterwards.
2. Open it; Vivado asks to upgrade. Then check the IP:
   ```tcl
   report_ip_status
   upgrade_ip [get_ips]
   ```
3. Block designs: `upgrade_ip [get_ips -of_objects [get_files design_1.bd]]`, then `validate_bd_design`, `save_bd_design`.
4. Regenerate outputs: `generate_target all [get_files design_1.bd]`. Then rebuild.

## IP is "locked"

Locked IP was made for another Vivado version or another part. Run `upgrade_ip`. If the part changed, also check `get_property PART [current_project]`.

## IP versions change between releases

The version in a VLNV (for example `xilinx.com:ip:system_ila:1.1`, `xilinx.com:ip:usp_rf_data_converter:2.6`) belongs to a release. Do not copy a version from an old script blindly. Find what is installed:
```tcl
get_ipdefs -filter {NAME == usp_rf_data_converter}
```
Or use ip_search in Agent Bench.

## Recreate a block design from a script

`write_bd_tcl -force design_1.tcl` saves the design as Tcl. In another version, edit `scripts_vivado_version` only if you accept the IP upgrades, then `source design_1.tcl`.

## Vitis versions

- Vivado 2023.2 and later come with the Vitis Unified IDE. The older Vitis Classic (Eclipse-based) was kept for some releases; newer releases focus on the Unified IDE.
- Use the same release for Vivado and Vitis: an `.xsa` from 2023.2 belongs with Vitis 2023.2.

## Simulation

The Vivado simulator (`xsim`) comes with every version. Agent Bench can also simulate plain Verilog with Icarus.
