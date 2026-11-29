# WebGPU boot probe (hard-fail policy)

Related: [#485](https://github.com/ford442/Tetris_WebGPU/issues/485) (gpu-chores single-device
registry).

## Policy

This game is built for WebGPU. The **active renderer** — the TS WebGPU renderer
(`src/viewWebGPU.ts`) *or* the Emscripten C++ renderer (`?renderer=webgpu-cpp`),
never both — either gets a real `GPUDevice` or the boot **hard-fails**: a
blocking overlay replaces the page, and the game (`Game`, `Controller`,
`SoundManager`, …) is never constructed.

There is **no WebGL rescue for a device failure**. Previously, `createView()`
silently fell back TS WebGPU → WebGL2 (and cpp → TS WebGPU → WebGL2), so a
broken adapter/device on a WebGPU-branded game quietly drew the well on a
different GPU API. That chain is gone. The one exception is a browser with **no
WebGPU adapter at all** under the default `auto` preference (below).

| Preference (`?renderer=`) | Active renderer | On failure |
|---|---|---|
| `auto` (default) | TS WebGPU | **No adapter** (`navigator.gpu` missing, `requestAdapter()` null/throws) → WebGL2, logged + badge. Adapter found but device/view fails → hard-fail, no WebGL2 |
| `webgpu` (explicit) | TS WebGPU | hard-fail, no WebGL2 |
| `webgpu-cpp` | Emscripten C++ (WebGPU backend only) | hard-fail, no TS WebGPU, no WebGL2 |
| `webgl2` | WebGL2 | n/a — deliberate manual choice |

### `auto` with no adapter → WebGL2

Without this, a Chromium with no adapter (`[WARNING] No available adapters.`)
would boot a game that can't draw its board. `createView()` runs
`isWebgpuAdapterAvailable()` (`gpuContext.ts` — adapter only, **never a device**)
*before* constructing any WebGPU view, so there is nothing to tear down and the
single-device rule is untouched. If it fails:

- `window.webgpuProbe` is still recorded (`ok: false`, with the reason),
- a warning is logged, then `Tetris renderer: webgl2 (preference: auto)`,
- the view carries `fallbackReason` and the bottom-right badge reads
  **"WebGL2 (no WebGPU)"** (hover for the reason). Every renderer gets a badge
  (`src/view/rendererBadge.ts`: "WebGPU", "WebGPU (C++)", "WebGL2"; the C++ view
  keeps its own more detailed one).

The WebGL2 renderer keeps translucent glass blocks and the authored material,
and has a bloom pass (`src/viewWebGL2/glBloom.ts`, pulses with line-clear flashes,
honours the BLOOM toggle). It has no particles, post-process shaders or GPU
chores. To get the strict behaviour back, use `?renderer=webgpu`.

## Adapter retry ladder

`requestGpuAdapterAndDevice()` (and the `auto` preflight, which shares the code) asks for an adapter up to three times before giving up. Each rung is still a WebGPU adapter — none switches API:

1. `requestAdapter({ powerPreference })` — `high-performance` by default, `low-power` via `?gpu=low` / settings.
2. `requestAdapter()` — default adapter, no preference. Chromium often returns `null` for a preference it can't satisfy even when the other GPU works.
3. `requestAdapter({ featureLevel: "compatibility" })` — D3D11 / OpenGL ES class devices that only run WebGPU compatibility mode.

A rung that throws counts as a miss. The winning rung is recorded as `adapterAttempt` (`power-preference` | `default` | `compatibility`) in `getLastGpuAcquireDiagnostics()` and on `window.webgpuProbe`. Only if all three fail does the acquisition return `null` (`reason: no-adapter`, or `request-adapter-threw: …` if one threw) — and only then may `auto` pick WebGL2. A *device* failure on an adapter we did get is not retried on another rung.

**Compatibility caveat:** a rung-3 (`compatibility`) adapter can hand back a device that then fails at pipeline creation, because the renderer's compute / storage-buffer needs (`REQUIRED_GPU_LIMITS`) may exceed compatibility-mode limits. That is still a hard-fail by design — not a regression. When a report says "device acquired but nothing rendered", check `window.webgpuProbe.adapterAttempt` first; `compatibility` explains it. The adapter that produced the device is also the source of the perf overlay's GPU name (`readAdapterInfo(adapter)`); nothing else calls `requestAdapter`.

## Boot probe

`src/webgpu/gpuContext.ts`'s `requestGpuAdapterAndDevice()` is still the only
place that calls `navigator.gpu.requestAdapter()` / `adapter.requestDevice()`
— the probe never requests its own adapter/device, so recording one never
risks a second live device. It leaves behind `getLastGpuAcquireDiagnostics()`
(`{ reason, adapterDescription }`), and `src/webgpu/bootProbe.ts` turns that
into a stable, JSON-serializable record on `window.webgpuProbe`:

```ts
interface WebgpuProbeResult {
  ok: boolean;
  browser: string;           // 'chrome' | 'edge' | 'firefox' | 'safari' | 'opera' | 'other'
  reason: string | null;     // null on success
  failedStage?: 'device' | 'pipeline'; // present only when ok is false: how far the boot got
  adapter: string | null;    // adapter description, when one was obtained
  adapterAttempt: 'power-preference' | 'default' | 'compatibility' | null; // ladder rung that won
  renderer: 'ts' | 'cpp';    // which renderer this probe is for
  features: string[];        // device features actually enabled (only ones something uses)
  limits: {                  // null when no adapter was obtained
    requested: Record<string, number>;  // what the game asked for (REQUIRED_GPU_LIMITS + screen-derived)
    adapter: Record<string, number>;    // what the adapter offers, for the same keys + headline limits
    granted: Record<string, number>;    // what the device was actually given
  } | null;
  presentation: {            // null on a failed boot
    format: string;          // 'bgra8unorm' | 'rgba8unorm' | 'rgba16float' (HDR)
    colorSpace: 'srgb' | 'display-p3';
    toneMapping: 'standard' | 'extended';
    alphaMode: string;
    usage: string[];         // ['RENDER_ATTACHMENT'] (+ 'COPY_SRC' under ?capture)
    hdr: boolean;            // true only when the browser confirmed an extended-range canvas
    hdrRequested: boolean; hdrSource: 'url' | 'settings' | 'default';
    hdrStatus: 'active' | 'off' | 'no-hdr-display' | 'configure-rejected' | 'tone-mapping-unsupported';
    displayHdr: boolean;     // (dynamic-range: high) at configure time
    capture: boolean;
  } | null;
}
```

`presentation` is what the canvas context was configured with (`src/webgpu/presentation.ts`); the
C++ renderer configures its own surface, so its record is built from `get_surface_hdr_state()`.
`hdrStatus` is the first thing to read in an HDR bug report: `no-hdr-display` means the display did
not report `(dynamic-range: high)` (use `?hdr=1` to try anyway), `tone-mapping-unsupported` means
the browser dropped `toneMapping: { mode: 'extended' }` (no read-back through `getConfiguration()`),
`configure-rejected` means `configure()` threw — the game then runs on the SDR configuration.

`browser` and `reason` deliberately don't collapse Chrome and Edge into one
"Chromium" bucket: both gate WebGPU behind different flags
(`chrome://flags/#enable-unsafe-webgpu` vs `edge://flags/#enable-unsafe-webgpu`),
and a failure reason is annotated with the flag relevant to the browser that
hit it.

**A device is not a working renderer.** `failedStage: 'device'` is the original failure (no adapter or device).
`failedStage: 'pipeline'` means a device was acquired but a render/compute pipeline the board needs was rejected: the
TS renderer builds them with `createRenderPipelineAsync` / `createComputePipelineAsync`
(`src/webgpu/pipelineChecked.ts`), which REJECT on a bad shader, where the sync API returns an invalid pipeline and the
board silently draws nothing (the old probe reported `ok: true` on exactly that). The probe is recorded `ok: true` once
the device exists and re-recorded `ok: false, failedStage: 'pipeline'` if setup then rejects, with a `reason` like
`render pipeline "main pipeline" rejected: fragment shader 1235:10: cannot assign to 'let x' (…)`. The overlay says
"The renderer could not start" (`data-stage="pipeline"`) instead of "WebGPU is required" (`data-stage="device"`).
Device-loss recovery re-runs the same setup and treats a rejected pipeline as a failed recovery.

A renderer that boots and later keeps throwing is a third case, not a boot failure: after 30 consecutive failed frames
the match stops behind the same overlay with `data-stage="runtime"` (`controller/gameLoop.ts`); the rules keep stepping
until then.

`window.webgpuProbe` is set on **every** boot attempt, success or failure —
check it first when a report says "the board never showed up."

## Fatal overlay

`src/webgpu/fatalBootOverlay.ts#showFatalWebgpuOverlay()` renders a full-page
blocking overlay (no board, no canvas) describing the probe. `createView()`
(`src/view/createView.ts`) shows it and throws a `WebgpuBootFailure` when the
active renderer's `create()` doesn't come back GPU-ready; `index.ts` catches
that, logs `window.webgpuProbe`, and returns without constructing the game.

## Guarding the cpp renderer the same way

`CppRendererLoader.init()` (`src/viewCpp/CppRendererLoader.ts`) applies the
identical guard:

- No `GPUDevice` from `requestGpuAdapterAndDevice()` → refuse before even
  instantiating the Emscripten module (no Canvas2D placeholder as a stand-in
  for "the WebGPU renderer").
- Module instantiated but its own backend query
  (`get_renderer_backend`) comes back anything other than `WEBGPU` (its
  internal Canvas2D fallback, or none) → also refused.

Either way, the device it *did* acquire (if any) is handed back via
`releaseGpuDevice()` before returning failure — the cpp path never hands off
to the TS WebGPU renderer as a rescue, so a session never runs two live
devices at once (`src/webgpu/gpuChores/deviceRegistry.ts`).

## CI

Headless CI runners without a GPU should **skip** WebGPU-dependent tests
(`navigator.gpu` absent → `requestGpuAdapterAndDevice()` returns `null`,
`getLastGpuAcquireDiagnostics().reason === 'navigator.gpu-unavailable'`), not
grow a GL code path to keep them green.
