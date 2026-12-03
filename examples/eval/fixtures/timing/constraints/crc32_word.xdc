# Clock for the crc32_word block: 400 MHz on the clk port.
create_clock -period 2.500 -name sysclk [get_ports clock]
