module crc32_word (
    input  logic        clk,
    input  logic        rst,
    input  logic        in_valid,
    input  logic [31:0] in_data,
    output logic        out_valid,
    output logic [31:0] crc
);
    function automatic logic [31:0] step(input logic [31:0] c, input logic [31:0] d);
        logic [31:0] s;
        s = c ^ d;
        for (int i = 0; i < 32; i++)
            s = s[31] ? ((s << 1) ^ 32'h04C11DB7) : (s << 1);
        return s;
    endfunction

    logic [31:0] data_q;
    logic        v0, v1;

    always_ff @(posedge clk) begin
        data_q <= in_data;
        v0     <= in_valid;

        if (rst)
            crc <= 32'hFFFFFFFF;
        else if (v0)
            crc <= step(crc, data_q);
        v1 <= v0;
    end

    assign out_valid = v1;
endmodule
