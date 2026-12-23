# Vitis: export hardware and make a bare-metal application

Use this when: you need to run C code on the processor (PS) of a Zynq or RFSoC design, export an XSA, create a Vitis platform, or read and write your registers from software.

日本語キーワード: Vitis, ソフトウェア, ベアメタル, XSA のエクスポート, アプリケーション

## 1. Export the hardware from Vivado

After the bitstream is built:
```tcl
write_hw_platform -fixed -include_bit -force design_1.xsa
```
The `.xsa` holds the processor setup, the address map and (with `-include_bit`) the bitstream.

## 2. Create the platform and the application (Vitis Unified IDE, 2023.2 and later)

1. Start Vitis and choose a workspace folder.
2. Create Platform Component → select the `.xsa` → operating system `standalone` → processor (for example `psu_cortexa53_0` on Zynq UltraScale+ / RFSoC). Build the platform.
3. Create Application Component → pick the platform → template "Hello World" (or "Empty Application").
4. Build, then Run on hardware with the board connected over JTAG.

## 3. Read and write registers from C

```c
#include "xparameters.h"   // base addresses, for example XPAR_<IP_NAME>_BASEADDR
#include "xil_io.h"
#include "xil_printf.h"

int main(void) {
    Xil_Out32(XPAR_AXIL_REGS_0_BASEADDR + 0x0, 1);          // write register 0
    u32 status = Xil_In32(XPAR_AXIL_REGS_0_BASEADDR + 0x4);  // read register 1
    xil_printf("status = 0x%08x\r\n", status);
    return 0;
}
```
The exact `XPAR_..._BASEADDR` names are in `xparameters.h` of the platform. Open it to find them.

## IP drivers

Many Xilinx IPs have a driver with an init function, for example:
- AXI GPIO: `XGpio_Initialize`, `XGpio_DiscreteWrite`.
- RF Data Converter: `XRFdc_LookupConfig`, `XRFdc_CfgInitialize`, `XRFdc_StartUp`, `XRFdc_GetIPStatus`.
Examples: in the platform's BSP, open the driver and choose "Import Examples".

## Serial output

`xil_printf` goes to the UART selected in the platform (stdout). Open a serial terminal at 115200 baud to see it.

## After changing the hardware

Export a new `.xsa`, then in Vitis update the platform from the new XSA and rebuild the platform and the application.

## Linux instead of bare metal

For Linux on the PS (PetaLinux or PYNQ), access registers through `/dev/mem`, UIO, or PYNQ's `MMIO` class. PYNQ loads the bitstream with `Overlay("design.bit")` (the `.hwh` file must be beside it).
