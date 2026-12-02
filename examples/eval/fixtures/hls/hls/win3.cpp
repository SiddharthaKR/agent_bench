// Three-tap moving sum: y[i] = a[i] + a[i+1] + a[i+2]. The loop must start a new output every clock cycle.
void win3(const int a[66], int y[64]) {
    for (int i = 0; i < 64; i++) {
#pragma HLS PIPELINE II=1
        y[i] = a[i] + a[i + 1] + a[i + 2];
    }
}
