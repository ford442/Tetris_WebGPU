# Tetris WebGPU — Architecture & Development Guide

> The single source of truth for how this repo is built. `CLAUDE.md`, `AGENTS.md` and
> `.github/copilot-instructions.md` are short pointers to this file plus tool-specific notes —
> **update architecture facts here, not there.**

## Project Overview

A high-performance Tetris implementation using WebGPU for rendering, WebAssembly for collision detection, and the Web Audio API for procedural sound. The game targets modern browsers with WebGPU support.

## Tech Stack

- **TypeScript 5.8** - Primary language (see *TypeScript configuration* below)
- **Vite** - Build tool and dev server
- **WebGPU** - GPU rendering (Chrome with `--enable-unsafe-webgpu`)
- **AssemblyScript** - WASM collision detection (`assembly/index.ts`)
- **Emscripten (C++)** - Opt-in renderer (`cpp/`, `?renderer=webgpu-cpp`)
- **Web Audio API** - Procedural audio synthesis
- **gl-matrix** - Matrix math for 3D transforms
- **Vitest** - Testing

## Project Structure

```
src/
├── game.ts                  # Core game engine (state, piece/lock flow, mode wiring)
├── controller.ts            # Lifecycle: DOM listeners, pause/resume, replay, per-frame glue
├── controller/              # Split out of controller.ts
│   ├── keyboard.ts          # First-press / release handling (host-side of an InputSink), input-buffer fallbacks
│   ├── hardDropFlow.ts      # Press HARD_DROP through the FrameStepper → sound/view/a11y reactions
│   ├── softDropFx.ts        # Soft-drop particle trail (typed access to the WebGPU particle system)
│   ├── gameLoop.ts          # rAF loop: render on real dt, rules in fixed SIM_TICK_MS ticks
│   └── hudBridge.ts         # DOM HUD / pause-menu updates
├── input/                   # Devices → logical actions (see *Input layer*)
│   ├── actions.ts / heldActions.ts   # `Action`, O(1) held-set keyed by physical control
│   ├── inputSource.ts       # InputSource / InputSink / ActionEvent: the device ↔ controller seam
│   ├── keyboardSource.ts / gamepadSource.ts / touchSource.ts  # the three sources
│   ├── gamepadMap.ts / padAssigner.ts / gamepadDevices.ts     # standard mapping + deadzone, pad → player seats
│   ├── bindings.ts / keyLabels.ts   # KeyboardEvent.code bindings, conflicts, layout-aware labels
│   ├── handling.ts / dasArr.ts      # DAS / ARR / soft-drop factor / DAS cut delay and the repeat engine
│   ├── controlSettings.ts / inputProfile.ts  # persisted slice of GameSettings + the live shared profile
│   ├── menuIntents.ts / menuNav.ts  # gamepad navigation of the DOM menus
│   └── inputDisplay.ts      # held / pressed overlay (pure model + thin view)
├── viewWebGPU.ts            # Main WebGPU view (canvas, render passes, themes)
├── sound.ts                 # Procedural audio (Web Audio API)
├── game/                    # Game logic modules
│   ├── pieces.ts            # Tetromino definitions and bag randomizer
│   ├── collision.ts         # Collision detection (CPU fallback)
│   ├── rotation.ts          # SRS rotation + wall kicks
│   ├── scoring.ts           # Score, combos, back-to-back, all-clear
│   ├── lineUtils.ts         # Line clear and playfield shifting
│   ├── stateProjection.ts   # Game state projection helpers
│   ├── rotateFlow.ts        # Active-piece SRS rotation + wall kicks (host-interface module)
│   ├── collisionQuery.ts    # hasCollision / ghostY with the WASM fast path
│   ├── stateSnapshot.ts     # Fills the reused GameState cache for getState()
│   ├── leaderboardSave.ts   # Persist a finished run
│   ├── systems/game-clock.ts # GameClock: pause-aware gameplay time for cooldowns (see Pause-aware time)
│   └── gameState.ts         # GameState type + createGameStateCache()
├── wasm/
│   └── WasmCore.ts          # WASM loader and collision API wrapper
├── bot/                     # CPU opponent (see docs/BOT.md)
│   ├── BotCore.ts           # Own-memory wasm instance wrapper: setPosition / search / plan
│   ├── BotPlayer.ts         # Pilot: placement -> per-tick action mask (closed-loop, humanized)
│   ├── CpuOpponent.ts       # Pilot + searcher + 60 Hz tick accumulator bolted onto a live Game
│   ├── searchers.ts         # Sync / time-sliced / module-Worker searchers + AutoSearcher fallback
│   ├── botWorker.ts         # Module Worker entry (logic in workerHandler.ts)
│   ├── hint.ts              # H-key assist overlay (ghost-rendered top-3 placements)
│   ├── difficulty.ts        # Easy/Normal/Hard/Expert ladder (data)
│   ├── botData.ts           # Validates + packs shared/versusAttack.json and shared/botWeights.json
│   ├── selfPlay.ts / versusMatch.ts  # Headless drivers (tests, `npm run bot:selfplay`)
│   └── …                    # types, protocol, gameSnapshot, loadWasm, url
├── replay/
│   ├── frameStepper.ts      # FrameStepper: THE rules step (press masks + advance) for every driver
│   ├── simulator.ts         # GameSimulator: headless FrameStepper for replay / fixtures / self-play
│   ├── recorder.ts          # ReplayRecorder: the stepper's input sink ([u16 delta][u8 mask] stream)
│   ├── playback.ts          # ReplayPlayback: scrub = reset + tick N
│   └── format.ts / actions.ts / boardHash.ts  # .ttr format, REPLAY_ACTION masks, FNV-1a hashes
├── view/
│   ├── IView.ts             # Shared view contract (all renderers)
│   ├── createView.ts        # Factory + dynamic cpp import (disposes a WebGPU view whose boot failed)
│   ├── canvasSizing.ts      # CanvasSizer: the one resize policy for all three renderers (see Canvas sizing)
│   ├── lostOverlay.ts       # The shared "GPU lost" banner (WebGPU device loss, WebGL2 context loss)
│   ├── renderContext.ts     # window events a renderer fires on context loss / restore (see GPU context loss)
│   └── rendererPreference.ts
├── viewCpp/
│   ├── EmscriptenView.ts    # C++ renderer IView adapter (opt-in)
│   └── CppRendererLoader.ts # Loads public/cpp/tetris_renderer.*
├── viewWebGL2/              # WebGL2 renderer (auto fallback when no adapter; glBloom.ts = bloom pass; contextAttributes.ts = pinned context attributes; contextLoss.ts = webglcontextlost/restored wiring)
├── dev/
│   ├── maskLabGate.ts       # Tiny always-loaded gate for ?masklab (imports nothing)
│   ├── textureMaskLab.ts    # Mask/material authoring UI — lazy chunk, loaded only under ?masklab
│   ├── textureMaskLabUi.ts  # Its static CSS/HTML strings
│   ├── materialDebugHotkey.ts # Shift+M material inspector
│   └── extremeCamera.ts     # Plain M: oblique debug camera (flag cached, persisted in localStorage)
└── webgpu/                  # WebGPU rendering subsystem
    ├── shaders/             # WGSL shader modules (split by purpose)
    │   ├── index.ts         # Re-exports all shader functions
    │   ├── postProcess.ts   # Post-processing (lens distortion, shockwave, bloom, glitch)
    │   ├── particle.ts      # Particle vertex/fragment shaders
    │   ├── grid.ts          # Tetris grid block renderer
    │   ├── background.ts    # Procedural/video background shaders
    │   ├── block/           # Block shader TS wrappers (blockShader.ts composes the WGSL; uniforms.ts = CPU offsets)
    │   └── wgsl/block/      # Block WGSL source (see File Size Guidelines)
    ├── shaders.ts           # Barrel re-export (kept for import compatibility)
    ├── gpuContext.ts        # Adapter/device acquisition + acquire diagnostics
    ├── uniformBlock.ts      # UniformBlock: byte layout DERIVED from the WGSL (webgpu-utils); named typed views; one upload
    ├── sceneUniforms.ts     # Scene (grid+particle), background, particle-compute and Fresnel blocks (derived from their WGSL)
    ├── blockInstances.ts    # Board / ghost / trail / squash / border -> per-instance records (shared/blockInstanceLayout.json)
    ├── passes/boardPass.ts  # BoardPass: owns the block pipeline, layouts, instance buffers; two draws per frame
    ├── viewLifecycle.ts     # releaseViewGpuResources (device-loss re-init) / disposeViewGpu (View.dispose)
    ├── particles/upload.ts  # Staged particle emits -> one writeBuffer per contiguous slot run
    ├── pipelineChecked.ts   # create{Render,Compute}PipelineChecked: async creation that REJECTS (GpuPipelineError) on a bad shader
    ├── offscreenPresent.ts  # ?present=offscreen: last pass renders to a plain texture (E2E on SwiftShader, which cannot back a canvas)
    ├── gpuPassTimers.ts     # timestampWrites pass timers (regions: particleCompute, dissolveCompute, mainPass, postProcess, bloom)
    ├── presentation.ts      # Canvas configure(): format / colour space / tone mapping / usage; ?hdr, ?capture
    ├── gpuLimits.ts         # Which limits are requested (derived from what is allocated) + probe report
    ├── renderResolution.ts  # Backing-store size policy (DPR cap, pixel budget, texture limit) + frame-time governor
    ├── frameCapture.ts      # ?capture: canvas texture → PNG readback
    ├── bootProbe.ts         # window.webgpuProbe (see docs/webgpu-boot-probe.md)
    ├── fatalBootOverlay.ts  # Blocking overlay on a failed WebGPU boot probe
    ├── viewGameEvents.ts    # Event → visual effect handlers
    ├── backdropCapture.ts   # Scene backdrop blit sampled by glass refraction
    ├── glassRefraction.ts   # Quality/adaptive gating for backdrop refraction
    ├── compute.ts           # GPU compute shaders for particle physics
    ├── gpuChores/           # Post/juice compute helpers (see docs/gpu-chores.md)
    │   ├── runner.ts        # Adopts the active renderer's device; encodes jobs
    │   ├── shaders.ts       # luma_histogram (8,8), downsample_2d (8,8), compact_indices (64)
    │   ├── lumaStats.ts     # Histogram → bloom threshold math (pure)
    │   ├── autoBloom.ts     # Measured stats → BloomSystem params (smoothed)
    │   ├── compact.ts       # Spawn-flag build + CPU compaction rung
    │   ├── policy.ts        # `?no_gpu_compute` kill switch, WebGPU → CPU order
    │   ├── deviceRegistry.ts# One live GPU device per session
    │   └── breadcrumbs.ts   # `window.__tetrisGpuChores` trail
    ├── particles.ts         # Particle system (GPU-driven)
    ├── effects.ts           # Effect parameter wrappers (shockwave, glitch)
    ├── geometry.ts          # 3D mesh data (cube, quad, grid)
    ├── blockMaterial.ts     # Authored material contract (block-material.json)
    ├── blockMaterialMaps.ts # Pure bakers: packed normal/roughness/metallic + metrics
    ├── blockMaterialCanvas.ts # Browser glue for the bakers
    ├── blockMaskBake.ts     # Pure metal/glass mask bake (canvas-free)
    ├── blockTileCpu.ts      # Canvas-free tile extraction (for CPU contract tests)
    ├── ktx2.ts              # Optional BC7/KTX2 albedo upgrade (PNG stays canonical)
    ├── materialModifiers.ts # Variant deltas on the authored material
    ├── themes.ts            # Color palette definitions
    ├── debug_shaders.ts     # Debug visualization shaders
    └── renderMetrics.ts     # Render coordinate constants
assembly/
├── index.ts                 # AssemblyScript collision detection (compiled to WASM) + re-exports bot/api
├── bot/                     # CPU opponent: bitboard move generator, evaluator, beam search (docs/BOT.md)
│   ├── layout.ts            # Fixed memory map above the boards (no heap, no static data)
│   ├── shapes.ts            # Piece geometry, SRS kicks, collision, T-spin class (bit-exact port of the TS rules)
│   ├── moves.ts             # BFS over reachable lock states + shortest input paths
│   ├── eval.ts              # Board features, attack rows, scoring points
│   ├── search.ts            # Resumable beam search over hold + next queue
│   ├── api.ts               # Flat export surface used by src/bot/BotCore.ts
│   └── generated.ts         # GENERATED from shared/*.json by scripts/generate-bot-constants.mjs
└── tsconfig.json
cpp/                         # Emscripten C++ renderer (opt-in, parallel to assembly/)
├── build.config.json        # Single source of truth: sources, flags, exports, port flags, size budget
├── CMakeLists.txt           # Second front end for build.config.json + TETRIS_CPP_NATIVE_TESTS host build
├── tests/                   # Host-side doctest suite for the pure headers (npm run cpp:test:native)
├── src/renderer.cpp         # exported C API (init/resize/render/capture)
├── src/gpu_renderer.cpp     # facade: owns the renderer state, sequences the modules below
├── src/gpu/                 # context (device+surface), resources, pipelines, frame passes + readback — wgpu:: RAII
├── src/instance_builder.h, uniform_packing.h, surface_selector.h, block_sampler.h   # pure, doctest-covered
├── src/playfield_draw.cpp
├── src/shaders/             # block/authoredBlock.wgsl, postprocess/postprocess.wgsl
└── README.md
shared/                      # blockMaterialSchema.json, authoredBlockUniforms.json, cppParityVectors.json (TS + C++ contract);
                             # versusAttack.json, botWeights.json, botDataSchema.json (TS + AssemblyScript contract)                # emsdk setup, build commands, test matrix
index.ts                     # App entry point (UI creation, wiring)
index.html                   # HTML bootstrap
```

The application HUD template and its typed canvas/drawer references live in `src/ui/appUI.ts`;
`index.ts` owns game/controller wiring. The HUD keeps primary actions visible and puts the
secondary display and music controls in a keyboard-accessible settings drawer. Opening it pauses
and closing it resumes an active single-player game; it is unavailable in active versus games.
The pause menu still owns graphics quality, accessibility and detailed audio settings. The
single-player next canvas is 120×200 intrinsically and scales proportionally. On narrow screens
the render canvas is visually scaled and the HUD reflows above and below it; the separate video
backdrop is not scaled with it. `tests/e2e/layout.spec.ts` checks the HUD and drawer at 1280×720,
1920×1080 and 390×844.

## Architecture

### MVC Pattern
- **Model**: `Game` class manages playfield, pieces, scoring, lock delay, T-spin detection
- **View**: `createView()` selects WebGPU (TS), WebGL2, or Emscripten C++ (`EmscriptenView`); each implements `IView`
- **Controller**: `controller.ts` (+ `controller/`, `input/`) handles input polling, game loop, and synchronization

### C++ Renderer (opt-in)
- **Decision (recorded, #448 follows it): a different job, not a second TS look.** The C++ renderer draws only the
  instanced blocks (shared block shader, shared camera) on a transparent canvas. It has no board frame, grid, backdrop,
  bloom, particles or glass post stack, and no HUD alignment work; measured, ~92% of pixels differ from the TS frame
  (`tests/e2e/visual.spec.ts` keeps that as a ceiling that may only go down). We are **not** chasing TS parity: that is a
  second implementation of the whole look for no player-visible gain. #448 must not mean "reach parity". C++ earns its
  place only where TS and AssemblyScript cannot go: a **headless/native renderer** (replay thumbnails and video, a
  desktop build). The GPU code is plain `webgpu_cpp.h` for that reason: everything except `gpu/context.cpp` (the
  Emscripten surface and `EM_JS`) is portable to Dawn. Until a native target exists, the browser path stays an
  opt-in smoke test of the shared shader and the offscreen readback, nothing more. If no native consumer lands, retire it.
- **Language boundaries:** TypeScript owns rules, UI and orchestration; AssemblyScript owns hot deterministic kernels
  (collision, bot search); C++ must do something those two cannot.
- **Hard rules learned the hard way** (enforced by `tests/cpp-source-rules.test.ts`): the surface wants a CSS selector
  (`#canvaswebgpu`) while JS lookups want the bare id; descriptors are `wgpu::` structs or start from `WGPU_*_INIT`
  (never `= {}`, which zeroes sampleCount/maxAnisotropy); never call `wgpuSurfacePresent` (emdawnwebgpu aborts; a canvas
  presents implicitly); artifacts load from Vite's `base` (`cppAssetUrl`), never probed paths.
- **Validation:** `CppRendererLoader` runs `init_renderer`, every texture upload and the first frame inside validation +
  internal error scopes (`src/viewCpp/gpuErrorScope.ts`); any GPU error fails init (`cpp init_renderer: ...`).
- **Offscreen/test present:** `?present=offscreen` renders the last pass into an owned texture; `view.captureFrame()` reads it
  back. The canvas swap-chain path itself is only verifiable on real hardware (SwiftShader drops the device on the first
  `getCurrentTexture()`).
- **Switch:** `?renderer=webgpu-cpp` or `localStorage.tetris_renderer=webgpu-cpp`
- **Build:** `npm run cpp:release` (requires [emsdk](https://emscripten.org/) — `source emsdk_env.sh`)
- **Artifacts:** `public/cpp/tetris_renderer.{js,wasm}` + `public/cpp/build-info.json` (all committed; `build/` is scratch and never tracked)
- **On failure:** hard-fails (fatal overlay) if wasm is missing, init fails, or its
  own backend isn't WebGPU — it never falls back to TS WebGPU or WebGL2 as a rescue.
- **Provenance:** `public/cpp/build-info.json` is committed with the wasm (emcc version, port,
  flags, source hash, sha256). `npm run cpp:verify` / `tests/cpp-artifact-provenance.test.ts`
  fail if the sources it hashes changed (cpp/src, shared uniforms/material, shared WGSL, build
  scripts, `.emsdk-version`) without a rebuild — rebuild with the pinned emsdk and commit
  `public/cpp`. A release `cpp:release` exits non-zero if no WebGPU port links
  (`TETRIS_CPP_WEBGPU=none` is the explicit Canvas2D-only opt-in).
- **One build definition:** `cpp/build.config.json` (sources, `-std=c++17 -fno-exceptions
  -fno-rtti`, `-Wall -Wextra -Wpedantic` + `-Werror` under `CI`, link settings, exports,
  WebGPU port flags, wasm budget) is read by `scripts/build-cpp.mjs` **and**
  `cpp/CMakeLists.txt`. Never hand-copy a flag or export into either; `tests/cpp-build-config.test.ts`
  fails if `exports.loader` differs from the `cwrap` names in `CppRendererLoader.ts`.
  Glue is an ES module (`-sEXPORT_ES6=1`) so the loader's `import()` can get the factory.
- **EM_JS bodies are JavaScript:** keep them inside `// clang-format off` / `on`
  (clang-format rewrites `===` as `== =`).
- **Docs:** `cpp/README.md`, `docs/webgpu-boot-probe.md`

### WebGPU boot policy (hard-fail, WebGL2 only when no adapter exists)
- **What:** the active renderer (TS WebGPU *or* cpp, never both) either gets a
  real `GPUDevice` or the boot hard-fails with a blocking overlay. The one
  exception: with the default `auto` preference and **no adapter at all**
  (`navigator.gpu` missing / `requestAdapter()` null), `createView()` uses WebGL2
  (decided by an adapter-only preflight before any WebGPU view is built) and the
  UI badge says "WebGL2 (no WebGPU)". A device failure after an adapter was
  found, and explicit `?renderer=webgpu` / `webgpu-cpp`, never fall back.
  `?renderer=webgl2` remains an explicit opt-in.
- **Adapter retry:** `requestGpuAdapterAndDevice()` (the only `requestAdapter`
  call site) tries `powerPreference` → default adapter → `featureLevel:
  "compatibility"`; the winning rung is `adapterAttempt` on the probe.
- **Probe:** `window.webgpuProbe` (`src/webgpu/bootProbe.ts`) — `{ ok, browser,
  reason, adapter, adapterAttempt, renderer, features, limits, presentation }`, set on every boot attempt, success or failure.
- **Overlay:** `src/webgpu/fatalBootOverlay.ts`.
- **A device is not a renderer:** every pipeline the board needs is built with `createRenderPipelineAsync` /
  `createComputePipelineAsync` (`pipelineChecked.ts`), which reject on a bad shader (the sync API returns an invalid
  pipeline and the board silently draws nothing). A rejection re-records the probe as `ok: false, failedStage:
  'pipeline'` (reason carries the shader's own compile error) and `createView()` shows the overlay (`data-stage="pipeline"`).
  GPU chores and the mip-blit helper stay on the sync API on purpose: they have their own fallback and are not fatal.
- **Docs:** `docs/webgpu-boot-probe.md`

### Frame failure policy (presentation never owns the rules)
- `controller/gameLoop.ts` draws each frame **once**, in **seconds**, **after** the rules step (hit-stop frames draw too).
  It used to draw twice per frame (once with `dt` in milliseconds) and a throwing first render ended the whole loop, so
  nothing ever advanced.
- A frame that throws is reported once per streak and the loop continues (the rules already ran). After
  `MAX_CONSECUTIVE_PRESENTATION_FAILURES` (30, half a second) in a row the match stops behind the blocking overlay
  (`data-stage="runtime"`): a player must not keep playing a board nobody can see.

### Canvas presentation (what we ask the context for)
- **Default (SDR):** `configure({ device, format: getPreferredCanvasFormat(), alphaMode: 'premultiplied', viewFormats: [] })`
  — exactly as before `presentation.ts` existed. The bloom composite ACES-tone-maps into it. Nothing
  below changes this path.
- **HDR output (opt-in):** Settings → "HDR (if supported)" (`GameSettings.hdrOutput`, reload on change)
  or `?hdr=0|1` (URL wins). `rgba16float` + `colorSpace: 'display-p3'` + `toneMapping: { mode: 'extended' }`.
  Capability, not user agent: the display must report `(dynamic-range: high)` (`?hdr=1` skips this — "try
  anyway") **and** `getConfiguration()` must read `extended` back, because WebIDL silently drops a
  dictionary member a browser doesn't know. Anything else reconfigures SDR and records why in
  `window.webgpuProbe.presentation.hdrStatus`.
- **Where the tone map lives:** the bloom composite (`bloomShaders.ts#createCompositeShader`), not `postProcess`.
  `{ hdr: false }` is byte-identical to the pre-HDR shader (sha256-pinned by `tests/bloom-composite-hdr.test.ts`);
  `{ hdr: true }` keeps ACES for the SDR range, passes energy past SDR white through a soft shoulder up to
  `DEFAULT_HDR_PEAK` (1.4 encoded ≈ 2.2× SDR white), and re-expresses the result in Display P3 primaries.
  The helpers are `wgsl/postprocess/hdrOutput.wgsl`, binding-free and shared verbatim with the C++ post pass.
  HDR output forces the composite path (`PostProcessor`), since nothing else owns the tone map.
- **Offscreen (tests only):** `?present=offscreen` renders the last pass into a plain texture instead of the canvas
  swap chain (`offscreenPresent.ts`; `view.presentTexture()`), and `view.captureFrame()` reads it. Headless SwiftShader
  cannot back a WebGPU canvas, so the E2E suite uses it for the TS renderer; the canvas stays blank. Never default.
- **Canvas sizing** (`view/canvasSizing.ts`): every renderer (WebGPU, WebGL2, C++) sizes through one `CanvasSizer`:
  CSS size from the window, device pixels from a ResizeObserver on `device-pixel-content-box` (exact backing size,
  and DPR-only changes such as a monitor move re-size too), `window.devicePixelRatio` where that box is unsupported.
  Listeners are named and removed by `dispose()`. The backing size always goes through `resolveBackingSize`.
- **Resize** reuses `view.presentation.configuration` so acquisition and resize cannot drift; `?capture` adds `COPY_SRC`
  to it, and the C++ renderer receives the HDR choice as module options (see `cpp/README.md`).
- **Features and limits:** `DESIRED_OPTIONAL_FEATURES` lists only features something reads
  (`tests/gpu-limits.test.ts` greps for each). Required limits are the compute floor plus `maxBindGroups: 2`
  (the block shader splits its bindings by update rate: `@group(0)` frame, `@group(1)` material; every other shader
  binds `@group(0)` only — grep-tested: highest declared group + 1 == `maxBindGroups`); `maxTextureDimension2D` is raised only if the
  render-resolution policy could need more than 8192 on this screen. The probe reports requested / adapter / granted.
- **Render resolution:** `renderResolution.ts` caps the backing store (DPR ≤ 2, per-quality pixel budget, device
  `maxTextureDimension2D`) for both the WebGPU and WebGL2 views, and a slow frame-time governor
  (`resolutionFactor`, 5 quantised steps, only above 1.5 MP, only with adaptive quality on and unlocked) sits behind
  `adaptiveQuality.ts`. Screens that fit the budget get exactly what they got before.
- **WebGL2 context attributes** are pinned in `viewWebGL2/contextAttributes.ts` (no MSAA, `powerPreference` from the
  same `resolvePowerPreference()`, `desynchronized`, `preserveDrawingBuffer: false`).

### GPU chores (post/juice helpers)
- **What:** luminance histogram, 2D downsample and index compaction for bloom and
  line-clear juice — never board state, collision or gravity.
- **Device:** chores *adopt* the active renderer's device (TS WebGPU **or** the
  C++ renderer, never both); they never request one. `gpuChores/deviceRegistry.ts`
  keeps a session to a single live device.
- **Backends:** WebGPU compute → CPU overlay FX. No WebGL2 rung; without WebGPU
  the board plays and the juice degrades.
- **Kill switch:** `?no_gpu_compute` (or `localStorage.tetris_no_gpu_compute`);
  breadcrumbs at `__tetrisGpuChores.breadcrumbs()` / `.status()`.
- **Bloom:** the measured threshold never drops below the static baseline, so
  auto-bloom can only bloom less than the hand-tuned look (#265 guard).
- **Docs:** `docs/gpu-chores.md`

### Authored block material (the visual contract)
The go.1ink.us look is **data**, not shader constants:
- `public/block-material.json` — glass curve, gold grade, roughness band, normal
  strength, map paths, contract thresholds. Validated against
  `shared/blockMaterialSchema.json` by both the runtime loader and `prebuild`.
- `public/block.png` is the authoring atlas. Prebuild crops the live tile to
  `public/block-tile.webp`; Vite omits the authoring atlas from `dist/`.
- Packed material map: one RGBA texture, `R/G` = tangent normal, `B` = roughness,
  `A` = metallic. Baked from the extracted tile by `blockMaterialMaps.ts`; bound at
  `@binding(13)` in TS and C++, `u_blockMaterialMap` in WebGL2.
- `AuthoredMaterialParams` (`@binding(14)`; folded into binding 0 on the C++ path)
  carries the contract to the GPU.
- Shared WGSL: `authoredMaterial.wgsl` (TBN, normal mapping, roughness, gold grade) and
  `authoredGlass.wgsl` (glass albedo, opacity curve, direct lighting) are composed
  verbatim by TS and C++; WebGL2 hand-ports them and `tests/block-material-parity.test.ts`
  pins the port against the WGSL source.
- **A new brick is a PNG + JSON, never a shader edit.** See
  `docs/block-material-contract.md`.

### Data Flow
```
Keyboard / Gamepad / Touch → InputSource → Controller (held set, DAS/ARR/SOCD) → FrameStepper.press(mask) ─┐ (recorded)
rAF → accumulate dt → per SIM_TICK_MS: input phase → FrameStepper.advance()
    (gravity → Game.update lock delay + sync line clear → tickMode)
    → View.render() on the real dt → Event callbacks → Visual effects + Audio
```

`src/input/inputDisplay.ts` provides an optional, initially hidden, passive held-input overlay,
independent of controllers. Construct `new InputDisplay(container, playerCount)` (1 or 2,
default 1), then call `setHeldActions(player, actions)` with a complete iterable of replay
action names for player 1 or 2. `show()` / `hide()` retain the snapshots; `clear()` clears
all players without changing visibility; `dispose()` removes the overlay. The container
should provide the desired positioning context. The overlay never captures pointer input
and does not announce frequent input changes as a live region. The single-player and local
versus controllers update it with held actions during gameplay.

Standard-mapped gamepads are sampled once per rules tick in single-player and local versus.
Keyboard, touch and gamepad adapters implement `InputSource` (`src/input/inputSource.ts`):
they emit logical press/release, held-sync or gesture transitions to the controllers. DOM
events are consumed immediately; the gamepad adapter consumes the shared once-per-tick sample.
The first two connected devices occupy stable P1/P2 slots until disconnected (P2 is ignored
against the CPU). D-pad/left stick move, D-pad up hard drops, A/B rotate, shoulders hold,
and Start pauses; the stick deadzone is 0.5. Inputs use the same action and replay paths as
keyboard input. While gameplay is stopped, a separate menu loop shares the device state:
D-pad/stick navigates, A confirms, B/Start closes/resumes, and left/right adjust sliders or
selects. Held directions resume repeating after the menu; held action buttons must be released
before firing in gameplay. Online-versus gameplay is keyboard-only.

Keyboard bindings and per-player DAS, ARR, soft-drop factor and DAS-cut settings are persisted
in version 2 game settings. Live input applies these settings before emitting logical actions;
replay playback consumes the recorded actions without applying handling again.
### Input layer

- **One seam:** every device is an `InputSource` (`input/inputSource.ts`) that turns itself into the logical `Action`s the replay
  stream records and reports `ActionEvent`s (`down` / `up` / one-shot `pulse`) to an `InputSink` (`Controller`, `VersusController`,
  `OnlineVersusController`). Key codes, stick deadzones and "which pad is which player" end at that line; the sink applies actions
  through `FrameStepper.press()` exactly as before.
- **Held state** is `HeldActions`, keyed by the physical control (`kb:KeyA`, `gp0:stickLeft`), so an action stays held while any control
  bound to it is (D-pad + stick, two keys) and `isHeld` is O(1). `DasArr` (`input/dasArr.ts`, one per board) reads it once per tick.
- **Handling never reaches the rules.** DAS / ARR / soft-drop factor / DAS cut delay (`input/handling.ts`, presets, per-player) decide
  *when the controller presses*; the recording is the presses. `src/replay/` must not import `src/input/` (ratchet in
  `tests/input-handling-replay.test.ts`, which also records the same script under five handlings, replays each and replays them all
  again under every other handling: one final board hash per recording). ARR 0 slides to the wall in one tick (several recorded
  presses in one frame); the online lockstep ORs one mask per frame, so it asks `DasArr` for one move per tick.
- **Gamepad:** `GamepadSource.poll()` samples `navigator.getGamepads()` once per sim tick (the controller calls every source's `poll()`
  in `handleInput`) and diffs against the last sample. Standard mapping only, radial stick deadzone with hysteresis, one direction per
  flick, stick-up maps to no action in play (menus only). Seats (`PadAssigner`): solo = every pad is player 1; Local 2P = a pad claims a
  seat on its first press (remembered per `Gamepad.id`), a third pad is ignored, an unplugged pad frees its seat and pauses the match.
  `releaseAll()` (pause / resume / new run) re-snapshots the pads, so a button still down from the menu press that resumed play is not
  a fresh press. Rumble is `vibrationActuator.playEffect('dual-rumble')` on hard drops / line clears, off in Settings → Input.
- **Rebinding:** `GameSettings.controls.bindings` is `KeyboardEvent.code` → action per player (≤ 4 keys per action; `Escape`, `Enter`,
  `H`, `M` are the game's). `bindKey` refuses a key bound anywhere else unless asked to replace it; labels come from
  `navigator.keyboard.getLayoutMap()` where it exists. Solo play listens to both players' keys, as it always did.
  The pause-menu controls reference (`ui/controlsReference.ts`) and the HUD's player line are generated from the live bindings.
- **Settings schema:** `GameSettings.version` is 2 (`SETTINGS_VERSION`); `migrateSettings` adds `controls` to a v1 blob and every other
  field is kept. `InputProfile` is the one live copy; it is persisted through `SettingsUIHandle.setControls` (a graphics preset
  change keeps `controls`).
- **Menus:** `input/menuNav.ts` runs a rAF loop only while a pad is connected and only acts while no board is being played (and not on
  the frame the game itself consumed the press): D-pad / stick = focus, left / right adjusts a slider / select / radio group, A clicks,
  B backs out, Start resumes / starts / retries. It drives real focus and `click()`, so keyboard behaviour is untouched. The pause menu's
  MODE / MENU button reveals the header's mode picker + START (the game is already running behind the start screen at load).
- **Stats:** `RunStats.keyPresses` counts logical presses (auto-repeat excluded) → `keysPerPiece` on the end screen next to PPS and finesse faults.
- **Tests:** `input-das-arr`, `input-bindings`, `input-gamepad`, `input-keyboard-source`, `input-settings`, `input-ui-models`,
  `input-handling-replay`, and `tests/e2e/input.spec.ts` (fake pads through `navigator.getGamepads`: gamepad-only Marathon incl. menus /
  top-out / retry, Local 2P with two pads, hot-plug, rebinding + sliders surviving a reload).

### Sim clock (one match = one frame sequence)
- **One step:** `src/replay/frameStepper.ts` `FrameStepper` is the only rules step and holds the only
  gravity integrator. A frame is any number of `press(mask)` calls, then one `advance()` (gravity,
  `Game.update(SIM_TICK_MS)`, `tickMode`). Live play (`controller/gameLoop.ts`), `GameSimulator` /
  `ReplayPlayback`, `VersusLockstepSim`, local `VersusController` and the headless `VersusBotMatch` all use it.
- **Live loop:** rendering, hit-stop and particles follow the real (clamped) rAF `dt`; the rules consume
  accumulated time in `SIM_TICK_MS` (1000/60) quanta, at most `MAX_CATCHUP_TICKS` per frame. Hit-stop and
  pause freeze the accumulator, so they pause the match instead of changing it; pause no longer resets gravity.
- **Inputs:** every live board mutation goes through `Controller.press()` → `stepper.press()`, which also
  feeds `ReplayRecorder` (the stepper's `sink`). A keydown between two rAFs is identical to a press at the
  start of the next tick, because no rules run in between. DAS/ARR and the input buffer sample once per tick.
- **Replay stream:** unchanged `[u16 delta][u8 mask]` (v1). Presses in one frame are OR-ed while that keeps
  `applyActionMask` order; otherwise extra delta-0 entries for the same frame keep them ordered
  (`inputEventsToFrames`). Old files still load (best-effort: they were recorded on the variable-dt clock).
- **Rules version:** new replay JSON and share codes use format v2 and carry `rules` (1 = historical skipped SRS kick tests,
  2 = all five SRS tests in order). Format v1 without rules means 1; missing rules in v2 and unknown values are rejected. The fifth test has
  index 4 and promotes a T-spin mini. New seeded cheese runs use an independent seeded hole RNG and
  record `cheeseRows`; v1 cheese recordings did not record their random holes and load marked
  `nonDeterministic: true` because their original boards cannot be recovered.
  MatchStart appends an optional rules byte; old messages mean 1. New hosts send 2, but older clients
  ignore trailing bytes, so mixed-version online games can desync until capability negotiation is added.
- **Sync only:** the step is CPU/WASM; `Game.hardDrop()` completes lock, clear, score and spawn before it
  returns. `Game.updateAsync` / `hardDropAsync` (GPU line detect) are no longer on the rules path.
- **Determinism tests:** `tests/sim-clock.test.ts` (live loop with uneven deltas vs `GameSimulator` vs the
  recorded `.ttr` vs `VersusLockstepSim` board 0, and a ratchet that only one gravity integrator exists).

### Pause-aware time (and what must not use it)
- **Rules time is already pause-proof.** `Game.modeElapsedMs` (what the HUD clock, leaderboards and run stats read) only
  advances inside `Game.update(SIM_TICK_MS)`, and pause stops the loop and clears the accumulator, so wall-clock seconds
  spent paused cannot reach it. At most one partial tick (< 16.7 ms) is dropped at a resume, in the player's favour.
- **`GameClock`** (`game/systems/game-clock.ts`) is the same guarantee for everything else that wants "gameplay time":
  `now()`, `elapsedSince(t)`, `advance(dtMs)`. `controller/gameLoop.ts` advances it by `SIM_TICK_MS` per rules tick (not in
  pause, not in hit-stop). It is **monotonic and never reset**, so a stored "last fired at" stays valid across restarts.
  The controller owns it (`Controller.clock`); `index.ts` passes the same instance to the subliminal flash cooldown.
- **Do not put everything on it.** A DOM overlay or audio cue that must *finish on screen* (a subliminal flash, floating text,
  the reverse-video `setTimeout`) keeps a wall-clock timer: on the gameplay clock it would freeze mid-flash behind the pause
  menu. Visual effect time follows the render `dt` instead (`LineClearAnimator.update(dt)`), which also stops while paused.
- **Lint:** `no-restricted-properties` forbids `Date.now()` in `src/game*`, `controller*`, `replay/`, `effects/`, `versus/`,
  `bot/`. A genuine wall-clock need (a persisted date) keeps `Date.now()` with an `eslint-disable-next-line ... -- reason`.
  Network code and the render directories are deliberately outside the rule.
- **Tests:** `tests/game-clock.test.ts` (a 5 s pause adds nothing; cooldown and line-clear effect ignore wall time) and
  `tests/e2e/pause-clock.spec.ts` (the real pause key, 3 s paused, clock unchanged).

### Frame-rate independence (visual constants)
- `x *= 0.95` or `x += (t - x) * 0.2` once per rendered frame runs 2.4x faster at 144 Hz than at 60 Hz. For visuals that follow
  the render `dt`, use `utils/frameRate.ts`: `frameDecay(f, dt)`, `frameLerp(k, dt)`, `frameScale(dt)` keep the constant's
  meaning ("per 1/60 s") and raise it to the frames `dt` spans: identical at 60 Hz, same curve in seconds elsewhere.
- Converted: the jellyfish system (`jellyfishParticles.update`) and the video background (`reactiveVideo.animate`: filter
  decays, playback-rate easing, slow-motion timer, reverse seek). The camera itself is already `dt`/wall-time based
  (`updateCameraAndUniforms`: `1 / (1 + dt * 10)` shake smoothing, sinusoids on wall time); there is no player-driven orbit or zoom.
- **Known residual:** `VisualEffects.getShakeOffset()` draws fresh white noise on every call, so shake *frequency* follows the
  frame rate (its amplitude is smoothed by a `dt` filter). Fixing it changes the 60 Hz look, so it is left as is.
- Rules never need this: they run in fixed ticks. **Tests:** `tests/frame-rate.test.ts` (helpers; jellyfish and the real
  `ReactiveVideoBackground.animate()` at 30 / 60 / 144 Hz).

### GPU context loss
- **WebGPU:** `device.lost` recovery re-initialises in place behind the device-lost overlay (`webgpu/gpuContext.ts`).
- **WebGL2** (the only WebGL context in the app): `viewWebGL2/contextLoss.ts` listens for `webglcontextlost` (always
  `preventDefault()`, or the browser never restores) and `webglcontextrestored`. On loss the view stops drawing, shows the shared
  overlay (`view/lostOverlay.ts`), sets `IView.renderContextLost` and fires `tetris-render-context-lost` on `window`;
  `index.ts` pauses the active controller. Controllers refuse `resume()` / `play()` while it is set, so nobody plays a board
  nobody can see. On restore the view rebuilds everything built from the context (block renderer, textures, bloom; the `gl`
  object survives, its resources do not), removes the overlay and fires `tetris-render-context-restored`. The match stays
  **paused** and the pause menu is up: the player resumes when ready. A second loss during the rebuild discards the stale
  rebuild (epoch counter); a rebuild that throws leaves the overlay up with a reload message. `dispose()` aborts the
  listeners *before* its deliberate `loseContext()`, so tearing a view down never looks like a loss.
- There is no run persistence, so "reload and resume the same run" is not offered: a reload starts a new game.
- **Tests:** `tests/webgl2-context-loss.test.ts` (listener contract) and `tests/e2e/context-loss.spec.ts` (two real
  `WEBGL_lose_context` cycles: overlay, paused, clock frozen, resume refused, rebuilt renderer reads back drawn pixels, playable).

### Listener lifetimes (audit)
At audit time: 118 `addEventListener` call sites in 23 files (`src/` + `index.ts`) against 14 `removeEventListener` (the issue's
~159 / 8 counts a looser pattern). Almost all are
**app-lifetime**: registered once at boot on DOM or `document`/`window` that lives as long as the page (`index.ts`, settings
and HUD UIs, PWA, a11y, replay panel, online-versus overlay, the lazy mask lab, touch controls). Those need no teardown.
The audit looked for listeners attached to something created *repeatedly*:
- `VersusController` / `OnlineVersusController`: bound handlers with symmetric removal, and they are created once and reused. OK.
- Game-over buttons (`viewGameEvents.renderEndScreen`): fresh DOM per game over, so listeners die with the nodes. OK.
- **Fixed:** `Controller.destroy()` removed 2 of its 4 document/window listeners (keydown/keyup stayed). **Fixed:** no view's
  `dispose()` stopped its `ReactiveVideoBackground` (a self-scheduling rAF loop, 5 listeners per video, 3 DOM nodes) or, on
  WebGPU, `ChaosModeController`'s `document` keydown. Both now own an `AbortController` and `dispose()` it.
- **Convention:** one `AbortController` per scope, pass `{ signal }` to every `addEventListener`, abort in `dispose()` /
  `destroy()`. Existing correct add/remove pairs (versus controllers, `CanvasSizer`) were left alone.
- **Noticed, not changed:** the game-over overlay is created in an 800 ms `setTimeout` that nothing cancels, so restarting
  within 800 ms of a loss can still raise it over the new game.
- **Tests:** `tests/listener-lifetime.test.ts` (listener / rAF / DOM counts after `dispose()`), `tests/e2e/listener-lifetime.spec.ts`.

### Playfield Storage
- 1D `Int8Array` of 200 cells (10 columns × 20 rows) per board; Y-down (`y = 0` is the top)
- Shared with WASM via direct memory access for fast collision detection
- Single-player uses board 0; local versus uses board 0 (P1) and board 1 (P2)

### TypeScript / WASM hybrid (collision)
- **AssemblyScript core:** `assembly/index.ts` exports board-indexed collision, line-clear and hard-drop kernels that read/write shared linear memory.
- **Memory layout (480 bytes of one 64 KiB page):** board 0 playfield 0–199 · board 1 playfield 200–399 · board 0 scratch (row flags + index staging) 400–439 · board 1 scratch 440–479.
- **Bridge:** `src/wasm/WasmCore.ts` creates the `WebAssembly.Memory`, loads `release.wasm`, exposes `getPlayfieldView(boardId)` / `playfieldView` (board 0).
- **Fallback:** if WASM fails to load, each `Game` falls back to the JS collision path. Tests assert the WASM path is the active one.
- The C++ renderer is rendering-only; it never touches game logic or collision.

### CPU opponent (placement search in WASM)
- **What:** a pure, headless bot — move generator → evaluator → resumable beam search over hold + the visible next queue — in `assembly/bot/`, wrapped by `src/bot/`. It plays `vs CPU` (`?mode=versus-cpu[&cpu=easy|normal|hard|expert]`), powers the **H** hint overlay, and drives headless self-play. Full design, memory map and tuning loop: `docs/BOT.md`.
- **One wasm, two memories:** it lives in `release.wasm` (same module as collision) but a `BotCore` always instantiates its **own** 1-page memory, so it runs on the main thread, in a module Worker, and never touches the shared board memory. The module has **no static data** (AssemblyScript would place it over the boards); every table is built by `botInit()`. `tests/bot-wasm-core.test.ts` proves instantiation writes nothing.
- **Same current rules as the game, pinned by tests:** the SRS kick tables, T-spin classifier and lock/rotation reachability are a bit-exact port; `tests/bot-parity.test.ts` and `shared/srsVectors.json` exercise both implementations. The bot targets current rules only; legacy replay playback replays inputs without a bot.
- **Speaks the replay mask language:** `BotPlayer.nextMask()` returns the same `REPLAY_ACTION` bitmask a keyboard produces (one action per 60 Hz tick), so bot games record/replay like human ones and plug into `GameSimulator.tick(mask)`.
- **Shared data, never copied:** `shared/versusAttack.json` is the garbage table (`src/versus/garbage.ts` reads it; AssemblyScript reads it through `assembly/bot/generated.ts`), `shared/botWeights.json` the evaluator weights, `shared/botDataSchema.json` their schema. `npm run bot:generate` writes the generated file; CI fails if it is stale.
- **Hints taint the run:** using **H** sets `Game.assistUsed`, which keeps the run off the leaderboards.

### Render Pipeline
1. Background layer (video or procedural shader)
2. Frosted glass backboard
3. Backdrop capture — blit the scene so far into a fixed-size texture (`webgpu/backdropCapture.ts`) so the glass path can refract it in screen space; blocks cannot sample the target they render into
4. Grid lines, then the board pass (`webgpu/passes/boardPass.ts`): every block — border, locked cells, active piece,
   ghost, garbage telegraph, trails, lock squash, both versus boards — is one instance in a vertex buffer
   (`stepMode: 'instance'`), drawn in **two** calls (border, boards) however full the board is. Per-instance record =
   `shared/blockInstanceLayout.json` (position, colour, scale; the C++ `BlockInstance` is its prefix). Bind groups are
   built once: `@group(0)` frame (view-projection, fragment uniforms, dissolve, Fresnel, backdrop), `@group(1)` material.
5. Particle system (GPU compute + render)
6. Luma chore — `downsample_2d` + `luma_histogram` over the composited frame, feeding the bloom threshold (`webgpu/gpuChores/`)
7. Post-processing (bloom, lens distortion, shockwave, chromatic aberration, glitch)

## Key Game Mechanics

| Feature | Details |
|---------|---------|
| Rotation | SRS (Standard Rotation System) with wall kicks |
| DAS / ARR | Defaults 100 ms / 0 ms (slide); configurable per player (presets, Settings → Input) |
| Lock delay | Extended placement with up to 15 resets (coyote time) |
| Input buffer | 50ms window for failed actions |
| SOCD | Last-input-priority cleaning |
| Scoring | Single/Double/Triple/Tetris + T-Spin + Combo + B2B + All-Clear |

## Development Commands

```bash
npm run dev              # Start dev server (Vite)
npm run build            # Production build (Vite only)
npm run build:all        # AS WASM + cpp + Vite
npm run build:desktop    # Vite build with VITE_BASE=./ (Tauri shell; see Build base path)
npm run test             # Check key dependencies, rebuild AS WASM, then run Vitest
npm run typecheck        # Check key dependencies, then tsc -b (src, tests, node/scripts, workers); src + workers with noUncheckedIndexedAccess
npm run lint             # ESLint (src/tests/workers via typescript-eslint; scripts/ with a Node block)
npm run asbuild:release  # Regenerate assembly/bot/generated.ts, then compile AssemblyScript → public/release.wasm
npm run bot:generate     # Rewrite assembly/bot/generated.ts from shared/*.json (-- --check = fail if stale)
npm run bot:selfplay     # CPU self-play report per difficulty (-- --weights candidate.json to try a weight set)
npm run bot:bench        # Decision-latency benchmark (vitest bench)
npm run cpp:release      # Compile C++ renderer → public/cpp/ (skips if no emcc; fails if no WebGPU port links)
npm run cpp:verify       # Check committed public/cpp artifact vs build-info.json + .emsdk-version (no emcc)
npm run cpp:lint         # clang-format + clang-tidy over cpp/src and cpp/tests (cpp:format fixes in place)
npm run cpp:test:native  # Host doctest suite for the pure C++ headers (cmake; no emsdk)
npm run cpp:size         # wasm/js size report (-- --base origin/main for a delta)
npm run cpp:debug        # Debug Emscripten build
npm run material:validate # Validate public/block-material.json + authored maps
npm run wgsl:validate    # Compile every WGSL module with Tint (Dawn Node, software Vulkan); file:line on error
npm run test:gpu         # WGSL compile, compute parity, uniform layouts, pass timers, checked pipelines, board pass, bloom chain cache (TETRIS_REQUIRE_GPU=1 to forbid skipping)
npm run build && npm run e2e   # Playwright: boot policy, playability, deterministic-frame goldens (UPDATE_GOLDENS=1 to rewrite)
```

If the dependency check reports missing modules, run `npm ci` to restore the locked install.

**Try C++ renderer:** `npm run cpp:release` then open `?renderer=webgpu-cpp`

## File Size Guidelines

- **Keep all files under 1000 lines**
- The block fragment shader is split by stage in `src/webgpu/shaders/wgsl/block/`:
  - `fragmentMain.wgsl` — thin entry point: sample, classify, dispatch
  - `authoredPath.wgsl` — authored gold + crystal composition
  - `fallbackPath.wgsl` — classic + generic PBR
  - `ghost.wgsl` — ghost-piece hologram
  - `blockFx.wgsl` — rim, lock tension, pulses, shadow, dissolve
  - `authoredMaterial.wgsl` / `authoredGlass.wgsl` — shared, binding-free look modules
    (also embedded by the C++ renderer; never add a `@binding` to these)
- Shaders live in `src/webgpu/shaders/` split by category:
  - `postProcess.ts` — Post-processing effects
  - `particle.ts` — Particle shaders
  - `grid.ts` — Grid block renderer
  - `background.ts` — Background shaders
  - `block/blockShader.ts` — Primary 3D block shader (composes `wgsl/block/`)
- Add new shader categories as new files; update `shaders/index.ts` to re-export

## Performance Notes

- Avoid allocating objects in hot paths (game loop runs at 60fps)
- Collision detection runs in WASM when available; JS fallback in `game/collision.ts`
- Particle physics run on GPU via compute shaders in `webgpu/compute.ts`
- Use typed arrays (`Int8Array`, `Float32Array`) for playfield and GPU buffers

## TypeScript configuration

One `tsc -b` checks everything CI cares about — there is no unchecked corner of the repo.

| File | Role |
|------|------|
| `tsconfig.json` | Solution root: `files: []` + `references` to the four projects below |
| `tsconfig.base.json` | Shared options: `strict`, `moduleResolution: "Bundler"`, `noImplicitOverride`, `noUnused*`, `noImplicitReturns`, `isolatedModules` |
| `tsconfig.project.json` | Composite + declaration-only settings; output lives in `node_modules/.cache/tsc/` (nothing is emitted into the tree) |
| `tsconfig.src.json` | `src/`, `index.ts`, with `noUncheckedIndexedAccess` on (the former `tsconfig.index-access.json` ratchet reached the whole app and was folded in; `tsconfig.workers.json` has it too). `tests/` (~195 sites) and `scripts/` (~90) are the remaining candidates |
| `tsconfig.tests.json` | `tests/` (references src + node) |
| `tsconfig.node.json` | `vite.config.ts`, `vitest.config.ts`, and `scripts/**/*.{mjs,cjs}` with `checkJs` (annotate new scripts with JSDoc; `noImplicitAny` is off there for the legacy ones) |
| `tsconfig.workers.json` | `workers/` (Cloudflare globals declared in `workers/cloudflare.d.ts`) |
| `tsconfig.eslint.json` | The single program typed-lint uses |

- **Escape hatches are ratcheted:** `tests/ts-escape-hatches.test.ts` counts `as any` / `@ts-ignore` / `@ts-expect-error` under `src/`. The count may only go down — lower `BASELINE` in the same PR when you remove one; raising it needs a justification in review.
- With the index-access flag on, `arr[i]` is `T | undefined`. In hot grid/typed-array loops where the index is provably in range, a trailing `!` is the accepted idiom (zero runtime cost); anywhere the value can genuinely be absent, handle it.
- **Imports use `.js` extensions** for local files (`import Game from './game.js'`), even when the target is `.ts`.
- ESLint ([`eslint.config.js`](../eslint.config.js)): `no-floating-promises`, `consistent-type-imports`, `no-unused-vars` (underscore ignore) for TS; `@eslint/js` recommended + Node globals for `scripts/`.

## Build base path (`VITE_BASE`)

`vite.config.ts` and `scripts/generate-sw.mjs` both call `resolveBase()` in `scripts/lib/viteBase.mjs`:

| `VITE_BASE` | Production base | Use |
|-------------|-----------------|-----|
| unset | `/tetris-webgpu/` (dev server: `/`) | GitHub Pages / the 1ink mirror |
| `./` | relative | Tauri shell (`npm run build:desktop`), any non-Pages static host |
| `/some/prefix` | `/some/prefix/` | custom path |

A relative base skips the service worker (no stable URL prefix to precache or scope). Browsers refuse
`type="module"` scripts from a bare `file://` origin, so the relative bundle is meant for Tauri's own
protocol or a static server at any prefix. `npm run preview` after a default build serves `/tetris-webgpu/`.

## Conventions

1. **AssemblyScript is a manual build.** Vite does not compile `assembly/`; after editing it run `npm run asbuild:release` (writes `build/release.wasm`, copies it to `public/release.wasm`, which is committed and is what the browser and the tests load). `npm test`'s `pretest` does this for you and fails the run if it fails (`TETRIS_SKIP_ASBUILD=1` skips, loudly).
2. **The C++ renderer build is optional** (needs emsdk): `npm run cpp:release`. It exits 0 only when `emcc` is absent (`TETRIS_CPP_REQUIRE_EMCC=1` — set in CI — makes that an error), and fails when no WebGPU port links (`TETRIS_CPP_WEBGPU=none` is the explicit Canvas2D-only opt-in).
3. **GC avoidance in hot paths.** Pre-allocated arrays/objects in `Game` (`collisionCoordsCache`, `_updateResult`, `_tempPiece`, `_tSpinCorners`…), cached bound methods, one batched uniform write per frame. Don't allocate inside `update()` / `Frame()`.
4. **Coordinates are Y-down** (`y = 0` is the top). SRS kick tables in `game/rotation.ts` are already adapted; don't paste Y-up tables from the wiki.
5. **Uniform layouts are derived from the WGSL, never written down twice.** `webgpu/uniformBlock.ts` (`UniformBlock`, via `webgpu-utils`) reflects the struct, validates the CPU field list against it in both directions at construction, and exposes typed views onto one `ArrayBuffer`: write by NAME (`frag.time[0] = t`), upload once per block per frame (`uploadFrameUniforms`), size the GPU buffer from `block.size`. No byte offsets, no per-field `writeBuffer`, no per-frame allocation. Keep structs boring: scalars in fours, `vec4f` for packed params, `array<vec4f, N>` (never `array<f32, N>` in a uniform), no nested structs, explicit `_pad*` to a 16-byte boundary. Add a member → add it to the block's field list; `tests/uniform-layout-dawn.test.ts` proves on a device that the shader reads what the CPU wrote. The post-process block still has its own packer, verified by the same test. C++ block uniforms are generated from `shared/authoredBlockUniforms.json`. `webgpu-utils` is pinned to the 1.x line on purpose: 2.x references `Float16Array` at import time and would break boot on Chrome < 135.
6. **Canvas transparency:** the WebGPU canvas must use `alphaMode: 'premultiplied'` and the background pass must clear with alpha `0.0`, or the `<video>` portal disappears.
7. **Movement/DAS/ARR runs in the animation-frame loop** (`controller.handleInput`, `input/dasArr.ts`), never in raw `keydown` handlers — it would lose auto-repeat and feel laggy. Handling values come from `InputProfile`, never from `INPUT_CONFIG` (that is only the default).
8. **GPU device lifecycle is centralised** in `webgpu/gpuContext.ts` (`acquireGpuContext`). Don't add ad-hoc `requestAdapter`/`requestDevice` calls; keep new pipeline setup inside `pushGpuErrorScopes`/`popGpuErrorScopes`. On an unexpected `device.lost` it shows a recovery overlay and re-runs `View.preRender()` once, then a permanent overlay plus a `tetris-webgpu-device-lost` window event.
9. **Credentials come from the environment only** (`deploy.py` reads `DEPLOY_TOKEN`); never commit secrets. Verbose logging: `localStorage.setItem('tetris_debug', 'true')`.
10. **Don't commit local/tool state or duplicates.** `.gitignore` covers `build/`, `.idea/`, `.playwright-mcp/`, `*.pid`, `diff.txt`, `*.orig`. `public/block.png` is authoring-only; `public/block-tile.webp` is shipped.

## Common pitfalls

| Symptom | Cause / fix |
|---------|-------------|
| WASM changes not showing | Forgot `npm run asbuild:release` (the dev server serves `public/release.wasm`). |
| Black screen / init failure | Needs WebGPU (Chrome/Edge 113+); see the boot policy above and `window.webgpuProbe`. |
| Tests fail with "Using JS fallback" | `public/release.wasm` missing or corrupt — `npm run asbuild:release`. |
| Laggy / broken auto-repeat | Movement logic was moved into an event handler (convention 7). |
| Lint: `'Date.now' is restricted` | Gameplay time must be pause-aware: use `GameClock` / `Game.modeElapsedMs` (see *Pause-aware time*); for a persisted date, `eslint-disable-next-line no-restricted-properties -- reason`. |
| An effect fades 2.4x faster on a 144 Hz display | A per-frame `x *= k` / lerp on the render path: use `utils/frameRate.ts` (see *Frame-rate independence*). |
| Background video invisible | Opaque clear or wrong `alphaMode` (convention 6). |
| `?renderer=webgpu-cpp` shows the fatal overlay | `public/cpp/tetris_renderer.wasm` missing/stale — `npm run cpp:release` (needs emsdk); there is no rescue by design. |
| cpp edits not visible | Re-run `npm run cpp:release` and hard-refresh. |
| `cpp:verify` / provenance test fails | A hashed input changed without a rebuild — rebuild with the pinned emsdk, commit `public/cpp`. The shared block WGSL (`pbrCore.wgsl`, `authoredMaterial.wgsl`, `authoredGlass.wgsl`) is hashed, so editing it rebuilds the C++ wasm too. |
| Board blank, probe says `ok: true` | A pipeline was invalid and nothing said so. Pipelines on the boot path use `*PipelineChecked` (rejects → probe `failedStage: 'pipeline'` + overlay); check the console for the shader's compile error. |
| `'dpdx' / 'textureSample' must only be called from uniform control flow` | A helper reached through a per-pixel branch calls an implicit-derivative builtin. Take derivatives once at the top of `main` (`surfaceDerivatives`) and pass them down; use `textureSampleLevel` in branches. |
| Whole screen flat 50% grey for ~2 s after a level start | Not a render failure: the post shader inverts by `clamp(warpSurge * 0.5, 0, 0.5)`, `mix(c, 1-c, 0.5)` is always 0.5, and `triggerLevelUp` sets `warpSurge` ≈ 8.5 (decays with τ = 0.66 s). Tests advance `visualEffects.updateEffects(10)` before capturing. |
| E2E: `captureFrame()` never resolves / next test boots for 30 s+ | SwiftShader runs ~1 frame/s; a free-running loop floods the GPU. Drive frames by hand (`captureWebgpuCanvas`) or use `cheapFrames()` (docs/gpu-testing.md). |

## Known hazards

- **WebGPU resource management** (`viewWebGPU.ts` + `webgpu/`): no wrapper engine — `GPUDevice`, buffers, bind groups and pipelines are managed by hand. The `View` constructor starts async init (`preRender`); the render loop guards `!this.device`, but calling view methods from the controller before init completes can crash if unguarded.
  Ownership: pass objects (`BoardPass`, `BloomSystem`, `BackdropCapture`, the chore runner, pass timers, capture) destroy their own resources; plain textures/buffers on the view die with their device. Device-loss recovery releases the pass objects, reuses the single `PerfOverlay`, skips frames until it finishes, and the device registry destroys the replaced device. `View.dispose()` (and the WebGL2 / C++ views' `dispose()`) tears everything down.
  No bind group, descriptor or typed array is created per frame on the steady-state path (bloom chain, frosted glass, luma scan, board pass all cache theirs and rebuild on resize); the one exception is the video background's `GPUExternalTexture` bind group, which WebGPU requires per frame.
- **Input ownership:** never read `KeyboardEvent.code` / `Gamepad` outside an `InputSource`, and never import `src/input/` from `src/replay/` or the rules. A new device = a new `InputSource` that emits `ActionEvent`s.
- **Input timing:** rules run on the fixed sim clock (see *Sim clock*); key state comes from DOM events and every mutation must go through `FrameStepper.press()` — a direct `game.movePieceLeft()` from the controller would not be recorded and breaks replay/lockstep parity.
- **Shared WASM boards:** every `Game` on the same `wasmBoardId` shares one 200-byte collision buffer. Never interleave ticks of two board-0 `Game`s (tests run them one after the other).
- **Rotation kicks:** legacy rules intentionally skip kick indices 1 and 3; current rules try all five in order. Never change either version in place: recorded replays depend on them.
- **Video background:** relies on DOM layering (`z-index`) behind the transparent canvas; large aspect-ratio changes can drift the portal alignment.
- **Versus on WebGL2** draws board A only: the WebGL2 view carries `splitScreen` (so `VersusController` can start a match) but has no `renderDualScreen`.
- **Ghost-column UV math** in `viewUniforms.ts` assumes a 35° FOV and camera z 75 while the camera is built with 42° (`viewPipelines.ts`), so the background shader's ghost lane is not aligned with the active piece. Pre-existing; fixing it changes the look (and the `goldens/webgpu` frame).

## CI & deployment

- `.github/workflows/ci.yml` (PRs and `main`, Node 22 and 24): `npm ci` → `bot:generate --check` → optimized `asbuild:release` → `cpp:verify` → `typecheck` → `lint` → `test` → `build` → asset budget + clean-tree checks. `cpp-renderer.yml` rebuilds the C++ renderer with the pinned emsdk and fails if `public/cpp` differs.
- `package.json` `engines.node` is `>=22`.
- Deploy: `deploy.py` uploads `dist/` (after `npm run build:all`) to the Contabo storage manager with `DEPLOY_TOKEN` from the environment. The removed `deploy_old.py` held a plaintext SFTP password that remains in git history and **must be rotated**.
- Repo size: `.git` carries historical binary churn (wasm/png). Rewriting history (`git filter-repo --invert-paths --path build --path block.png --path public/block-2.png …`) is an optional, separate, coordinated step — never part of a normal PR.

## Testing

Tests live in `tests/` (a few are co-located, e.g. `src/webgpu/materials.test.ts`). Run with `npm run test`. WASM-dependent tests load the committed `public/release.wasm` through a mocked `fetch` and assert the WASM path — not the JS fallback — is active. Key test files:
- `game.test.ts` — Core game logic
- `game-utils.test.ts` — Utility functions
- `render-metrics.test.ts` — Render coordinate math
- `renderer-preference.test.ts` — `webgpu-cpp` preference parsing
- `block-material-contract.test.ts` — the visual contract, measured on the authoring PNG and shipped WebP
- `block-material-maps.test.ts` — packed-map bakers
- `block-material-schema.test.ts` — material validation + uniform packing
- `block-material-parity.test.ts` — TS / WebGL2 / C++ material parity + shader split
- `validate-block-material.test.ts` — the `prebuild` gate
- `gpu-chores-*.test.ts` — chore policy, luma/bloom math, compaction parity, runner, wiring
- `webgpu-boot-probe.test.ts` — `window.webgpuProbe`, browser detection, acquire diagnostics
- `fatal-boot-overlay.test.ts` — blocking overlay on a failed boot probe
- `create-view-integration.test.ts` — no WebGPU → WebGL2 rescue chain after a device failure
- `create-view-auto-fallback.test.ts` — `auto` → WebGL2 only when no adapter; explicit choices stay strict
- `webgl2-bloom.test.ts` — WebGL2 bloom params/shaders + renderer badge labels
- `cpp-build-config.test.ts` — one build config: exports vs loader `cwrap`s vs `EMSCRIPTEN_KEEPALIVE`, no hand-copied flags, artifact records the config
- `cpp-parity-vectors.test.ts` — `shared/cppParityVectors.json` held by the TS renderer (the C++ side is `cpp/tests/`)
- `cpp-size-report.test.ts` — size report formatting and the base-ref delta
- `presentation.test.ts` / `bloom-composite-hdr.test.ts` / `cpp-hdr-post.test.ts` — canvas configuration, the SDR-pinned composite, and both HDR tone maps executed on a software adapter against CPU references
- `render-resolution.test.ts` / `gpu-limits.test.ts` / `webgl2-context.test.ts` / `frame-capture.test.ts` — resolution policy, requested features/limits, pinned WebGL2 attributes, capture readback
- `tests/e2e/presentation.spec.ts` — probe `presentation` / `?hdr` / Settings round trip / `?capture` configuration in a real browser
- `uniform-layout-dawn.test.ts` — every uniform block read back on a device (incl. a negative control on the original hand-written layout); `uniform-block.test.ts` / `frame-uniforms.test.ts` — derived layout validation, named writes, one upload per block per frame
- `gpu-pass-timers.test.ts` / `pipeline-checked.test.ts` / `game-loop-presentation.test.ts` — `timestampWrites` on a `timestamp-query` device, rejecting pipelines, one render per frame in seconds + the presentation-failure policy
- `tests/e2e/playability.spec.ts` — the default renderer plays (piece falls, TIME runs, board draws, timers resolve) and a broken pipeline / throwing renderer is loud
- `bot-wasm-core.test.ts` — bot memory contract (inside the page, nothing written at instantiation) + textbook placement counts
- `bot-parity.test.ts` / `srs-versioned.test.ts` — bot ↔ real `Game`: shapes, current kicks, legacy replay rules, collision, rotation, T-spin class, scoring points, attack rows, generator vs brute-force reachability, planned paths replayed on the engine
- `bot-eval-search.test.ts` — every evaluator feature vs an independent reference; search decisions, determinism, resumability, node budget
- `sim-clock.test.ts` / `replay-recorder.test.ts` — one sim clock: live loop (uneven deltas, hit-stop) == `GameSimulator` == recorded `.ttr` via `ReplayPlayback.scrubTo` == `VersusLockstepSim` board 0; single gravity integrator; recorder ordering
- `bot-selfplay.test.ts` — seeded 200-piece self-play regression, replay round trip, humanizing cadence, CPU-vs-CPU versus
- `bot-searchers.test.ts` / `bot-cpu-opponent.test.ts` / `bot-hint.test.ts` — Sync/Sliced/Worker searchers (real handler behind a fake Worker), the live-game glue, the hint overlay + leaderboard gate
- `bot-shared-data.test.ts` / `bot-performance.test.ts` — shared JSON + generated file contract; decision budget (<2 ms median at depth 2) and wasm size guard
- `tests/e2e/cpu-opponent.spec.ts` — the production Worker + wasm under the `/tetris-webgpu/` base, CPU moves pieces on a live board, H overlay
- `ts-escape-hatches.test.ts` — `as any` / `@ts-ignore` ratchet + the typecheck-surface wiring
- `block-instances.test.ts` / `board-pass-dawn.test.ts` — instance records (vs the C++ layout and the old model matrices) and the board pass on a device: validation clean, draw calls constant (2) from empty to full, versus included
- `input-*.test.ts` — see *Input layer* (DAS/ARR engine, bindings, gamepad + assignment + rumble, keyboard source, settings v2 migration, UI models, handling-independent replays)
- `bloom-chain-cache-dawn.test.ts` / `particle-upload.test.ts` — bloom bind groups built once per input/resize; particle uploads batched per contiguous run
- `canvas-sizing.test.ts` / `extreme-camera.test.ts` — the shared ResizeObserver policy (exact device pixels, DPR-only changes, removable listeners) and the cached debug-camera flag
- `tests/e2e/lifecycle.spec.ts` — forcing device loss twice recovers each time with one perf overlay and one live device
- `game-clock.test.ts` / `tests/e2e/pause-clock.spec.ts` — pause-aware time: a 5 s pause adds nothing to match time or the clock, the subliminal cooldown and line-clear effect ignore wall time
- `frame-rate.test.ts` — `frameRate` helpers; jellyfish and the real video-background `animate()` land on the same state at 30 / 60 / 144 Hz
- `webgl2-context-loss.test.ts` / `tests/e2e/context-loss.spec.ts` — the context-loss listener contract; two real `WEBGL_lose_context` cycles leave a paused, then playable and drawing, game
- `listener-lifetime.test.ts` / `tests/e2e/listener-lifetime.spec.ts` — `dispose()` / `destroy()` leave no listeners, rAF loop or DOM behind
- `vite-base.test.ts` — `VITE_BASE` resolution
