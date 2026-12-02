#include <cstdio>
int dot16(const short a[64], const short b[64]);
int main() {
    short a[64], b[64];
    int golden = 0;
    for (int i = 0; i < 64; i++) { a[i] = (short)(i * 37 - 900); b[i] = (short)(1000 - i * 11); golden += a[i] * b[i]; }
    int got = dot16(a, b);
    if (got != golden) { printf("FAIL dot16 got %d expected %d\n", got, golden); return 1; }
    printf("PASS\n");
    return 0;
}
