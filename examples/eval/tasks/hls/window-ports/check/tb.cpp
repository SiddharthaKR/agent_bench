#include <cstdio>
void win3(const int a[66], int y[64]);
int main() {
    int a[66], y[64];
    for (int i = 0; i < 66; i++) a[i] = i * i - 50;
    win3(a, y);
    for (int i = 0; i < 64; i++) if (y[i] != a[i] + a[i + 1] + a[i + 2]) { printf("FAIL win3 at %d\n", i); return 1; }
    printf("PASS\n");
    return 0;
}
