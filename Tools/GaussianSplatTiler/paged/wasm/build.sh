#!/usr/bin/env bash
set -eu
src=$(cd "$(dirname "$0")" && pwd)
out=$(cd "${1:?output directory}" && pwd)
if [[ -n "${EMSCRIPTEN_PACKS:-}" ]]; then
 sdk="$EMSCRIPTEN_PACKS/Microsoft.NET.Runtime.Emscripten.3.1.56.Sdk.linux-x64/9.0.4/tools"
 export DOTNET_EMSCRIPTEN_LLVM_ROOT="$sdk/bin" DOTNET_EMSCRIPTEN_BINARYEN_ROOT="$sdk"
 export DOTNET_EMSCRIPTEN_NODE_JS="$(command -v node)"
 export EM_CACHE="$EMSCRIPTEN_PACKS/Microsoft.NET.Runtime.Emscripten.3.1.56.Cache.linux-x64/9.0.4/tools/emscripten/cache"
 compiler="$sdk/emscripten/emcc"
else
 compiler=${EMCC:-emcc}
fi
"$compiler" "$src/pool-core.cpp" -O3 -DNDEBUG -fno-fast-math -ffp-contract=off -fno-vectorize -fno-slp-vectorize --extern-pre-js "$src/loader-banner.js" -sMODULARIZE=1 -sEXPORT_ES6=1 -sENVIRONMENT=worker -sFILESYSTEM=0 -sALLOW_MEMORY_GROWTH=0 -sINITIAL_MEMORY=201326592 -sSTACK_SIZE=1048576 '-sEXPORTED_FUNCTIONS=["_malloc","_init_pool","_source_ptr","_set_cut","_build_candidate","_sort_pool","_finish_candidate","_output_ptr","_stats_ptr"]' '-sEXPORTED_RUNTIME_METHODS=["HEAPU8","HEAPU32","HEAPF32","HEAPF64"]' -o "$out/persistent-scalar.mjs"
# Emscripten omits the final newline in its ES module output.
printf '\n' >> "$out/persistent-scalar.mjs"
