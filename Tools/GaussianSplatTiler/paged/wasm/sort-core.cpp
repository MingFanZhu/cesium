#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <emscripten/emscripten.h>

namespace {
const float *xyz;
uint32_t *keys, *orderA, *orderB;
uint32_t counts[65536], capacity;
double stats[8];

uint32_t* words(uint32_t n) {
    return static_cast<uint32_t*>(malloc(n * sizeof(uint32_t)));
}

inline void key(uint32_t i, double d) {
    const float f = static_cast<float>(d < 1e-5 ? 1e-5 : d);
    uint32_t bits;
    memcpy(&bits, &f, sizeof(bits));
    keys[i] = ~bits;
    orderA[i] = i;
}

void depthKeys(const uint32_t* slots, uint32_t n, const double* p, const double* dir) {
    for (uint32_t i = 0; i < n; ++i) {
        const float* a = xyz + 3 * slots[i];
        key(i, (a[0] - p[0]) * dir[0] + (a[1] - p[1]) * dir[1] + (a[2] - p[2]) * dir[2]);
    }
}

void radix(uint32_t n) {
    uint32_t* src = orderA;
    uint32_t* dst = orderB;
    stats[4] = stats[5] = 0;
    for (uint32_t shift = 0; shift <= 16; shift += 16) {
        const double begin = emscripten_get_now();
        memset(counts, 0, sizeof(counts));
        for (uint32_t i = 0; i < n; ++i) ++counts[(keys[src[i]] >> shift) & 65535];
        uint32_t sum = 0;
        for (auto& bucket : counts) {
            const uint32_t size = bucket;
            bucket = sum;
            sum += size;
        }
        const double scatter = emscripten_get_now();
        for (uint32_t i = 0; i < n; ++i) {
            const uint32_t id = src[i];
            dst[counts[(keys[id] >> shift) & 65535]++] = id;
        }
        stats[4] += scatter - begin;
        stats[5] += emscripten_get_now() - scatter;
        uint32_t* tmp = src;
        src = dst;
        dst = tmp;
    }
}
}

extern "C" {
uint32_t output_ptr() { return reinterpret_cast<uint32_t>(orderA); }
uint32_t stats_ptr() { return reinterpret_cast<uint32_t>(stats); }
}
