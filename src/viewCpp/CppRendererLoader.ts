/**
 * Loads and drives the Emscripten C++ renderer module.
 * Pattern mirrors src/wasm/WasmCore.ts (multi-path fetch, magic check, HEAP view).
 */
import { renderLogger } from '../utils/logger.js';
import {
  attachDeviceLifecycleHandlers,
  getLastGpuAcquireDiagnostics,
  requestGpuAdapterAndDevice,
  type GpuDeviceLifecycleHost,
} from '../webgpu/gpuContext.js';
import { releaseGpuDevice } from '../webgpu/gpuChores/deviceRegistry.js';
import {
  DEFAULT_HDR_PEAK,
  detectHdrDisplay,
  presentationFromCppState,
  recordPresentation,
  resolveHdrIntent,
  shouldRequestHdr,
  type PresentationInfo,
} from '../webgpu/presentation.js';
import { loadGameSettings } from '../config/gameSettings.js';
import { resolvePresentMode } from '../webgpu/offscreenPresent.js';
import { GpuScopeError, withGpuErrorScope } from './gpuErrorScope.js';
import {
  flattenPlayfieldGrid,
  packPieceState,
  PIECE_STATE_BYTES,
  PLAYFIELD_CELL_COUNT,
} from './cppPlayfieldSync.js';
import {
  applyBlockTextureConfigForImageDimensions,
  getBlockTextureConfig,
  resolveBlockTextureUrl,
  setBlockTextureConfig,
} from '../webgpu/blockTexture.js';
import {
  BLOCK_TILE_EXTRACT_SCALE,
  extractBlockTileFromImage,
  loadCompanionMaskImage,
} from '../webgpu/blockTextureExtract.js';
import {
  getAuthoredBlockMaterial,
  loadAuthoredBlockMaterial,
  materialGlassConfigOverrides,
} from '../webgpu/blockMaterial.js';
import { bakeMaterialMapFromTile } from '../webgpu/blockMaterialCanvas.js';
import type { GameState } from '../game/gameState.js';

export const PLAYFIELD_BYTES = PLAYFIELD_CELL_COUNT;

/** Matches cpp/src/renderer_backend.h — get_renderer_backend() return values. */
export const RendererBackend = {
  NONE: 0,
  CANVAS2D: 1,
  WEBGPU: 2,
} as const;

export type RendererBackendId = (typeof RendererBackend)[keyof typeof RendererBackend];

/**
 * Absolute URL of a `public/cpp/` artifact, derived from Vite's `base` — the one thing that knows where
 * the build is hosted: `/tetris-webgpu/` (Pages), `/` (dev), `./` (Tauri / any-prefix hosting) or a CDN
 * URL. A relative base resolves against the page, not this bundle's `assets/` folder. There is exactly
 * one candidate on purpose: probing alternatives used to let a wrong guess mask the real failure.
 */
export function cppAssetUrl(
  file: string,
  base: string = import.meta.env.BASE_URL,
  pageUrl: string = typeof document !== 'undefined' ? document.baseURI : 'http://localhost/',
): string {
  const root = base.endsWith('/') ? base : `${base}/`;
  return new URL(`${root}cpp/${file}`, pageUrl).href;
}

export interface CppRendererModule {
  cwrap(name: string, returnType: string | null, argTypes: string[]): (...args: unknown[]) => unknown;
  ccall?: (
    name: string,
    returnType: string | null,
    argTypes: string[],
    args: unknown[],
  ) => unknown;
  HEAP8: Int8Array;
  HEAPU8: Uint8Array;
  canvas?: HTMLCanvasElement;
  preinitializedWebGPUDevice?: GPUDevice;
  _malloc?: (size: number) => number;
  _free?: (ptr: number) => void;
}

type CreateModuleFn = (options?: Record<string, unknown>) => Promise<CppRendererModule>;

/** Persisted "HDR (if supported)" choice; `null` when settings are unreadable. */
function readHdrSetting(): boolean | null {
  try {
    return loadGameSettings().hdrOutput;
  } catch {
    return null;
  }
}

function isWasmMagic(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 4) return false;
  const magic = new Uint8Array(buffer, 0, 4);
  return magic[0] === 0x00 && magic[1] === 0x61 && magic[2] === 0x73 && magic[3] === 0x6d;
}

async function fetchWasmModule(): Promise<{ url: string; buffer: ArrayBuffer } | null> {
  const url = cppAssetUrl('tetris_renderer.wasm');
  try {
    const res = await fetch(url);
    if (!res.ok) {
      renderLogger.warn(`[cpp] fetch ${url} failed: ${res.status}`);
      return null;
    }
    const buffer = await res.arrayBuffer();
    if (!isWasmMagic(buffer)) {
      renderLogger.warn(`[cpp] ${url} is not a wasm module`);
      return null;
    }
    return { url, buffer };
  } catch (err) {
    renderLogger.warn(`[cpp] fetch ${url} failed:`, err);
    return null;
  }
}

async function importCreateModule(): Promise<{ create: CreateModuleFn; jsUrl: string } | null> {
  const jsUrl = cppAssetUrl('tetris_renderer.js');
  try {
    const mod = await import(/* @vite-ignore */ jsUrl);
    const create = (mod.default ?? mod.createTetrisRendererModule) as CreateModuleFn | undefined;
    if (typeof create === 'function') return { create, jsUrl };
    renderLogger.warn(`[cpp] ${jsUrl} has no module factory export`);
  } catch (err) {
    renderLogger.warn(`[cpp] import ${jsUrl} failed:`, err);
  }
  return null;
}

async function createWebGpuDevice(
  lifecycleHost?: GpuDeviceLifecycleHost,
): Promise<GPUDevice | null> {
  const bundle = await requestGpuAdapterAndDevice({ owner: 'webgpu-cpp' });
  if (!bundle) return null;

  if (lifecycleHost) {
    lifecycleHost.device = bundle.device;
    attachDeviceLifecycleHandlers(lifecycleHost);
  }

  return bundle.device;
}

export class CppRendererLoader {
  private static module: CppRendererModule | null = null;
  private static playfieldView: Int8Array | null = null;
  private static pieceStateView: Int8Array | null = null;
  private static playfieldPtr = 0;
  private static pieceStatePtr = 0;
  private static loadedUrl = '';
  private static loaded = false;
  private static backend: RendererBackendId = RendererBackend.NONE;
  private static lastFailureReason: string | null = null;

  private static initFn: ((w: number, h: number) => number) | null = null;
  private static resizeFn: ((w: number, h: number) => void) | null = null;
  private static renderFn: ((dt: number) => void) | null = null;
  private static renderDualFrameFn: ((dt: number, pf1: number, ps1: number, offx1: number, offy1: number, pf2: number, ps2: number, offx2: number, offy2: number) => void) | null = null;
  private static getPlayfieldPtrFn: (() => number) | null = null;
  private static getPieceStatePtrFn: (() => number) | null = null;
  private static updatePlayfieldFn: ((ptr: number, len: number) => void) | null = null;
  private static updatePieceStateFn: ((
    pieceType: number,
    rotation: number,
    x: number,
    y: number,
    ghostY: number,
    lockFlash: number,
  ) => void) | null = null;
  private static isGpuActiveFn: (() => number) | null = null;
  private static getBackendFn: (() => number) | null = null;
  private static getSurfaceHdrStateFn: (() => number) | null = null;
  private static presentation: PresentationInfo | null = null;
  private static setBlockTextureFn: ((ptr: number, w: number, h: number, len: number) => number) | null = null;
  private static setMaterialMapFn: ((ptr: number, w: number, h: number, len: number) => number) | null = null;
  private static blockTextureReady = false;
  private static device: GPUDevice | null = null;
  private static offscreen = false;
  private static onCaptureDone: ((state: number) => void) | null = null;
  private static beginCaptureFn: (() => number) | null = null;
  private static captureStateFn: (() => number) | null = null;
  private static captureWidthFn: (() => number) | null = null;
  private static captureHeightFn: (() => number) | null = null;
  private static capturePtrFn: (() => number) | null = null;

  static isLoaded(): boolean {
    return this.loaded;
  }

  static isGpuActive(): boolean {
    return this.backend === RendererBackend.WEBGPU;
  }

  /** Canvas format / colour space / tone mapping the C++ surface ended up with (after a successful init). */
  static getPresentation(): PresentationInfo | null {
    return this.presentation;
  }

  static getRendererBackend(): RendererBackendId {
    return this.backend;
  }

  static getLoadedUrl(): string {
    return this.loadedUrl;
  }

  /** Stable, greppable reason from the most recent failed {@link init}, for the boot probe. */
  static getLastFailureReason(): string | null {
    return this.lastFailureReason;
  }

  /** Shared HEAP view into the C++ playfield buffer (200 bytes). */
  static getPlayfieldView(): Int8Array | null {
    return this.playfieldView;
  }

  static hasBlockTexture(): boolean {
    return this.blockTextureReady;
  }

  /**
   * Upload the *extracted authored tile* into the C++ bind-group texture.
   *
   * This runs the same CPU pipeline the TS renderer uses (crop the authored tile
   * out of the atlas, upscale it, bake the metal frame into alpha), so the C++
   * shader receives post-extract RGBA and needs no atlas UV math of its own —
   * see cpp/src/shaders/block/authoredBlock.wgsl.
   */
  static async uploadBlockTexture(): Promise<boolean> {
    if (!this.module || !this.setBlockTextureFn || this.backend !== RendererBackend.WEBGPU) {
      return false;
    }
    if (!this.module._malloc || !this.module._free) {
      renderLogger.warn('[cpp] _malloc/_free unavailable for block texture upload');
      return false;
    }

    try {
      const materialLoad = await loadAuthoredBlockMaterial();
      if (!materialLoad.applied && materialLoad.errors.length) {
        renderLogger.warn('[cpp] block-material.json not applied:', materialLoad.errors.join('; '));
      }

      const url = resolveBlockTextureUrl();
      const res = await fetch(url);
      if (!res.ok) {
        renderLogger.warn(`[cpp] block texture fetch failed: ${res.status} ${url}`);
        return false;
      }
      const blob = await res.blob();
      const bitmap = await createImageBitmap(blob);

      // Same config handshake as viewPipelines.ts: the uploaded tile is a single
      // texture, so 'single' sampling mode is what the shader must assume.
      applyBlockTextureConfigForImageDimensions(bitmap.width, bitmap.height);
      setBlockTextureConfig({ samplingMode: 'single', metalThresholdLow: 0.75, metalThresholdHigh: 1.15 });
      // Authored glass curve / map paths, same contract the TS renderer applies.
      setBlockTextureConfig(materialGlassConfigOverrides(getAuthoredBlockMaterial()));

      const cfg = getBlockTextureConfig();
      const maskImg = await loadCompanionMaskImage(cfg);
      if (cfg.maskUrl && !maskImg) {
        renderLogger.warn('[cpp] block mask load failed; using heuristic mask bake');
      }

      const extracted = extractBlockTileFromImage(bitmap, BLOCK_TILE_EXTRACT_SCALE, cfg, maskImg);
      const ctx = extracted.canvas.getContext('2d');
      if (!ctx) {
        renderLogger.warn('[cpp] 2D context unavailable for extracted tile readback');
        return false;
      }
      const imageData = ctx.getImageData(0, 0, extracted.width, extracted.height);
      const bytes = imageData.data;

      const ptr = this.module._malloc(bytes.length);
      try {
        this.module.HEAPU8.set(bytes, ptr);
        const setTexture = this.setBlockTextureFn;
        const ok = await this.scoped('cpp block texture upload', () =>
          setTexture(ptr, extracted.width, extracted.height, bytes.length),
        );
        this.blockTextureReady = ok === 1;
        if (this.blockTextureReady) {
          renderLogger.info(
            `[cpp] authored tile uploaded (${extracted.width}x${extracted.height}, ${extracted.scale}x)`,
          );
        }
      } finally {
        this.module._free(ptr);
      }

      if (this.blockTextureReady) {
        // Same bake the TS renderer uploads to @binding(13) — normals, roughness and
        // metallic from one packed RGBA map, so "polish" is not a TS-only feature.
        await this.uploadMaterialMap(extracted.canvas);
      }
      return this.blockTextureReady;
    } catch (err) {
      if (err instanceof GpuScopeError) throw err; // a validation error is a failed init, not a skipped texture
      renderLogger.warn('[cpp] block texture upload failed:', err);
      return false;
    }
  }

  /**
   * Bake + upload the packed material map from the already-extracted tile.
   *
   * Best effort: a failure leaves the C++ renderer on its flat 1x1 stand-in and the
   * shared contract fallback, which is the same degradation the TS path takes. The
   * authored tile itself is already bound, so the frame still renders.
   */
  private static async uploadMaterialMap(tile: HTMLCanvasElement): Promise<boolean> {
    if (!this.module || !this.setMaterialMapFn || !this.module._malloc || !this.module._free) {
      return false;
    }
    try {
      const { bake } = bakeMaterialMapFromTile(tile, getAuthoredBlockMaterial());
      const bytes = bake.rgba;
      const ptr = this.module._malloc(bytes.length);
      try {
        this.module.HEAPU8.set(bytes, ptr);
        const setMap = this.setMaterialMapFn;
        const ok = await this.scoped('cpp material map upload', () =>
          setMap(ptr, bake.width, bake.height, bytes.length),
        );
        if (ok === 1) {
          renderLogger.info(`[cpp] material map uploaded (${bake.width}x${bake.height})`);
          return true;
        }
        renderLogger.warn('[cpp] material map rejected; using contract fallback');
        return false;
      } finally {
        this.module._free(ptr);
      }
    } catch (err) {
      if (err instanceof GpuScopeError) throw err;
      renderLogger.warn('[cpp] material map bake failed:', err);
      return false;
    }
  }

  static async init(
    width: number,
    height: number,
    canvas: HTMLCanvasElement,
    lifecycleHost?: GpuDeviceLifecycleHost,
  ): Promise<boolean> {
    if (this.loaded) return true;
    this.lastFailureReason = null;

    const wasmProbe = await fetchWasmModule();
    if (!wasmProbe) {
      this.lastFailureReason = 'cpp-wasm-missing';
      renderLogger.warn('[cpp] wasm not found — run npm run cpp:release');
      return false;
    }

    const imported = await importCreateModule();
    if (!imported) {
      this.lastFailureReason = 'cpp-glue-missing';
      renderLogger.warn('[cpp] glue JS not found');
      return false;
    }

    const webgpuDevice = await createWebGpuDevice(lifecycleHost);
    if (!webgpuDevice) {
      // No WebGPU device, no rescue: this renderer never hands off to the TS
      // WebGPU path or a Canvas2D placeholder as the "active" surface — that
      // would be exactly the two-live-devices / silent-degrade the boot probe
      // exists to prevent (#485). The caller hard-fails instead.
      const diagnostics = getLastGpuAcquireDiagnostics();
      this.lastFailureReason = diagnostics.reason ? `cpp-device:${diagnostics.reason}` : 'cpp-device-unavailable';
      renderLogger.warn('[cpp] WebGPU device unavailable:', this.lastFailureReason);
      return false;
    }

    this.offscreen = resolvePresentMode() === 'offscreen';
    this.device = webgpuDevice;

    try {
      // TS owns the HDR policy (?hdr, Settings, display capability); C++ confirms the surface.
      const hdrIntent = resolveHdrIntent(undefined, readHdrSetting());
      const displayHdr = detectHdrDisplay();
      const instance = await imported.create({
        canvas,
        preinitializedWebGPUDevice: webgpuDevice ?? undefined,
        tetrisHdrOutput: shouldRequestHdr(hdrIntent, displayHdr),
        tetrisHdrPeak: DEFAULT_HDR_PEAK,
        // `?present=offscreen` (tests / diagnostics): the last pass writes an owned texture, because a
        // software adapter can configure a canvas but not back one. Read it with captureFrame().
        tetrisPresentOffscreen: this.offscreen,
        onTetrisCapture: (state: number) => this.onCaptureDone?.(state),
      });
      this.module = instance;
      this.loadedUrl = `${imported.jsUrl} (wasm from ${wasmProbe.url})`;

      this.initFn = instance.cwrap('init_renderer', 'number', ['number', 'number']) as (
        w: number,
        h: number,
      ) => number;
      this.resizeFn = instance.cwrap('resize_renderer', null, ['number', 'number']) as (
        w: number,
        h: number,
      ) => void;
      this.renderFn = instance.cwrap('render_frame', null, ['number']) as (dt: number) => void;
      this.renderDualFrameFn = instance.cwrap('render_dual_frame', null, [
        'number', 'number', 'number', 'number', 'number', 'number', 'number', 'number', 'number'
      ]) as any;
      this.getPlayfieldPtrFn = instance.cwrap('get_playfield_ptr', 'number', []) as () => number;
      this.getPieceStatePtrFn = instance.cwrap('get_piece_state_ptr', 'number', []) as () => number;
      this.updatePlayfieldFn = instance.cwrap('update_playfield', null, ['number', 'number']) as (
        ptr: number,
        len: number,
      ) => void;
      this.updatePieceStateFn = instance.cwrap('update_piece_state', null, [
        'number', 'number', 'number', 'number', 'number', 'number',
      ]) as (
        pieceType: number,
        rotation: number,
        x: number,
        y: number,
        ghostY: number,
        lockFlash: number,
      ) => void;
      this.isGpuActiveFn = instance.cwrap('is_gpu_renderer_active', 'number', []) as () => number;
      this.getBackendFn = instance.cwrap('get_renderer_backend', 'number', []) as () => number;
      this.getSurfaceHdrStateFn = instance.cwrap('get_surface_hdr_state', 'number', []) as () => number;
      this.setMaterialMapFn = instance.cwrap('set_block_material_map_rgba', 'number', [
        'number',
        'number',
        'number',
        'number',
      ]) as (ptr: number, w: number, h: number, len: number) => number;
      this.setBlockTextureFn = instance.cwrap('set_block_texture_rgba', 'number', [
        'number', 'number', 'number', 'number',
      ]) as (ptr: number, w: number, h: number, len: number) => number;

      this.beginCaptureFn = instance.cwrap('begin_frame_capture', 'number', []) as () => number;
      this.captureStateFn = instance.cwrap('get_capture_state', 'number', []) as () => number;
      this.captureWidthFn = instance.cwrap('get_capture_width', 'number', []) as () => number;
      this.captureHeightFn = instance.cwrap('get_capture_height', 'number', []) as () => number;
      this.capturePtrFn = instance.cwrap('get_capture_ptr', 'number', []) as () => number;

      // Every GPU object init creates is validated here: a bad descriptor or shader produces an
      // invalid object plus an async error, never a thrown exception or a failing return code.
      const initFn = this.initFn;
      const ok = await withGpuErrorScope(webgpuDevice, 'cpp init_renderer', () => initFn(width, height));
      if (ok !== 1) {
        throw new Error(`init_renderer returned ${ok}`);
      }

      this.bindHeapViews();
      this.backend = (this.getBackendFn?.() ?? this.isGpuActiveFn?.() ?? 0) as RendererBackendId;
      this.presentation = presentationFromCppState({
        intent: hdrIntent,
        displayHdr,
        surfaceState: this.getSurfaceHdrStateFn?.() ?? 0,
        sdrFormat: navigator.gpu.getPreferredCanvasFormat(),
      });
      recordPresentation(this.presentation);

      if (this.backend !== RendererBackend.WEBGPU) {
        // A cpp module that fell back to its own Canvas2D backend (or came up
        // with no backend at all) is exactly the silent-degrade this probe
        // exists to prevent — hard-fail through the catch block below instead
        // of handing the caller a non-GPU "WebGPU renderer".
        const backendLabel = this.backend === RendererBackend.CANVAS2D ? 'canvas2d' : 'none';
        throw new Error(`cpp backend is ${backendLabel}, not WebGPU`);
      }

      await this.uploadBlockTexture();

      // Draw-time errors (bind group vs layout, pipeline vs pass) only exist once something is drawn.
      const renderFn = this.renderFn;
      await withGpuErrorScope(webgpuDevice, 'cpp first frame', () => renderFn?.(0));

      this.loaded = true;
      renderLogger.info(`[cpp] module ready (backend=WebGPU) from ${this.loadedUrl}`);
      return true;
    } catch (err) {
      this.lastFailureReason = `cpp-init-failed: ${err instanceof Error ? err.message : String(err)}`;
      renderLogger.warn('[cpp] init failed:', err);
      // Hand the device back rather than leaving it orphaned: the caller
      // hard-fails on this renderer, it never hands off to another live
      // device (#485 — never two live devices, never a rescue).
      releaseGpuDevice(webgpuDevice, 'cpp-init-failed');
      this.reset();
      return false;
    }
  }

  /** `fn` inside validation scopes on the renderer's device (see gpuErrorScope.ts). */
  private static scoped<T>(label: string, fn: () => T): Promise<T> {
    if (!this.device) return Promise.resolve(fn());
    return withGpuErrorScope(this.device, label, fn);
  }

  /** True when this module presents into an owned texture (`?present=offscreen`) instead of the canvas. */
  static isOffscreen(): boolean {
    return this.offscreen;
  }

  /**
   * Read the last presented frame back as a PNG (`?present=offscreen` only). The copy and map happen
   * on the GPU timeline inside wasm; this polls the capture state until it resolves.
   */
  static async captureFrame(timeoutMs = 30_000): Promise<Blob> {
    if (!this.loaded || !this.offscreen || !this.beginCaptureFn) {
      throw new Error('capture-disabled: C++ capture needs ?present=offscreen');
    }
    // Completion is pushed from the GPU's map callback (Module.onTetrisCapture), not polled: a test
    // that fakes the page clock freezes every timer, and a poll loop on them would never wake.
    const done = new Promise<number>((resolve) => {
      this.onCaptureDone = resolve;
    });
    if (this.beginCaptureFn() !== 1) {
      this.onCaptureDone = null;
      throw new Error('capture-failed: could not start the readback');
    }
    const timeout = new Promise<number>((resolve) => setTimeout(() => resolve(-1), timeoutMs));
    const state = await Promise.race([done, timeout]);
    this.onCaptureDone = null;
    if (state === -1) throw new Error('capture-timeout');
    // The callback's word and the module's own state must agree before the heap is read.
    if (state !== 2 || this.captureStateFn?.() !== 2) throw new Error('capture-failed: readback was rejected');
    const width = this.captureWidthFn?.() ?? 0;
    const height = this.captureHeightFn?.() ?? 0;
    const ptr = this.capturePtrFn?.() ?? 0;
    if (!this.module || width <= 0 || height <= 0 || ptr === 0) throw new Error('capture-failed: empty readback');
    // Copy out of the wasm heap before anything can grow (and detach) it.
    const pixels = new Uint8ClampedArray(width * height * 4);
    pixels.set(this.module.HEAPU8.subarray(ptr, ptr + pixels.length));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('capture-failed: 2D context unavailable');
    ctx.putImageData(new ImageData(pixels, width, height), 0, 0);
    return new Promise((resolve, reject) =>
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('capture-failed: PNG encode'))), 'image/png'),
    );
  }

  static resize(width: number, height: number): void {
    this.resizeFn?.(width, height);
  }

  static render(dt: number): void {
    this.renderFn?.(dt);
  }

  static renderDualFrame(dt: number, state1: GameState, ghostY1: number, offx1: number, offy1: number,
                         state2: GameState, ghostY2: number, offx2: number, offy2: number): void {
    if (!this.module || !this.module._malloc || !this.module._free || !this.renderDualFrameFn) return;

    // Allocate temporary buffers for both states since dual rendering needs both simultaneously
    const pf1 = flattenPlayfieldGrid(state1.playfield);
    const ps1 = packPieceState(state1, ghostY1);
    const pf2 = flattenPlayfieldGrid(state2.playfield);
    const ps2 = packPieceState(state2, ghostY2);

    const pf1Ptr = this.module._malloc(pf1.byteLength);
    const ps1Ptr = this.module._malloc(ps1.byteLength);
    const pf2Ptr = this.module._malloc(pf2.byteLength);
    const ps2Ptr = this.module._malloc(ps2.byteLength);

    try {
      this.module.HEAPU8.set(new Uint8Array(pf1.buffer), pf1Ptr);
      this.module.HEAPU8.set(new Uint8Array(ps1.buffer), ps1Ptr);
      this.module.HEAPU8.set(new Uint8Array(pf2.buffer), pf2Ptr);
      this.module.HEAPU8.set(new Uint8Array(ps2.buffer), ps2Ptr);

      this.renderDualFrameFn(dt, pf1Ptr, ps1Ptr, offx1, offy1, pf2Ptr, ps2Ptr, offx2, offy2);
    } finally {
      this.module._free(pf1Ptr);
      this.module._free(ps1Ptr);
      this.module._free(pf2Ptr);
      this.module._free(ps2Ptr);
    }
  }

  /**
   * Sync projected playfield + extended piece state into wasm memory.
   */
  static syncFromGameState(state: GameState | null | undefined, ghostY = 0): void {
    if (!this.loaded || !state) return;

    this.ensureHeapViews();
    this.syncPlayfieldFromGrid(state.playfield);

    const packed = packPieceState(state, ghostY);
    if (this.pieceStateView) {
      this.pieceStateView.set(packed);
      return;
    }

    this.updatePieceStateFn?.(
      packed[0]!,
      packed[1]!,
      packed[2]!,
      packed[3]!,
      packed[4]!,
      new DataView(packed.buffer).getFloat32(8, true),
    );
  }

  /**
   * Copy projected playfield grid into wasm memory.
   * Uses zero-copy HEAP view when available; falls back to update_playfield + temp buffer.
   */
  static syncPlayfieldFromGrid(playfield: number[][] | undefined): void {
    if (!this.loaded || !playfield) return;

    this.ensureHeapViews();
    const flat = flattenPlayfieldGrid(playfield);

    if (this.playfieldView) {
      this.playfieldView.set(flat);
      return;
    }

    if (this.module && this.updatePlayfieldFn && this.module._malloc && this.module._free) {
      const ptr = this.module._malloc(PLAYFIELD_BYTES);
      try {
        this.module.HEAPU8.set(flat, ptr);
        this.updatePlayfieldFn(ptr, PLAYFIELD_BYTES);
      } finally {
        this.module._free(ptr);
      }
    }
  }

  private static bindHeapViews(): void {
    if (!this.module) return;

    if (this.getPlayfieldPtrFn) {
      this.playfieldPtr = this.getPlayfieldPtrFn();
      this.playfieldView = new Int8Array(this.module.HEAP8.buffer, this.playfieldPtr, PLAYFIELD_BYTES);
    }

    if (this.getPieceStatePtrFn) {
      this.pieceStatePtr = this.getPieceStatePtrFn();
      this.pieceStateView = new Int8Array(this.module.HEAP8.buffer, this.pieceStatePtr, PIECE_STATE_BYTES);
    }
  }

  /** Re-bind after ALLOW_MEMORY_GROWTH replaces the ArrayBuffer. */
  private static ensureHeapViews(): void {
    if (!this.module) return;
    if (!this.playfieldView || this.playfieldView.buffer !== this.module.HEAP8.buffer) {
      this.bindHeapViews();
    }
  }

  private static reset(): void {
    this.module = null;
    this.playfieldView = null;
    this.pieceStateView = null;
    this.playfieldPtr = 0;
    this.pieceStatePtr = 0;
    this.loadedUrl = '';
    this.initFn = null;
    this.resizeFn = null;
    this.renderFn = null;
    this.renderDualFrameFn = null;
    this.getPlayfieldPtrFn = null;
    this.getPieceStatePtrFn = null;
    this.updatePlayfieldFn = null;
    this.updatePieceStateFn = null;
    this.isGpuActiveFn = null;
    this.getBackendFn = null;
    this.getSurfaceHdrStateFn = null;
    this.presentation = null;
    this.setBlockTextureFn = null;
    this.setMaterialMapFn = null;
    this.blockTextureReady = false;
    this.device = null;
    this.offscreen = false;
    this.beginCaptureFn = null;
    this.captureStateFn = null;
    this.captureWidthFn = null;
    this.captureHeightFn = null;
    this.capturePtrFn = null;
    this.onCaptureDone = null;
    this.backend = RendererBackend.NONE;
    this.loaded = false;
  }
}
