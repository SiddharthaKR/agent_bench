# SCU35 board build for the factory stream counter

Use a `stream_counter.sv` from a verified factory snapshot. The wrapper targets the AMD SCU35 evaluation board with the XCSU35P-2SBVB625E device. It uses the 100 MHz differential oscillator, DIP switches 0 through 2 for reset, valid, and ready, and the red channels of user LEDs 0 through 3 for the count. The GPIO constraints assume the board's default 3.3 V setting for banks 45 and 46. [SCU35 board guide](https://docs.amd.com/r/en-US/ug1713-scu35-eval-bd) · [I/O voltage settings](https://docs.amd.com/r/en-US/ug1713-scu35-eval-bd/I/O-Voltage-Rails)

Run from a fresh output directory with Vivado and Bootgen on PATH. Pass absolute paths to the script and the verified RTL.

```text
vivado -mode batch -source <scu35-directory>/build.tcl -tclargs <snapshot>/rtl/stream_counter.sv
bootgen -arch spartanup -image <generated-bif> -o scu35_counter.pdi -w on
```

The build requires passing routed setup and hold timing before it writes the checkpoint and Bootgen inputs. Vivado writes timing, utilization, routing, and design rule reports in the output directory. Bootgen packages the programmable device image. [AMD programming image flow](https://docs.amd.com/r/2025.2-English/ug908-vivado-programming-debugging/Generating-a-Programmable-Device-Image-PDI-on-Spartan-UltraScale-FPGAs)
