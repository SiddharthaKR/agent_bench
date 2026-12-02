#include <cstdio>
float fsum(const float a[64]);
int main() {
    float a[64]; float golden = 0.0f;
    for (int i = 0; i < 64; i++) { a[i] = (float)((i * 7) % 13 - 6); golden += a[i]; }
    float got = fsum(a);
    if (got != golden) { printf("FAIL fsum got %f expected %f\n", got, golden); return 1; }
    printf("PASS\n");
    return 0;
}
