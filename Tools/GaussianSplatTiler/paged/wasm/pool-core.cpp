#include "sort-core.cpp"
#include <utility>

namespace {
struct Cut {
    uint32_t base, count, id, generation;
};
Cut *activeCuts, *edits;
uint32_t *activeList, *nextList, *sourceOffset, *touched;
uint32_t roots, editCount, activeCount, nextCount;
}

extern "C" {
uint32_t init_pool(uint32_t pool, uint32_t draw, uint32_t trees, uint32_t rootIdBase) {
    roots = trees;
    capacity = draw;
    xyz = reinterpret_cast<float*>(words(3 * pool));
    sourceOffset = words(pool);
    activeList = words(draw);
    nextList = words(draw);
    keys = words(draw);
    orderA = words(draw);
    orderB = words(draw);
    activeCuts = static_cast<Cut*>(calloc(roots, sizeof(Cut)));
    edits = static_cast<Cut*>(calloc(roots, sizeof(Cut)));
    touched = words(roots);
    if (!(xyz && sourceOffset && activeList && nextList && keys && orderA && orderB &&
          activeCuts && edits && touched)) return 0;
    for (uint32_t r = 0; r < roots; ++r) activeCuts[r] = {r, 1, rootIdBase + r, 0};
    return reinterpret_cast<uint32_t>(xyz);
}

uint32_t source_ptr() { return reinterpret_cast<uint32_t>(sourceOffset); }

void set_cut(uint32_t tree, uint32_t base, uint32_t count, uint32_t id, uint32_t generation) {
    if (tree >= roots || !count || edits[tree].count) abort();
    edits[tree] = {base, count, id, generation};
    touched[editCount++] = tree;
}

uint32_t build_candidate() {
    uint32_t end = 0;
    // Inverse of Cuts.pack: the logical source slot is the root's current prefix
    // plus the immutable cut-local offset. Neither disk ID nor GPU slot breaks ties.
    for (uint32_t r = roots; r-- > 0;) {
        const Cut& cut = edits[r].count ? edits[r] : activeCuts[r];
        if (cut.count > capacity - end) abort();
        for (uint32_t j = 0; j < cut.count; ++j) {
            const uint32_t physical = cut.base + j;
            const uint32_t local = cut.generation ? sourceOffset[physical] : 0;
            nextList[end + cut.count - 1 - local] = physical;
        }
        end += cut.count;
    }
    nextCount = end;
    return end;
}

uint32_t sort_pool(uint32_t camPtr, int candidate) {
    const double* cam = reinterpret_cast<const double*>(camPtr);
    const uint32_t n = candidate ? nextCount : activeCount;
    const uint32_t* slots = candidate ? nextList : activeList;
    const double start = emscripten_get_now();
    depthKeys(slots, n, cam + 32, cam + 35);
    const double afterKeys = emscripten_get_now();
    radix(n);
    for (uint32_t i = 0; i < n; ++i) {
        const float physical = static_cast<float>(slots[orderA[i]]);
        memcpy(orderA + i, &physical, sizeof(physical));
    }
    stats[3] = afterKeys - start;
    stats[7] = emscripten_get_now() - start;
    return n;
}

void finish_candidate(int accept) {
    if (accept) {
        std::swap(activeList, nextList);
        activeCount = nextCount;
    }
    for (uint32_t i = 0; i < editCount; ++i) {
        const uint32_t r = touched[i];
        if (accept) activeCuts[r] = edits[r];
        edits[r].count = 0;
    }
    editCount = 0;
}
}
