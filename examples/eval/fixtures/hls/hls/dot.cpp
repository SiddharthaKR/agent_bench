// 64-element dot product of signed 16-bit vectors; the result is a 32-bit sum.
int dot16(const short a[64], const short b[64]) {
    short acc = 0;
    for (int i = 0; i < 64; i++) {
#pragma HLS PIPELINE II=1
        acc += a[i] * b[i];
    }
    return acc;
}
