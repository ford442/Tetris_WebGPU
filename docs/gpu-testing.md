# GPU testing without a GPU

Three layers, cheapest first. All run on **software** adapters — no GPU hardware, nothing added to the
shipped bundle. `.github/workflows/gpu-tests.yml` runs them on PRs touching `src/webgpu/**`,
`src/viewWebGL2/**`, `cpp/**`, `shared/**` (and the tests themselves); `ci.yml` also runs layers 1–2 as
part of `npm test`.

| Layer | What it proves | Command | Backend |
|---|---|---|---|
| 1. WGSL compile | every shader module the game ships compiles (Tint), with `file:line` on error | `npm run wgsl:validate` · `tests/wgsl-compile.test.ts` | Dawn Node + lavapipe/SwiftShader |
| 2. Kernel parity | the compute kernels give the same answers as their CPU rungs | `npm run test:gpu` · `tests/gpu-chores-dawn.test.ts` | Dawn Node + lavapipe/SwiftShader |
| 2b. Uniform layouts, pass timers, pipelines | the shader reads what the CPU wrote (every uniform block); `timestampWrites` run on a `timestamp-query` device; a bad shader REJECTS its pipeline | `npm run test:gpu` · `uniform-layout-dawn`, `gpu-pass-timers`, `pipeline-checked` | Dawn Node + lavapipe/SwiftShader |
| 3. Browser E2E | boot policy, deterministic frames, goldens, cross-renderer agreement | `npm run build && npm run e2e` | Chromium + SwiftShader |

## Getting an adapter

Layers 1–2 use the `webgpu` npm package (Dawn's Node bindings). `tests/helpers/dawn.ts` picks a software
Vulkan driver: a preset `VK_ICD_FILENAMES`, else Mesa **lavapipe** (`sudo apt-get install mesa-vulkan-drivers`),
else any system ICD, else the SwiftShader that ships inside Playwright's Chromium.

With no adapter the suites are **skipped with a printed `[gpu-skip]` reason, never silently passed**. Set
`TETRIS_REQUIRE_GPU=1` (CI does) and a missing adapter is a failure instead.

## Layer 1 — compile every module

`tests/helpers/shaderCatalog.ts` collects every module in the form the browser compiles it:

- the TS template-string shaders (`grid`, `particle`, `postProcess`, `background`, `bloomShaders`,
  `frostedGlass`, `materialAwarePostProcess`, the debug set, the compute shaders, the chore kernels),
- the block shader exactly as `createBlockShaders()` composes the `.wgsl` stages,
- the two private blit shaders (scraped from their `const`; the scrape throws if one moves or starts
  interpolating),
- the C++ renderer's shaders, read back from the **generated** `cpp/src/generated/*.h` and composed in the
  order `compose_authored_block_wgsl()` documents.

The "composed verbatim" claim in CLAUDE.md is a checked fact: the test asserts each `kShared*Wgsl` literal is
byte-identical to its `src/` file, that the TS block fragment embeds the same shared modules, and that the
compose order in `gpu_renderer.cpp` equals the order the catalog compiles.

Beyond compiling, each module's declared entry points must include the ones its pipeline-creation site asks
for, and compute modules get a real `createComputePipeline` (catches binding conflicts).

### The baseline (`tests/helpers/wgslBaseline.ts`)

**Empty on purpose: every shipped module compiles.** The first runs found six modules that real Chromium (153) also
rejected — `let dangerOpacity` assigned in three post-process shaders, derivative calls in non-uniform control flow in
the block shader and its C++ twin — and listed them so the gate could be switched on without changing rendering code.
They are fixed (derivatives are taken once at the top of the fragment entry point and passed down, `SurfaceDerivatives`
in `pbrCore.wgsl`; `let` → `var`; an implicit-LOD `textureSample` in a per-pixel branch became `textureSampleLevel`).

The mechanism stays, strict both ways: a new error fails, and a parked entry that no longer occurs also fails ("fixed —
delete the entry"). Parking a regression there needs a note naming the fix; it is not a place to hide one.
`tests/shader-module-structure.test.ts` additionally pins the rule that caused it: only `surfaceDerivatives()` may call
`dpdx`/`dpdy`/`fwidth` in the block WGSL.

> Tint reports one uniformity error per function, so fixing one reveals the next. Iterate `npm run wgsl:validate`
> to zero, then run the browser E2E: a clean compile is necessary, not sufficient.

## Layer 2 — kernels vs CPU rungs

Runs real WGSL on the software adapter and compares:

| Kernel | Reference | Comparison |
|---|---|---|
| `luma_histogram` | `cpuLumaHistogram` (rgba8) + a float reference (HDR, 0, negatives) | exact, odd sizes (partial workgroups), totals prove no edge double-count |
| `downsample_2d` | CPU port, incl. f16 rounding of the `rgba16float` target | ≤ 1.5e-3 (one half-float ulp) |
| `compact_indices` | `compactIndicesCpu` via `GpuChoreRunner.compactIndicesOnGpu` | exact, 9 flag sets incl. `maxOut` truncation |
| luma chore end-to-end | `GpuChoreRunner.encodeLumaScan` → `histogramToStats` | within one bin (drivers choose the f16 rounding mode) |
| `detect_lines` | board scan + `rowsFromClearMask` | exact mask / count / consumed flags; dissolve decay |
| particle compute | CPU port of the physics step | ε = 2e-3 + 1e-4·|x|; dead particles byte-identical |

A GPU rung that silently falls back to its CPU path would pass a parity test for free, so runner-driven
checks also assert the GPU rung is still enabled.

Fixtures keep every texel clear of a histogram bin edge (3e-5 bin widths), so f32-vs-f64 binning cannot
differ by luck of the seed.

Two things the kernels tests pinned that are worth knowing:

- `detect_lines`: columns 1–9 of a newly cleared row read `clearFlags[row]` while column 0 writes it, with no
  barrier. Whether they see the re-arm is unspecified in WGSL (hardware happens to agree). The test accepts
  either legal outcome.
- `ParticleComputeShader`: the `y < -60` cull is unreachable because the floor clamp at `y = -43` runs first.

### Dawn Node gotcha (important if you extend this)

**Keep the Dawn instance and adapter referenced for the life of the process.** Dawn-node frees the native
instance when its JS wrapper is garbage-collected while its event-polling timer keeps calling
`InstanceBase::ProcessEvents()`. That is a use-after-free that shows up as random `SIGSEGV`,
`std::system_error: Invalid argument` or "The futex facility returned an unexpected error code" aborts
whenever a GC lands mid-run — it looks exactly like a driver or threading bug. `acquireDawn()` pins them.

## Layer 2b — uniform layouts, pass timers, pipelines (Dawn Node)

**`tests/uniform-layout-dawn.test.ts`.** For every uniform block the renderer uploads (block fragment + vertex,
scene/grid/particle, background, particle compute, Fresnel, post-process) a generated compute shader declares the SAME
struct as the real shader, reads every leaf (each scalar, vector component, matrix element, array element) into a storage
buffer as raw bits, and the bits are compared with what the CPU put at the layout's offset. It also writes each member
*by name* through the typed views and checks the shader sees it, and checks the buffer is exactly the struct (one vec4
less is a `minBindingSize` validation error). `NEGATIVE CONTROL` runs the original hand-written fragment layout through
the same harness and requires the exact ten mis-read members the P0 issue measured — proof it would have caught it.

It replaces `block-uniform-layout.test.ts`, which parsed the offset *comments* out of the WGSL; the comments were wrong
and the test passed. Layouts are now derived from the WGSL (`src/webgpu/uniformBlock.ts`, `webgpu-utils`), so there is no
table to drift; this test is the proof the derivation and the GPU agree. The C++ uniform contract (generated from
`shared/authoredBlockUniforms.json`) keeps its own test, `cpp-block-uniform-layout.test.ts`.

**`tests/gpu-pass-timers.test.ts`.** `GpuPassTimers` uses `timestampWrites` on pass descriptors (`pass.writeTimestamp()`
needs `chromium-experimental-timestamp-query-inside-passes`, which we do not request, and threw on the first frame). The
suite greps `src/` so `writeTimestamp` cannot return, checks the descriptor contract on a fake device, and runs a frame's
worth of compute/render/multi-pass-bloom regions on a Dawn device created WITH `timestamp-query`
(`acquireDawnWithFeatures`) under a validation error scope, then resolves and reads back through `GpuPassTimers`.
The adapter is consumed by the first `requestDevice()`, so a test that needs extra features uses that helper *instead of*
`acquireDawn()`, not after it.

**`tests/pipeline-checked.test.ts`.** `createRender/ComputePipelineChecked` (`createRenderPipelineAsync`) reject with a
labelled `GpuPipelineError` that carries the shader's own compile error. The sync API returns an invalid pipeline and the
board silently draws nothing; the test shows both.

## Layer 3 — browser E2E and visual regression

`playwright.config.ts` runs the **production build** (`npm run build`) through `tests/e2e/server.mjs` in
Chromium on SwiftShader. `@playwright/test` is pinned to an **exact** version: each release ships one
Chromium revision and the goldens are pixels from it. Bumping Playwright means regenerating goldens in the
same change. Screenshots and diffs go to `test-results/` — not `.playwright-mcp/`.

**`boot.spec.ts`** — the boot policy in a real browser: `auto` → TS WebGPU with `window.webgpuProbe.ok`;
`?renderer=webgl2`; `?renderer=webgpu-cpp`; **no adapter** (`navigator.gpu` removed, or `requestAdapter()`
→ null) → WebGL2 with the "WebGL2 (no WebGPU)" badge; explicit `webgpu` / `webgpu-cpp` with no adapter →
the fatal overlay, a failed probe, and no `window.game`. Console errors are checked against
`tests/e2e/knownIssues.ts` (strict both ways, like the WGSL baseline). **There are no `webgpu` entries**: the default
renderer boots with a clean console.

**`playability.spec.ts`** — the release gate for the default renderer. The piece falls and TIME advances (both stayed
frozen when the first frame threw); a filled board differs from an empty one; the GPU pass timers resolve; a pipeline that
fails to build produces the fatal overlay (`data-stage="pipeline"`, probe `failedStage: 'pipeline'`) instead of a blank
board; a renderer that throws every frame after boot keeps the rules running and then stops the match behind
`data-stage="runtime"`. The two failure tests inject their fault (`breakBlockPipeline`, `breakRendererAfterBoot` in `app.ts`).

**`visual.spec.ts`** — deterministic frames:

- `?deterministic[&seed=N]` (`src/deterministic.ts`) seeds `Math.random` (bag, particles, shake) and freezes
  the `<video>` background on frame 0. It is inert without the flag.
- time comes from Playwright's `page.clock` (`performance.now`, timers and rAF together).
- the board is not hand-set: `tests/e2e/frameFixture.ts` runs the **replay simulator** (`GameSimulator`) over
  a recorded input list and writes `tests/e2e/fixtures/frame.json`; `tests/e2e-frame-fixture.test.ts` fails if
  that file stops matching the simulator, so a rules change appears as a fixture diff, not a mystery
  screenshot diff. Regenerate with `UPDATE_E2E_FIXTURES=1 npm test -- e2e-frame-fixture`.
- the frame is the playfield rect only (the HUD is live DOM with a timer).
- **TS WebGPU frames are read back, not screenshotted** (see "What SwiftShader cannot present"): the game loop is
  paused, exactly three frames are driven by hand and awaited, and the effect clock is advanced on the CPU first (the
  start-of-game level-up surge drives the post shader's inversion to a flat 50% grey until it decays below 1, about
  2.5 s). Adaptive quality is locked so the backing size cannot change mid-capture.

Per renderer: (1) the filled board differs from an empty board by more than 2% of pixels (golden-free "blocks
draw" check), (2) `pixelmatch` against `tests/e2e/goldens/<renderer>/frame.png` (≤ 0.2%), and across
renderers (3) TS WebGPU ↔ C++ ≤ 1%, WebGL2 ↔ TS WebGPU ≤ 12%.

```bash
npm run build && npm run e2e                 # run
UPDATE_GOLDENS=1 npm run e2e                 # write goldens for the renderers that draw correctly
npx playwright show-report                   # after a CI run: download the e2e-results artifact
```

### Known-broken renderers

`KNOWN_BROKEN_RENDERERS` in `knownIssues.ts` lists renderers that do not draw a correct board today. **Only
`webgpu-cpp`** (it cannot load from the production build: `CppRendererLoader` ignores the Vite base). Its visual tests
are declared `test.fail()`: they pass while the renderer is broken and fail with "expected to fail, but passed" the
moment it is fixed — the cue to delete the entry, run `UPDATE_GOLDENS=1 npm run e2e`, and commit the goldens. The TS
WebGPU renderer is not on the list and must not be: `playability.spec.ts` and its golden (`goldens/webgpu/`) fail if its
board stops drawing.

### What SwiftShader cannot present

Playwright's software adapter (headless SwiftShader) can *configure* a WebGPU canvas — `getConfiguration()` reads it
back, HDR included — but cannot **back** one: the first `getCurrentTexture()` logs `Could not find
SharedImageBackingFactory … WebgpuSwapChainTexture`, the GPU process drops the device (`A valid external Instance
reference no longer exists`) and the page can crash. It is the environment, not the game.

So the suite renders the TS renderer's last pass **offscreen**: `?present=offscreen` (`src/webgpu/offscreenPresent.ts`;
`tests/e2e/app.ts` adds it for `webgpu`/`auto` unless a test passes `query: { present: 'canvas' }`). Same passes, same
shaders, same final format — only the destination of the last pass changes, and the existing capture path
(`view.captureFrame()`) reads it back. Real-canvas presentation on a real GPU is a manual check.

Frame cost matters: a 720p frame takes about **a second** on SwiftShader (measure it: `view.passTimers.snapshot()`),
while rAF submits sixty a second, so a free-running loop leaves an unbounded GPU backlog and a readback never completes.
Tests that capture drive frames by hand and await each one; tests that let the loop run use `cheapFrames()` (low
quality, 640×360) so the backlog does not slow the *next* test's boot. HDR tone maps and the capture readback are also
run on Dawn (`bloom-composite-hdr`, `cpp-hdr-post`, `frame-capture`); seeing HDR highlights needs an HDR display.

### App bug found while building this

`src/viewCpp/CppRendererLoader.ts` probes absolute `/cpp/...` URLs and ignores Vite's base, so
`?renderer=webgpu-cpp` cannot load from a build served under `/tetris-webgpu/`. `tests/e2e/server.mjs`
aliases `/cpp/*` so the C++ path is still exercised; delete the alias when the loader honours
`import.meta.env.BASE_URL`.
