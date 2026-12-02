// Sum of 64 single-precision samples. The loop must start a new sample every clock cycle.
float fsum(const float a[64]) {
    float acc = 0.0f;
    for (int i = 0; i < 64; i++) {
#pragma HLS PIPELINE II=1
        acc += a[i];
    }
    return acc;
}
