/**
 * Page helpers shared by the E2E specs: boot a renderer, collect console errors, force "no WebGPU
 * adapter", inject the simulator-derived board, and capture the board canvas.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, type BrowserContext, type Page } from '@playwright/test';
import { PNG } from 'pngjs';

import type { FrameFixture } from './frameFixture.js';
import { classifyConsole, type RendererId } from './knownIssues.js';

export const FATAL_OVERLAY_ID = 'tetris-fatal-webgpu-overlay';
export const RENDERER_BADGE_ID = 'renderer-badge';

export const FRAME_FIXTURE: FrameFixture = JSON.parse(
  readFileSync(join(import.meta.dirname, 'fixtures', 'frame.json'), 'utf8'),
) as FrameFixture;

export interface BootOptions {
  /** `?renderer=` value, or omitted for the default `auto`. */
  renderer?: RendererId | 'auto';
  /** Append `?deterministic&seed=` and drive time from `page.clock`. */
  deterministic?: boolean;
  /** Make the browser report no WebGPU at all (`navigator.gpu` missing). */
  noGpu?: boolean;
  /** Make `requestAdapter()` resolve null (a browser that has WebGPU but no adapter). */
  nullAdapter?: boolean;
  /** Extra query parameters, e.g. `{ hdr: '1', capture: '1' }`. */
  query?: Record<string, string>;
}

export interface ConsoleLog {
  errors: string[];
}

/** Collect console errors and uncaught page errors. */
export function collectConsole(page: Page): ConsoleLog {
  const log: ConsoleLog = { errors: [] };
  page.on('console', (m) => {
    if (m.type() === 'error') log.errors.push(m.text());
  });
  page.on('pageerror', (e) => log.errors.push(e.message));
  return log;
}

/** Assert against the known-issue baseline (strict both ways); see knownIssues.ts. */
export function expectConsole(renderer: RendererId, log: ConsoleLog): void {
  const { unexpected, stale } = classifyConsole(renderer, log.errors);
  expect(unexpected, 'unexpected console errors').toEqual([]);
  expect(
    stale.map((k) => `${k.pattern} (${k.why}) no longer occurs — delete it from tests/e2e/knownIssues.ts`),
    'stale known-issue entries',
  ).toEqual([]);
}

/**
 * The TS WebGPU renderer and the C++ renderer present OFFSCREEN in this suite (`?present=offscreen`, src/webgpu/offscreenPresent.ts).
 *
 * Playwright's software adapter (headless SwiftShader) can configure a WebGPU canvas but cannot back one:
 * the first `getCurrentTexture()` logs "Could not find SharedImageBackingFactory ... WebgpuSwapChainTexture",
 * the GPU process drops the device ("A valid external Instance reference no longer exists") and the page can
 * crash. Nothing about rendering changes except where the last pass writes; frames are read back through the
 * ordinary capture path. A test that wants the real canvas path passes `query: { present: 'canvas' }`.
 */
function usesOffscreenPresent(options: BootOptions): boolean {
  const r = options.renderer ?? 'auto';
  return (r === 'webgpu' || r === 'auto' || r === 'webgpu-cpp') && !options.query?.present;
}

export function bootUrl(options: BootOptions, seed = FRAME_FIXTURE.seed): string {
  const params = new URLSearchParams();
  if (options.renderer && options.renderer !== 'auto') params.set('renderer', options.renderer);
  if (usesOffscreenPresent(options)) params.set('present', 'offscreen');
  if (options.deterministic) {
    params.set('deterministic', '1');
    params.set('seed', String(seed));
  }
  for (const [k, v] of Object.entries(options.query ?? {})) params.set(k, v);
  const q = params.toString();
  return q ? `?${q}` : '';
}

/**
 * Make the boot fail the way a broken shader does: the block fragment shader gets a syntax error, so its
 * pipeline is invalid. Installed before the page loads; only the `@fragment` entry of the block shader is
 * touched (it is the only module that declares `fn main(@location(0) vWorldPos`), so the rest of the
 * renderer is healthy and a blank board is the only symptom a player would get without the fatal overlay.
 */
export async function breakBlockPipeline(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const original = GPUDevice.prototype.createShaderModule;
    GPUDevice.prototype.createShaderModule = function (descriptor: GPUShaderModuleDescriptor) {
      if (descriptor.code.includes('vWorldPos : vec4f') && descriptor.code.includes('@fragment')) {
        return original.call(this, { ...descriptor, code: descriptor.code.replace('@fragment', '@fragmen') });
      }
      return original.call(this, descriptor);
    };
  });
}

/**
 * The C++ twin of {@link breakBlockPipeline}: the C++ block shader (the only module that declares the
 * `instPos` instance attribute) gets a syntax error in its fragment stage. `createShaderModule` still
 * returns an object — the error is reported asynchronously — which is exactly why the loader wraps
 * `init_renderer` in a validation error scope.
 */
export async function breakCppBlockPipeline(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const original = GPUDevice.prototype.createShaderModule;
    GPUDevice.prototype.createShaderModule = function (descriptor: GPUShaderModuleDescriptor) {
      if (descriptor.code.includes('instPos : vec3f') && descriptor.code.includes('@fragment')) {
        return original.call(this, { ...descriptor, code: descriptor.code.replace('@fragment', '@fragmen') });
      }
      return original.call(this, descriptor);
    };
  });
}

/**
 * After boot, make every command encoder throw (what the first frame did when `writeTimestamp` was
 * unavailable): the renderer is alive at boot and then fails every frame.
 */
export async function breakRendererAfterBoot(page: Page): Promise<void> {
  await page.evaluate(() => {
    GPUDevice.prototype.createCommandEncoder = function () {
      throw new Error('e2e: injected renderer failure');
    };
  });
}

export async function boot(page: Page, options: BootOptions = {}): Promise<void> {
  if (options.noGpu) {
    await page.addInitScript(() => {
      // A browser without WebGPU: `'gpu' in navigator` is false and navigator.gpu is undefined.
      delete (Navigator.prototype as unknown as Record<string, unknown>).gpu;
      Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true });
    });
  }
  if (options.nullAdapter) {
    await page.addInitScript(() => {
      const gpu = (navigator as Navigator & { gpu?: { requestAdapter: () => Promise<unknown> } }).gpu;
      if (gpu) gpu.requestAdapter = async () => null;
    });
  }
  if (options.deterministic) {
    // Fake time is part of the frame (shader `time`, piece bob, particle dt are all derived from
    // performance.now), so it must be identical on every run. Pause it at a fixed instant BEFORE
    // boot: the app's async boot (fetch, WebGPU) proceeds on real time without moving the fake
    // clock, so the view's start time is always the same fake instant, and every later frame is
    // reached by a fixed sequence of `runFor` steps.
    await page.clock.install({ time: 0 });
    await page.clock.pauseAt(1);
  }
  await page.goto(bootUrl(options));
  await waitForBoot(page);
}

/**
 * Poll `predicate` in the page until it is truthy, sleeping on a real timer. Deliberately not
 * `page.waitForFunction`: its rAF polling never fires while `page.clock` has animation frames
 * frozen. Never ticks the fake clock — that would make fake time depend on how long boot took.
 */
export async function until<A>(
  page: Page,
  predicate: (arg: A) => unknown,
  arg: A,
  { timeoutMs = 60_000, what = 'condition' }: { timeoutMs?: number; what?: string } = {},
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await page.evaluate(predicate as never, arg as never)) return;
    if (Date.now() > deadline) throw new Error(`timed out after ${timeoutMs}ms waiting for ${what}`);
    await page.waitForTimeout(50);
  }
}

/** Resolves once the game is wired up (`window.game`) or the fatal overlay replaced the page. */
export async function waitForBoot(page: Page): Promise<void> {
  await until(
    page,
    (overlayId: string) => !!(window as unknown as { game?: unknown }).game || !!document.getElementById(overlayId),
    FATAL_OVERLAY_ID,
    { what: 'the game to boot or the fatal overlay to appear' },
  );
}

export async function probe(page: Page): Promise<Record<string, unknown> | undefined> {
  return page.evaluate(() => (window as unknown as { webgpuProbe?: Record<string, unknown> }).webgpuProbe);
}

export async function rendererName(page: Page): Promise<string | undefined> {
  return page.evaluate(() => (window as unknown as { view?: { rendererName?: string } }).view?.rendererName);
}

export async function badgeText(page: Page): Promise<string | null> {
  return page.locator(`#${RENDERER_BADGE_ID}`).textContent();
}

/** Advance the fake clock in frame-sized steps, giving the GPU real time to finish each frame. */
export async function advance(page: Page, ms: number, stepMs = 100): Promise<void> {
  for (let t = 0; t < ms; t += stepMs) {
    await page.clock.runFor(stepMs);
    await page.waitForTimeout(40);
  }
}

/** Wait until every `<video>` background shows a decoded frame (frozen on frame 0 by ?deterministic). */
export async function waitForVideoFrames(page: Page): Promise<void> {
  await until(
    page,
    // The background keeps a spare, source-less <video> for the next level; ignore elements with no src.
    () => Array.from(document.querySelectorAll('video')).filter((v) => v.currentSrc).every((v) => v.readyState >= 2),
    null,
    { timeoutMs: 30_000, what: 'background video frames' },
  );
}

/** Put the simulator-derived board (or an empty one) into the live game and redraw. */
export async function showBoard(page: Page, board: 'fixture' | 'empty'): Promise<void> {
  await page.evaluate(
    ({ fixture, which }) => {
      const w = window as unknown as {
        game: { reset(o: { seed: number }): void; playfield: Int8Array; activPiece: Record<string, unknown> };
        controller: { updateView(): void };
      };
      w.game.reset({ seed: fixture.seed });
      w.game.playfield.fill(0);
      if (which === 'fixture') {
        w.game.playfield.set(fixture.playfield);
        Object.assign(w.game.activPiece, {
          type: fixture.piece.type,
          x: fixture.piece.x,
          y: fixture.piece.y,
          rotation: fixture.piece.rotation,
          blocks: fixture.piece.blocks,
          _bounds: undefined,
        });
      }
      w.controller.updateView();
    },
    { fixture: FRAME_FIXTURE, which: board },
  );
}

/**
 * The playfield, in CSS px at the suite's fixed 1280x720 viewport, DPR 1 (playwright.config.ts).
 * Every renderer lays the board out through the same render metrics, so one rect serves all three.
 * Frames are clipped to it because the surrounding HUD is live DOM (timer, score, T-spin banner)
 * and the canvas itself spans the whole window.
 */
export const BOARD_CLIP = { x: 478, y: 36, width: 324, height: 648 } as const;

/**
 * Boot deterministically in a fresh page, draw `board`, let it settle, and return the board rect
 * as a PNG — or `null` when the renderer hard-failed to boot (fatal overlay, no game). A fresh page
 * per frame keeps frames independent (and lets one test take several).
 */
export async function captureFrame(
  context: BrowserContext,
  renderer: RendererId,
  board: 'fixture' | 'empty',
): Promise<Buffer | null> {
  const page = await context.newPage();
  try {
    if (renderer === 'webgpu' || renderer === 'webgpu-cpp') await lockQuality(page);
    await boot(page, { renderer, deterministic: true });
    if ((await page.locator(`#${FATAL_OVERLAY_ID}`).count()) > 0) return null;
    if (renderer === 'webgpu' || renderer === 'webgpu-cpp') {
      // No presented frame exists to screenshot (see usesOffscreenPresent): read the offscreen target back.
      return cropPng(await captureOffscreenCanvas(page, board), BOARD_CLIP);
    }
    await waitForVideoFrames(page);
    await showBoard(page, board);
    await advance(page, 1500);
    return await page.screenshot({ clip: BOARD_CLIP, animations: 'disabled' });
  } finally {
    await page.close();
  }
}


/** Adaptive quality / the resolution governor react to SwiftShader's slow frames and would change the backing size mid-run. */
const LOCK_QUALITY_SETTINGS = { version: 1, adaptiveQuality: false, lockQuality: true } as const;

/**
 * Draw `board` with a WebGPU renderer (TS or C++) and read the offscreen frame back as a PNG of the whole canvas.
 *
 * SwiftShader executes a 720p frame in about a second while the rAF loop submits sixty a second, so a free-running
 * loop leaves an unbounded backlog and a readback never completes. The game loop is paused and exactly three frames are
 * driven by hand (two to settle, one to capture), each awaited. The start-of-game level-up surge decays with
 * `exp(-t / 0.66 s)` and the post shader's inversion saturates while it is above 1 (a flat 50% grey), so the effect
 * clock is advanced on the CPU first: that costs no GPU frames.
 */
export async function captureOffscreenCanvas(page: Page, board: 'fixture' | 'empty'): Promise<Buffer> {
  await page.evaluate(() => (window as unknown as { controller: { pause(): void } }).controller.pause());
  const b64 = await page.evaluate(
    async ({ fixture, which }) => {
      const w = window as unknown as {
        game: { reset(o: { seed: number }): void; playfield: Int8Array; activPiece: Record<string, unknown>; getState(): unknown };
        view: {
          state: unknown;
          render(dt: number): void;
          captureFrame(): Promise<Blob>;
          device?: GPUDevice;
          visualEffects: { updateEffects(dt: number): void };
        };
      };
      const { game: g, view: v } = w;
      g.reset({ seed: fixture.seed });
      g.playfield.fill(0);
      if (which === 'fixture') {
        g.playfield.set(fixture.playfield);
        Object.assign(g.activPiece, {
          type: fixture.piece.type,
          x: fixture.piece.x,
          y: fixture.piece.y,
          rotation: fixture.piece.rotation,
          blocks: fixture.piece.blocks,
          _bounds: undefined,
        });
      }
      v.visualEffects.updateEffects(10);
      const draw = async (): Promise<void> => {
        v.state = g.getState();
        v.render(1 / 60);
        // The TS view exposes its device; the C++ view's readback (captureFrame) waits on the GPU itself.
        await v.device?.queue.onSubmittedWorkDone();
      };
      await draw();
      await draw();
      const captured = v.captureFrame();
      await draw();
      const buf = new Uint8Array(await (await captured).arrayBuffer());
      let s = '';
      for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      return btoa(s);
    },
    { fixture: FRAME_FIXTURE, which: board },
  );
  return Buffer.from(b64, 'base64');
}

/** Crop a PNG to `clip` (CSS px == canvas px at the suite's DPR 1). */
export function cropPng(png: Buffer, clip: { x: number; y: number; width: number; height: number }): Buffer {
  const src = PNG.sync.read(png);
  const out = new PNG({ width: clip.width, height: clip.height });
  PNG.bitblt(src, out, clip.x, clip.y, clip.width, clip.height, 0, 0);
  return PNG.sync.write(out);
}

/** The settings that stop the quality governor from resizing the backing store while a golden is captured. */
export async function lockQuality(page: Page): Promise<void> {
  await page.addInitScript((settings) => {
    localStorage.setItem('tetris_settings', JSON.stringify(settings));
  }, LOCK_QUALITY_SETTINGS);
}

/**
 * For tests that let the game loop free-run in real time (the piece falls, the clock runs...): a cheap
 * render so the software GPU is not buried. A SwiftShader frame at 720p and default quality takes about a
 * second while rAF submits sixty a second, and that backlog is still draining when the NEXT test boots a page
 * on the same GPU process, which then takes tens of seconds to start. Low quality at 640x360 is roughly
 * twenty times cheaper per frame; it still boots, compiles and runs every pipeline the board needs.
 */
export async function cheapFrames(page: Page): Promise<void> {
  await page.setViewportSize({ width: 640, height: 360 });
  await page.addInitScript(() => {
    localStorage.setItem('tetris_settings', JSON.stringify({ version: 1, quality: 'low', adaptiveQuality: false, lockQuality: true }));
  });
}
