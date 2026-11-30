# C++ Tetris Renderer (Emscripten + WebGPU)

Opt-in renderer compiled with **Emscripten**, parallel to the AssemblyScript collision core in `assembly/`. It is **behind an explicit switch** (`?renderer=webgpu-cpp`). The game builds and runs without it (`emcc` is optional), but once you select it there is **no fallback**: if the wasm is missing, init fails, or the module's backend isn't WebGPU, the boot hard-fails with the fatal overlay — it never hands off to the TS WebGPU renderer or WebGL2 (see `docs/webgpu-boot-probe.md`).

## Quick start (fresh clone)

```bash
npm install
npm run dev
# Default renderer (auto → TS WebGPU)

# With Emscripten installed:
source /path/to/emsdk/emsdk_env.sh
npm run cpp:release
npm run dev
# Open: http://localhost:5173/?renderer=webgpu-cpp
```

**Without `emcc`:** `npm run cpp:release` prints a skip message and exits 0 (handled inside `scripts/build-cpp.mjs`, not by the npm script). `npm test` and `npm run build` still succeed. Forcing `?renderer=webgpu-cpp` without wasm artifacts shows the fatal overlay.

**With `emcc` but a failing compile/link:** `npm run cpp:release` / `cpp:debug` exit non-zero, so `build:all` stops instead of shipping the previous wasm.

## Directory layout

| Path | Purpose |
|------|---------|
| `cpp/src/renderer.cpp` | Exported API (`init_renderer`, `render_frame`, `update_playfield`) |
| `cpp/src/gpu_renderer.cpp` | Facade over the GPU modules (owns the state; link-time Canvas2D stub, not a runtime fallback) |
| `cpp/src/gpu/` | `context` (device + surface), `resources`, `pipelines`, `frame` (passes + offscreen readback) — `wgpu::` RAII from `webgpu/webgpu_cpp.h` |
| `cpp/src/instance_builder.h`, `uniform_packing.h`, `surface_selector.h` | Pure logic (instances, uniform packing, canvas selector), covered by the host doctest suite |
| `cpp/src/shaders/block/authoredBlock.wgsl` | C++ block shader plumbing — bindings, vertex stage, sampling order (the *look* comes from shared WGSL) |
| `cpp/src/block_bindings.h` | Documented bind-group table: where C++ matches TS binding numbers and where it deliberately omits one |
| `cpp/src/block_sampler.h` | Sampler/view descriptors ported from `src/webgpu/blockTexture.ts` |
| `shared/authoredBlockUniforms.json` | Block uniform contract — the single place a C++ block uniform offset is declared |
| `cpp/src/generated/shader_sources.h` | Generated, gitignored — `cpp/src/shaders/**/*.wgsl` plus the WGSL shared with TS, embedded as C++ string constants |
| `cpp/src/generated/authored_block_uniforms.h` | Generated, gitignored — C++ struct + WGSL struct for the contract above |
| `scripts/generate-cpp-shaders.mjs` | Embeds the WGSL into the header above; pure Node, no `emcc` needed |
| `scripts/generate-cpp-uniforms.mjs` | Generates the uniform header from the shared contract; pure Node, no `emcc` needed |
| `src/viewCpp/EmscriptenView.ts` | `IView` adapter — TS shell + wasm handoff |
| `src/viewCpp/CppRendererLoader.ts` | Loads glue JS + wasm from Vite's `base` (`cppAssetUrl`); validation error scopes around init |
| `src/view/createView.ts` | Dynamic `import()` of EmscriptenView when pref is `webgpu-cpp` |
| `public/cpp/tetris_renderer.js` | Emscripten glue (Vite serves at runtime) |
| `public/cpp/tetris_renderer.wasm` | Compiled module |
| `build/cpp/` | Mirror of build artifacts |
| `scripts/build-cpp.mjs` | Tolerant Node driver for `emcc` |
| `cpp/build.config.json` | **Single source of truth** for sources, language/warning/optimize flags, link settings, exports, WebGPU port flags and the wasm budget — read by `build-cpp.mjs`, `CMakeLists.txt`, the size report and the tests |
| `cpp/CMakeLists.txt` | Second front end for the same config (Emscripten build) + host unit-test build (`TETRIS_CPP_NATIVE_TESTS`) |
| `cpp/tests/` | Host-side doctest suite for the pure headers (no emsdk) |
| `shared/cppParityVectors.json` | Literal numbers both the TS tests and `cpp/tests/` assert (board metrics, sampler descriptors, piece-state layout, mat4 helpers) |
| `.clang-format`, `.clang-tidy` | `npm run cpp:lint` configuration |
| `scripts/lint-cpp.mjs` | `cpp:lint` / `cpp:format` runner |
| `scripts/cpp-size-report.mjs` | Size report vs a base ref (CI job summary + sticky PR comment) |

## Prerequisites: Emscripten SDK

### Pinned version (reproducible builds)

This repo pins a tested emsdk release in **`.emsdk-version`** (currently **5.0.7** — the line verified to link `emdawnwebgpu` successfully; legacy `-s USE_WEBGPU=1` was removed upstream around the 5.0 line, so `auto` no longer wastes a failed link attempt on it). Use the same version locally and in CI to avoid `USE_WEBGPU` vs `emdawnwebgpu` drift.

```bash
git clone https://github.com/emscripten-core/emsdk.git ~/emsdk
cd ~/emsdk
./emsdk install $(cat /path/to/tetris_webgpu/.emsdk-version)
./emsdk activate $(cat /path/to/tetris_webgpu/.emsdk-version)
source ./emsdk_env.sh   # required in every new shell
```

`scripts/build-cpp.mjs` warns when active `emcc` major.minor differs from `.emsdk-version`.

1. Install [emsdk](https://emscripten.org/docs/getting_started/downloads.html) (or use the pinned flow above).

2. Verify:

   ```bash
   which emcc
   emcc --version
   cat ../.emsdk-version   # from repo root
   ```

3. Build the renderer module:

   ```bash
   cd /path/to/tetris_webgpu
   npm run cpp:release
   ```

   Outputs:
   - `public/cpp/tetris_renderer.{js,wasm}`
   - `public/cpp/build-info.json` — **committed provenance**: `emcc` version, linked WebGPU port, flags, source hash, artifact sha256 (see [Committed artifact & provenance](#committed-artifact--provenance))
   - `build/cpp/compile_commands.json` — clangd / IDE (mirrored to `cpp/compile_commands.json`)

## Build configuration (`cpp/build.config.json`)

Every flag, export and source lives in `cpp/build.config.json`. `scripts/build-cpp.mjs` and `cpp/CMakeLists.txt` both read it, `tests/cpp-build-config.test.ts` forbids hand-copied literals in either, and it is hashed into `build-info.json`'s `sourceHash` — so editing it without rebuilding the committed artifact fails the provenance check.

| Group | Flags | Why |
|-------|-------|-----|
| Language | `-std=c++17 -fno-exceptions -fno-rtti` | The renderer throws nothing and uses no RTTI; saying so shrinks the wasm slightly and removes a class of surprise |
| Warnings | `-Wall -Wextra -Wpedantic` (+ `-Werror` when `CI=1`/`true`) | Release build is warning-clean. Warnings never change the emitted code, so they are **not** recorded in `build-info.json` |
| Release | `-O3 -flto` (`TETRIS_CPP_NO_LTO=1` skips LTO) | |
| Debug | `-O0 -g` + `-sASSERTIONS=2 -sSAFE_HEAP=1` (`TETRIS_CPP_SANITIZE=1` adds ASan/UBSan, local only) | |
| Link | `MODULARIZE=1 EXPORT_ES6=1 EXPORT_NAME=createTetrisRendererModule ENVIRONMENT=web ALLOW_MEMORY_GROWTH=1 FILESYSTEM=0 MALLOC=emmalloc` | `EXPORT_ES6` so the browser can `import()` the glue (see below); `FILESYSTEM=0` because nothing reads files; `emmalloc` is ~4.5 KB smaller than dlmalloc and the allocation pattern here (a few `_malloc`s per upload) does not need more |
| Opt-in | `TETRIS_CPP_SIMD=1` → `-msimd128` | Off until measured on a browser matrix: it grows the wasm by ~1.4 KB and the instance-packing loop (`build_instances`) is a branchy compaction the autovectorizer does not turn into SIMD |

**Exports** are two lists: `exports.loader` (exactly what `CppRendererLoader.ts` `cwrap`s or reads as `module._name`, plus `_malloc`/`_free`) and `exports.extra` (C++ API the TS side deliberately does not call). `tests/cpp-build-config.test.ts` fails if `exports.loader` differs from the loader's source, or if the union differs from the `EMSCRIPTEN_KEEPALIVE` functions in `cpp/src`.

### ES module output

The glue is built with `-sEXPORT_ES6=1`: `import()` gets a default-exported factory, and the `.wasm` is located relative to the glue via `import.meta.url`. A classic `MODULARIZE` script exports nothing when `import()`ed in a browser and derives its wasm URL from `document.currentScript` (undefined under `import()`), so it cannot be loaded the way `CppRendererLoader` loads it. `-sMODULARIZE=instance` was evaluated and rejected: on emsdk 5.0.7 it is experimental and refuses `ccall`/`cwrap`.

A Vite-native `import()` of the artifact (hashed glue + wasm, lazy chunk) was spiked and works, but deleting the candidate-path probing in `CppRendererLoader.ts` means moving the artifact into Vite's module graph (it lives in `public/cpp` and is mirrored to `build/cpp`), which also touches provenance and the service-worker precache. Left as a follow-up.

### WebGPU backend selection

Set **`TETRIS_CPP_WEBGPU`** before building:

| Value | Behavior |
|-------|----------|
| `auto` (default) | Try `emdawnwebgpu` on pinned emsdk ≥ 5.0; on older pins also tries legacy `USE_WEBGPU`. **Release: exits non-zero if no port links.** Debug: falls back to Canvas2D-only with a warning |
| `emdawn` | Force `--use-port=emdawnwebgpu` (release: no Canvas2D fallback) |
| `legacy` | Force `-s USE_WEBGPU=1` (release: no Canvas2D fallback) |
| `none` | Explicit opt-in: Canvas2D bootstrap only (`TETRIS_ENABLE_WEBGPU=0`). The TS loader refuses this module — never commit it |

A **release** build never silently degrades to a Canvas2D-only module: it cannot boot, so `npm run cpp:release` fails loudly instead of leaving a useless artifact in `public/cpp/`. Only a genuine port error (the port is missing/unsupported) moves to the next rung; a real compile/link error is reported as-is rather than masked by a fallback.

`TETRIS_CPP_REQUIRE_EMCC=1` turns the "emcc not found — skipping" exit-0 into an error. CI sets it; leave it unset for a fresh clone / `build:all` without emsdk.

`auto` prefers `emdawnwebgpu` first: it's the port the pinned emsdk (5.0.7) actually links, so the common case builds without ever attempting — and failing — the removed legacy flag first.

```bash
TETRIS_CPP_WEBGPU=emdawn npm run cpp:release
```

## IDE / clangd

After `npm run cpp:release` or `cpp:debug`:

- **`build/cpp/compile_commands.json`** — primary compilation database
- **`cpp/compile_commands.json`** — mirror for editors opening `cpp/`
- **`.clangd`** at repo root points `CompilationDatabase` → `build/cpp`

Jump-to-definition in `cpp/src/` should work once `compile_commands.json` exists.

## CMake + Ninja, and host unit tests

`cpp/CMakeLists.txt` is a second front end for `cpp/build.config.json` (it parses the JSON with `string(JSON …)`). Emscripten build:

```bash
source ~/emsdk/emsdk_env.sh
emcmake cmake -S cpp -B build/cpp-cmake -G Ninja \
  -DCMAKE_BUILD_TYPE=Release -DTETRIS_CPP_WEBGPU_BACKEND=emdawn \
  -DTETRIS_OUT_DIR=build/cpp-cmake-out      # default is public/cpp
cmake --build build/cpp-cmake
# compile_commands.json → build/cpp-cmake/compile_commands.json
```

It produces the same command lines as the Node script, and a byte-identical glue (CI `cmp`s it). The `.wasm` is ~70 bytes larger because CMake compiles objects separately and links them, where `build-cpp.mjs` hands emcc all three sources in one invocation. `TETRIS_CPP_WEBGPU_BACKEND=auto` is the **first rung** of the Node script's ladder (`emdawn`) and nothing more: CMake cannot try-link a fallback, so it fails rather than degrade to a Canvas2D-only module. `npm run cpp:release` remains the canonical path (build-info, port fallbacks, artifact mirroring).

**Host unit tests** (`piece_state.h`, `board_metrics.h`, `math_utils.h`, `block_sampler.h`; plain compiler, no emsdk):

```bash
npm run cpp:test:native     # cmake -DTETRIS_CPP_NATIVE_TESTS=ON, build, ctest
```

[doctest](https://github.com/doctest/doctest) is one header fetched at configure time with a pinned SHA-256 (test-only, never linked into the wasm). `<webgpu/webgpu.h>` does not exist off-Emscripten, so `cpp/tests/stubs/webgpu/webgpu.h` declares the handful of names `block_sampler.h` touches; the emcc build is what proves those names exist upstream. The expected numbers come from `shared/cppParityVectors.json`, which `tests/cpp-parity-vectors.test.ts` asserts against the TS renderer — one file, both languages. `playfield_draw.cpp` is an `EM_JS` Canvas2D stub and is not host-compilable.

## Lint

```bash
npm run cpp:lint      # clang-format --dry-run --Werror  +  clang-tidy
npm run cpp:format    # clang-format -i
```

`.clang-tidy` is a deliberate subset (`bugprone-*`, `performance-*` and the readability checks that flag dead or misleading code); every finding is an error. clang-tidy runs over the host-compilable code (the doctest suite and the pure headers it includes). It does **not** cover the three Emscripten translation units: the emsdk ships no clang-tidy and a stock one cannot parse the emsdk's own libc++. Those get the real compiler's `-Wall -Wextra -Wpedantic` (`-Werror` in CI) on every build instead.

`// clang-format off` fences the `EM_JS` bodies: they are JavaScript, and clang-format will happily rewrite `===` as `== =`.

## CI

GitHub Actions workflow **`.github/workflows/cpp-renderer.yml`**:

- Caches emsdk keyed on `.emsdk-version` (`emsdk-<version>-ubuntu-22.04`) — bumping the pin automatically busts the cache and installs the new version fresh on the next run; no manual cache invalidation needed
- Runs the debug + sanitizer build (`continue-on-error`, matrix documentation) **first**, then `TETRIS_CPP_REQUIRE_EMCC=1 npm run cpp:release` last (both write `public/cpp/` in place)
- Runs `node scripts/verify-cpp-artifact.mjs` on the rebuilt output and enforces the release size budget (see below)
- Builds the CMake path into a scratch dir and `cmp`s its glue against the Node build's — the guard against the two front ends diverging
- Writes the **size report** (job summary, artifact, and one sticky PR comment with `wasmBytes` vs the base branch; the comment is skipped for fork PRs)
- A separate **`cpp-host-checks`** job (no emsdk, Ubuntu 24.04, clang 18) runs `npm run cpp:lint` and `npm run cpp:test:native`
- **Fails if the committed `public/cpp` / `build/cpp` differ from the fresh pinned-emsdk rebuild** (`git status --porcelain`)
- Uploads wasm + `build-info.json` + `compile_commands.json`
- Triggers on every input that is compiled in (`cpp/**`, `shared/**`, `public/block-material.json`, the shared WGSL, the build scripts, `.emsdk-version`) and on `public/cpp/**` itself

The main `CI` workflow needs no emsdk: it runs `npm run cpp:verify` (static provenance check) and `npm test`.

### Committed artifact & provenance

`public/cpp/tetris_renderer.{js,wasm}` (mirrored to `build/cpp/`) and **`public/cpp/build-info.json`** are committed together. `build-info.json` records `emccVersion`, the linked port, `optFlags`/`linkFlags`, `sourceHash`, and `artifacts.{js,wasm}.{bytes,sha256}`. It carries no timestamp or absolute path, so a rebuild with the same toolchain is byte-identical.

`scripts/verify-cpp-artifact.mjs` (`npm run cpp:verify`, also `tests/cpp-artifact-provenance.test.ts`) fails when:

- `emccVersion` / `pinnedEmsdkVersion` ≠ `.emsdk-version`, or the build is not `release` / not `emdawn`;
- `sourceHash` is stale — it covers `cpp/src/**`, `public/block-material.json`, `shared/*.json`, the shared WGSL, the build scripts and `.emsdk-version` (the generated headers are derived from these, so they are not hashed);
- the wasm/js on disk are not the files `build-info.json` describes, or `build/cpp` differs from `public/cpp`.

**When you change any of those inputs, rebuild and commit the result:**

```bash
source ~/emsdk/emsdk_env.sh      # emsdk == $(cat .emsdk-version)
npm run cpp:release
git add public/cpp build/cpp
```

`npm run cpp:debug` overwrites `public/cpp` in place; `git checkout public/cpp build/cpp` afterwards (the verifier rejects a committed debug build).

`tests/cpp-renderer-loader.test.ts` loads the committed glue + wasm and asserts every symbol `CppRendererLoader` `cwrap`s is really exported — it checks the module the loader uses, not the (minified) wasm export names.

### Release size budget

`scripts/build-cpp.mjs` fails a **release** build if `tetris_renderer.wasm` exceeds `wasmBudgetBytes` in `cpp/build.config.json` (**256 KB**; `TETRIS_CPP_WASM_BUDGET_BYTES` to override locally). This is a guardrail against accidental bloat (e.g. forgetting `-flto`, linking unused Emscripten runtime methods) — if a legitimate feature needs more, raise the budget deliberately in the same PR with a comment explaining why, rather than letting it drift silently.

The budget is a ceiling, not a trend line. `npm run cpp:size [-- --base origin/main]` (what CI runs) reports raw/gzip/brotli bytes for the wasm and glue plus the delta against the committed artifact at the base ref, so growth is visible long before the ceiling.


## npm scripts

| Script | Description |
|--------|-------------|
| `npm run cpp:debug` | Debug build (`-O0 -g -sASSERTIONS=2 -sSAFE_HEAP=1`) |
| `npm run cpp:release` | Release build (`-O3 -flto`) |
| `npm run cpp:lint` / `cpp:format` | clang-format + clang-tidy check / clang-format in place |
| `npm run cpp:test:native` | Host doctest suite for the pure headers (needs cmake; no emsdk) |
| `npm run cpp:size` | Size report (`-- --base <ref>` for a delta) |
| `npm run cpp:verify` | Static provenance check of the committed artifact |
| `npm run build:cpp` | Alias for `cpp:release` (non-fatal if `emcc` missing) |
| `npm run build:all` | AS WASM + cpp + Vite frontend |

`pretest` (`scripts/pretest.mjs`) does **not** require `emcc` — only AssemblyScript (`asbuild:release`). A failing AssemblyScript build now fails `npm test`; `TETRIS_SKIP_ASBUILD=1 npm test` is the documented, loud escape hatch (tests then use the committed `public/release.wasm`).

## Exact emcc command (reference)

Release, as run by `scripts/build-cpp.mjs` (every flag below comes from `cpp/build.config.json`):

```bash
emcc cpp/src/renderer.cpp cpp/src/playfield_draw.cpp cpp/src/gpu_renderer.cpp \
  -std=c++17 -fno-exceptions -fno-rtti \
  -Wall -Wextra -Wpedantic \
  -O3 -flto \
  -I cpp/src \
  -o public/cpp/tetris_renderer.js \
  -s MODULARIZE=1 -s EXPORT_ES6=1 \
  -s EXPORT_NAME=createTetrisRendererModule \
  -s ENVIRONMENT=web \
  -s ALLOW_MEMORY_GROWTH=1 \
  -s FILESYSTEM=0 -s MALLOC=emmalloc \
  -s 'EXPORTED_FUNCTIONS=["_init_renderer",...]' \
  -s 'EXPORTED_RUNTIME_METHODS=["ccall","cwrap","HEAP8","HEAPU8"]' \
  --use-port=emdawnwebgpu -DTETRIS_ENABLE_WEBGPU=1
```

Debug swaps `-O3 -flto` for `-O0 -g` and adds `-s ASSERTIONS=2 -s SAFE_HEAP=1`.

`scripts/build-cpp.mjs` automates port selection, `compile_commands.json`, and `build-info.json`:
1. Respects `TETRIS_CPP_WEBGPU` (`auto` tries `--use-port=emdawnwebgpu` first — the port the pinned emsdk 5.0.7 actually links)
2. Falls back to legacy `-s USE_WEBGPU=1` only if emdawn linking fails (older emsdk)
3. **Release:** exits non-zero if no WebGPU port links (a Canvas2D-only module cannot boot — the TS loader refuses any backend other than WebGPU). Only `TETRIS_CPP_WEBGPU=none` builds one, deliberately. **Debug:** falls back to the Canvas2D stub (`webGpuBackendId: "none"`) with a warning. CI/`verify-cpp-artifact` additionally require `webGpuBackendId === "emdawn"` and `emccVersion === .emsdk-version`

## Selecting the renderer

| Method | Example |
|--------|---------|
| URL query | `?renderer=webgpu-cpp` |
| `localStorage` | `localStorage.setItem('tetris_renderer', 'webgpu-cpp')` |
| Other values | `webgpu`, `webgl2`, or omit for `auto` |

Console on boot: `Tetris renderer: webgpu-cpp (preference: webgpu-cpp)`.

**Badge:** `C++ GPU` when the module is drawing through WebGPU.

**No fallback chain for `webgpu-cpp`:** EmscriptenView either gets a WebGPU device and a WebGPU backend, or the boot hard-fails. `?renderer=webgl2` remains an explicit choice, not a rescue.

## What lives in C++ vs TypeScript today

| Concern | Owner today | Notes |
|---------|-------------|-------|
| Game logic, scoring, SRS | TypeScript (`src/game.ts`) | Unchanged |
| Collision WASM | AssemblyScript (`assembly/`) | Separate from cpp renderer |
| View / `IView` contract | `EmscriptenView.ts` | Full MVC compatibility |
| Playfield sync | TS → 200-byte HEAP view | Zero-copy like `WasmCore` |
| Board draw (bootstrap) | C++ WebGPU instanced cubes | Canvas2D path is a link-time stub only |
| Block texture (`block.png`) | C++ via TS upload | Atlas tile + material-lite lighting |
| Full PBR / premium materials | TS WebGPU renderer | C++ uses simplified shader |
| Particles, post-process | TS WebGPU | No-op / DOM effects on cpp path |
| Reactive video `<video>` | TS DOM portal | C++ compositing planned later |
| Audio | Web Audio API (TS) | Works on all renderer prefs |

## Exported C API

```c
int  init_renderer(int width, int height);
void resize_renderer(int width, int height);
void render_frame(float dt);
void update_playfield(const uint8_t* data, int len);  // 200 bytes (10×20)
int8_t* get_playfield_ptr();  // zero-copy HEAP view for TS
int get_playfield_len();      // always 200

// Extended piece state (16-byte HEAP region)
PieceState* get_piece_state_ptr();
void update_piece_state(int8_t type, int8_t rot, int8_t x, int8_t y,
                        int8_t ghost_y, float lock_flash);
int get_renderer_backend();     // 0=none, 1=canvas2d, 2=webgpu (for TS badge)
int is_gpu_renderer_active();   // shorthand: backend == 2
int get_surface_hdr_state();    // 0=off (default), 1=HDR active, 2=requested but rejected (SDR surface)
int is_canvas_fallback_active();
int set_block_texture_rgba(const uint8_t* rgba, int width, int height, int byte_len);
```

**WebGPU path:** each `render_frame` acquires the swap-chain texture, clears with **transparent alpha** (`a=0`) so the DOM video portal shows through the premultiplied surface, draws instanced blocks when the pipeline initialized, then presents. Surface format comes from `navigator.gpu.getPreferredCanvasFormat()` (via EM_JS). Camera aligned to `renderMetrics.ts` (FOV 42°, block size 2.2).

**HDR output (opt-in):** TS owns the policy (`?hdr=0|1`, Settings → "HDR (if supported)", `(dynamic-range: high)`) and passes the outcome as module options `tetrisHdrOutput` / `tetrisHdrPeak` next to `preinitializedWebGPUDevice`. C++ first probes the extended-range configuration in an `EM_JS` `try`/`catch` (`rgba16float` + `display-p3` + `toneMapping: extended`, read back through `getConfiguration()` — an exception escaping into wasm would hard-fail the boot), and only on success sets `surface_format = RGBA16Float` *before* any pipeline or render target exists and chains `WGPUSurfaceColorManagement` into the surface configuration. The post pass then applies the shoulder + sRGB→Display P3 conversion (`hdrOutput.wgsl`, shared byte-for-byte with the TS bloom composite) when its `hdrPeak` uniform is non-zero. Not requested ⇒ nothing changes: same format, no chained struct, `hdrPeak == 0`. `get_surface_hdr_state()` reports the outcome to `window.webgpuProbe.presentation`.

**Canvas2D stub:** with `TETRIS_CPP_WEBGPU=none` (or a failed WebGPU link) `renderer.cpp` links Canvas2D quads. This is a build-time stub, not a runtime fallback: `get_renderer_backend()` reports `1` and the TS loader refuses it.

## WebGPU init sequence (Emscripten + emdawnwebgpu)

Adapter/device acquisition is **async in the browser**, so the C++ side uses a synchronous device handle provided by TypeScript before wasm startup:

```
1. requestGpuAdapterAndDevice()     // shared gpuContext policy (?gpu= / GameSettings.gpuPower, optional features, required limits, label)
2. attachDeviceLifecycleHandlers()  // overlay + device-lost event on fatal loss
3. createTetrisRendererModule({ canvas, preinitializedWebGPUDevice: device, tetrisHdrOutput, tetrisHdrPeak })
4. init_renderer()                  // C++: emscripten_webgpu_get_device(), surface configure (premultiplied)
5. uploadBlockTexture()             // TS decodes block.png → set_block_texture_rgba() in wasm
6. render_frame(dt)                 // clear (alpha=0) → textured instanced blocks → present
7. get_renderer_backend()           // must be 2 (WebGPU); 1 (Canvas2D stub) / 0 are refused
```

### Device request policy (`src/webgpu/gpuContext.ts`)

Both this loader and the TS WebGPU renderer call the same `requestGpuAdapterAndDevice()` — one policy, no divergent adapter/device setup per renderer:

| Concern | Source (first match wins) | Notes |
|---------|---------------------------|-------|
| Power preference | `?gpu=low\|high` → `GameSettings.gpuPower` (settings UI) → `high-performance` default | Settings-UI change reloads the page so the new preference takes effect on next acquisition |
| Adapter attempts | `requestAdapter({ powerPreference })` → `requestAdapter()` → `requestAdapter({ featureLevel: "compatibility" })` | First adapter wins; rung recorded as `adapterAttempt` on `window.webgpuProbe`. All three failing is a hard-fail |
| Optional features | Adapter-advertised subset of `DESIRED_OPTIONAL_FEATURES` (`timestamp-query`, `texture-compression-{bc,astc,etc2}`, `shader-f16`) | Never hard-required; device still creates with none of them present |
| Required limits | `REQUIRED_GPU_LIMITS` (4 storage buffers/stage, `workgroup_size(64)`), clamped to what the adapter reports | Matches actual line-clear + particle compute usage; a device that can't meet these fails fast at `requestDevice()` instead of deep in a dispatch |
| Device label | `tetris-main-device` (or caller-supplied) | Retried without features/limits if the labeled+featured request is rejected |

See the doc comments on `requestGpuAdapterAndDevice`, `resolvePowerPreference`, `resolveRequiredLimits`, and `buildCanvasConfiguration` in `gpuContext.ts` for the exact fallback order; `tests/gpu-context.test.ts` covers all of it.

## Shader source of truth (TS + C++)

Both renderers used to hold their block shader as a hand-copied string — TS as JS template literals split across `src/webgpu/shaders/block/*.wgsl.ts`, and C++ as an inline `R"(...)"` literal in `gpu_renderer.cpp` (`kBlockWgsl`). Neither is true anymore:

- **TS**: the static parts of the block shader (vertex, fragment `main()`, PBR helper functions, the `FragmentUniforms` struct, particle-material-interaction functions) are real `.wgsl` files under `src/webgpu/shaders/wgsl/block/`, loaded with Vite's `?raw` import (`vite/client` types already cover this). Each `block/*.wgsl.ts` file is now a one-line `?raw` re-export — the `.wgsl` file is the only copy. The one exception is `getSimpleTextureSamplingWGSL()` (`src/webgpu/textureSampling.ts`), which stays TS-generated because it interpolates runtime `BlockTextureConfig` values (metal/glass thresholds) into the shader text — it's genuinely not static.
- **C++**: `cpp/src/shaders/block/authoredBlock.wgsl` is a real file too. `scripts/generate-cpp-shaders.mjs` (pure Node, no `emcc` needed) embeds every `cpp/src/shaders/**/*.wgsl` into `cpp/src/generated/shader_sources.h` (gitignored, regenerated on every build — wired into both `scripts/build-cpp.mjs`'s `main()` and `cpp/CMakeLists.txt`'s `generate_cpp_shaders` target). `gpu_renderer.cpp` includes that header instead of hand-copying the string.

### The authored material is shared, not forked

The C++ block shader used to be its own ~100-line Lambert-plus-4×3-atlas program. It no longer is. `gpu_renderer.cpp` composes its shader module from four pieces, in this order:

1. `kAuthoredBlockUniformsWgsl` — generated from `shared/authoredBlockUniforms.json`
2. `kSharedPbrCoreWgsl` — **`src/webgpu/shaders/wgsl/block/pbrCore.wgsl`, byte-identical to what TS compiles**
3. `kSharedAuthoredGlassWgsl` — **`src/webgpu/shaders/wgsl/block/authoredGlass.wgsl`, byte-identical to what TS compiles**
4. `cpp/src/shaders/block/authoredBlock.wgsl` — the C++-owned bindings / vertex / fragment plumbing

Pieces 2 and 3 are the ones that decide how gold is graded and how the crystal's opacity curves with viewing angle, so the two renderers cannot drift into different materials. The rule that keeps them shareable: **a shared file may not reference a `@binding`** — every input is a function parameter, which is why the IBL and backdrop helpers stayed behind in `pbrFunctions.wgsl`. `scripts/generate-cpp-shaders.mjs` enforces this and refuses to embed a shared file containing `@binding`.

What the C++ path still lacks (IBL prefilter, GPU dissolve field, backdrop capture, ghost-piece styling, audio reactivity) it handles by taking the *exact fallback branch the TS shader already has* for that feature — `iblEnable == 0`, `refractEnable == 0` — rather than by running a separate C++-only material. Filling those gaps means binding the missing resource at the binding number `cpp/src/block_bindings.h` already reserves for it; bindings are omitted, never renumbered.

Texture handling matches too: `CppRendererLoader.uploadBlockTexture()` runs the same CPU extractor as `viewPipelines.ts` and uploads the **extracted authored tile** (metal frame baked into alpha), so the shader samples a block face directly instead of reimplementing atlas UVs. Sampler and view descriptors are ported in `cpp/src/block_sampler.h` — linear/linear/mip-linear, clamp-to-edge, anisotropy 16, against the old mip-nearest/repeat/no-anisotropy sampler. The one documented divergence: TS uploads a full mip chain and clamps LOD to 4, while this path receives a single mip level, so `lodMaxClamp` is derived from the texture's real mip count.

### Adding a block-shader uniform

**TS path:**
1. Add the field (with its byte-offset comment) to `src/webgpu/shaders/wgsl/block/uniforms.wgsl`'s `FragmentUniforms` struct.
2. Add the same offset to `BLOCK_FRAGMENT_UNIFORM_OFFSETS` (and bump `BLOCK_FRAGMENT_UNIFORM_SIZE` if it no longer fits) in `src/webgpu/shaders/block/uniforms.ts`.
3. Write it from the appropriate call site (`viewMaterials.ts` or `viewUniforms.ts`).
4. Run `tests/block-uniform-layout.test.ts` — it fails if the WGSL comment and the CPU offset disagree.

**C++ path:**
1. Add the field to `shared/authoredBlockUniforms.json` — that's the whole change. The generator emits both the C++ struct (with `static_assert`s on every offset) and the WGSL struct from that one list, and refuses to run if a declared offset contradicts WGSL uniform packing.
2. Write it in `update_uniforms()` (`cpp/src/gpu_renderer.cpp`) and read it as `u.<field>` in the shader.
3. Run `tests/cpp-block-parity.test.ts` and `tests/block-uniform-layout.test.ts`.

Fields that mirror a TS `FragmentUniforms` field should carry `tsField` in the contract; the parity test checks that name really exists on the TS side.
2. Write it in `update_uniforms()` / `recreate_bind_group()`.
3. Run `tests/block-uniform-layout.test.ts` — its second describe block parses both structs and fails if their total byte sizes disagree (it only knows about the WGSL types already in use; extend `WGSL_TYPE_SIZES` in the test if you add a new one).

TS and C++ uniform layouts are **independent contracts today** — this workflow is about keeping each side internally consistent (WGSL text matching its own CPU offsets), not about the two backends describing identical bytes.

`cpp/src/board_metrics.h` (camera/board/block-size constants) has a similar parity test against `src/webgpu/renderMetrics.ts` in `tests/render-metrics.test.ts` — update both files together when either changes.

Release wasm size is recorded in `public/cpp/build-info.json` (`wasmBytes`, `jsBytes`). Target: stay well under debug bloat (~2 MB); release builds are typically tens of KB before texture assets.

**ASYNCIFY / JSPI:** not required with the `preinitializedWebGPUDevice` pattern above. Only needed if you move `requestAdapter` / `requestDevice` into C++ with blocking waits.

**Build ports** (`npm run cpp:release` logs the winner):

| emsdk | Typical linked port |
|-------|---------------------|
| 4.0.10 – 4.x | `--use-port=emdawnwebgpu` (tried first) or `-s USE_WEBGPU=1` if forced via `TETRIS_CPP_WEBGPU=legacy` |
| 5.0.7+ (pinned) | `--use-port=emdawnwebgpu` only — `-s USE_WEBGPU=1` is gone upstream, `auto` skips it intentionally |
| no GPU headers | Canvas2D-only (stubs) |

## Loading from TypeScript

```typescript
const createModule = (await import('./cpp/tetris_renderer.js')).default;
const mod = await createModule({ canvas: document.getElementById('canvaswebgpu') });
// Wrapped via CppRendererLoader — see src/viewCpp/CppRendererLoader.ts
```

## Video background (future)

The DOM `<video>` portal and alpha-cleared canvas are owned by TypeScript today. A later milestone will move background video **compositing into the C++ renderer** so the native WebGPU swap chain owns the full frame and the DOM portal can be removed.

## Manual test matrix (scaffolding sign-off)

Run `npm run dev` (or preview build) and exercise each row. Check console for errors and confirm `rendererName` in the boot log.

| Pref | Artifacts | Expected |
|------|-----------|----------|
| (none) / `auto` | any | TS WebGPU; WebGL2 only if no adapter exists at all (badge "WebGL2 (no WebGPU)") |
| `?renderer=webgpu` | any | TS WebGPU; fatal overlay on failure |
| `?renderer=webgl2` | any | WebGL2 (explicit choice) |
| `?renderer=webgpu-cpp` | wasm present | `C++ GPU` badge; textured blocks (block.png), ghost + lock flash |
| `?renderer=webgpu-cpp` | wasm present, no WebGPU | Fatal overlay (`window.webgpuProbe.ok === false`) |
| `?renderer=webgpu-cpp` | wasm absent | Fatal overlay (`cpp-glue-missing` / `cpp-wasm-missing`), no TS WebGPU or WebGL2 |

**Per preference, verify:**

- [ ] `?renderer=webgpu-cpp` shows gold/glass textured blocks (not flat vertex colors)
- [ ] Start / pause / game over overlays
- [ ] Movement (DAS/ARR), SRS rotations + wall kicks
- [ ] Hold, hard drop, soft drop
- [ ] Line clears, T-spins, combos, back-to-back, perfect clear
- [ ] Level up (floating text / effects)
- [ ] Audio after clicking START (user gesture)
- [ ] Touch controls (narrow viewport / mobile)
- [ ] High score in `localStorage` (`tetris_highscores`)
- [ ] Glitch / bloom buttons (no crash on cpp path; may be no-ops visually)
- [ ] Next / hold piece side canvases update

**Screenshots (optional):**

```bash
# Playwright capture script — renderer is argv[4]
node scripts/capture-screenshot.mjs http://127.0.0.1:5173/ ./screenshots webgpu-cpp

# Puppeteer — pass full URL or use RENDERER env
RENDERER=webgpu-cpp node scripts/screenshot.cjs
```

## Roadmap (post-scaffolding)

### Short term — C++ owns playfield draw via WebGPU
- Acquire `GPUDevice` / surface from C++ (`emdawnwebgpu` / `webgpu.h`)
- Colored or textured quads for locked + active pieces
- Keep `EmscriptenView` as thin `IView` shell

### Mid term — rendering depth
- ~~Move block lighting math to C++~~ — done: the authored gold/crystal material is shared WGSL, not a C++ fork (see "The authored material is shared, not forked").
- ~~Bundle WGSL from the C++ build~~ — done: `cpp/src/shaders/**/*.wgsl` embedded via `scripts/generate-cpp-shaders.mjs` (see "Shader source of truth" above).
- Remaining material parity: IBL prefilter (bindings 4/7/8), backdrop capture for real screen-space refraction (bindings 11/12), GPU dissolve field (binding 5), ghost-piece styling.
- GPU particle system (or hybrid with TS effects)

### Long term — full renderer ownership
- Post-process pipeline (bloom, aberration, shockwave) in C++
- **Take over reactive video compositing** (remove DOM `<video>` dependency)
- Shared memory for zero-copy playfield + piece state beyond the 200-byte grid

### Suggested follow-up issues
1. C++ WebGPU device + surface acquisition (#362)
2. Textured block quads + camera in C++
3. ~~WGSL shader pipeline owned by cpp build~~ — done (`cpp/src/shaders/` + `generate-cpp-shaders.mjs`), and the authored material is now shared source rather than a fork; the remaining parity work is the missing bind-group resources listed above
4. Particle pass migration
5. Video background compositing in C++

## Troubleshooting

| Symptom | Fix |
|---------|-----|
| `emcc not found` | `source emsdk_env.sh` |
| `USE_WEBGPU` rejected | Normal on emsdk 5.x — legacy flag is gone upstream; `auto` no longer tries it first, and only falls back to it under `TETRIS_CPP_WEBGPU=legacy` on older emsdk |
| No lime frame / `C++ WIP` badge | Run `npm run cpp:release`; confirm `public/cpp/*.wasm` exists |
| Black board on cpp path | Check console for wasm fetch failures; verify Vite serves `/cpp/` |
| Falls back to WebGPU | Expected when wasm missing or `EmscriptenView.create()` throws |

## Authored material (shared with the TS renderer)

The gold/crystal look is **not** defined in C++. `public/block-material.json` is
compiled into `cpp/src/generated/authored_block_material.h` by
`scripts/generate-cpp-material.mjs` (run from `build-cpp.mjs` and CMake), and the WGSL
that decides how the material looks is shared verbatim from `src/`:

| Generated / shared | Source |
|---|---|
| `generated/authored_block_uniforms.h` | `shared/authoredBlockUniforms.json` |
| `generated/authored_block_material.h` | `public/block-material.json` |
| `kSharedAuthoredMaterialWgsl` | `src/webgpu/shaders/wgsl/block/authoredMaterial.wgsl` |
| `kSharedAuthoredGlassWgsl` | `src/webgpu/shaders/wgsl/block/authoredGlass.wgsl` |
| `kSharedPbrCoreWgsl` | `src/webgpu/shaders/wgsl/block/pbrCore.wgsl` |

`CppRendererLoader` bakes the packed material map (normal.xy / roughness / metallic)
from the same extracted tile the TS renderer uses and uploads it through
`set_block_material_map_rgba`, bound at `@binding(13)` — the same index TS uses. Until
that upload lands the renderer binds a flat 1x1 texel and the shader takes the contract
fallback, exactly like the TS path.

Never hardcode a material number here. This file previously carried
`kAuthoredGlassMin = 0.28f` against the TS renderer's `0.05`, which is the drift the
contract exists to prevent. See `docs/block-material-contract.md`.
