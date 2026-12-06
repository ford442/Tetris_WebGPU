/**
 * The shared canvas-sizing policy (src/view/canvasSizing.ts) used by all three renderers, and the
 * exact device-pixel path it feeds into resolveBackingSize.
 */
import { describe, expect, it, vi } from 'vitest';

import { CanvasSizer, type CanvasSize, type CanvasSizingEnv } from '../src/view/canvasSizing.js';
import { resolveBackingSize } from '../src/webgpu/renderResolution.js';

type Listener = () => void;

function fakeEnv(opts: { observer?: boolean; dpr?: number } = {}) {
  const listeners = new Set<Listener>();
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: opts.dpr ?? 1,
    addEventListener: (_: string, l: Listener) => listeners.add(l),
    removeEventListener: (_: string, l: Listener) => listeners.delete(l),
  };
  let callback: ResizeObserverCallback | null = null;
  const observed: Array<{ box?: string }> = [];
  let disconnected = false;
  class FakeObserver {
    constructor(cb: ResizeObserverCallback) { callback = cb; }
    observe(_: Element, options?: ResizeObserverOptions) { observed.push({ box: options?.box }); }
    unobserve() {}
    disconnect() { disconnected = true; }
  }
  const env = {
    window: win,
    ResizeObserver: opts.observer === false ? undefined : FakeObserver,
  } as unknown as CanvasSizingEnv;
  const observe = (cssWidth: number, cssHeight: number, devW: number, devH: number) =>
    callback?.([{
      contentRect: { width: cssWidth, height: cssHeight },
      devicePixelContentBoxSize: [{ inlineSize: devW, blockSize: devH }],
    } as unknown as ResizeObserverEntry], {} as ResizeObserver);
  return { env, win, listeners, observe, observed, isDisconnected: () => disconnected };
}

const canvas = {} as HTMLCanvasElement;

describe('CanvasSizer', () => {
  it('observes the device-pixel content box and reports window resizes', () => {
    const f = fakeEnv();
    const sizes: CanvasSize[] = [];
    new CanvasSizer(canvas, (s) => sizes.push(s), f.env);
    expect(f.observed).toEqual([{ box: 'device-pixel-content-box' }]);
    f.win.innerWidth = 1000;
    f.listeners.forEach((l) => l());
    expect(sizes).toEqual([{ cssWidth: 1000, cssHeight: 720, devicePixelRatio: 1 }]);
  });

  it('measures the exact ratio, and re-sizes on a DPR-only change (monitor move / zoom)', () => {
    const f = fakeEnv({ dpr: 1.25 });
    const onResize = vi.fn();
    const sizer = new CanvasSizer(canvas, onResize, f.env);
    f.observe(1280, 720, 1600, 900); // first observation: recorded, not emitted
    expect(onResize).not.toHaveBeenCalled();
    expect(sizer.current()).toEqual({ cssWidth: 1280, cssHeight: 720, devicePixelRatio: 1.25, devicePixelSize: { width: 1600, height: 900 } });
    f.observe(1280, 720, 1600, 900); // same ratio: nothing to do
    expect(onResize).not.toHaveBeenCalled();
    f.observe(1280, 720, 2560, 1440); // moved to a 2x screen, no window resize event
    expect(onResize).toHaveBeenCalledTimes(1);
    expect(onResize.mock.calls[0]![0]).toMatchObject({ devicePixelRatio: 2, devicePixelSize: { width: 2560, height: 1440 } });
  });

  it('falls back to window.devicePixelRatio without a ResizeObserver', () => {
    const f = fakeEnv({ observer: false, dpr: 1.5 });
    const sizer = new CanvasSizer(canvas, () => {}, f.env);
    expect(sizer.current()).toEqual({ cssWidth: 1280, cssHeight: 720, devicePixelRatio: 1.5 });
  });

  it('dispose() removes the window listener and disconnects the observer; later events are ignored', () => {
    const f = fakeEnv();
    const onResize = vi.fn();
    const sizer = new CanvasSizer(canvas, onResize, f.env);
    expect(f.listeners.size).toBe(1);
    sizer.dispose();
    sizer.dispose();
    expect(f.listeners.size).toBe(0);
    expect(f.isDisconnected()).toBe(true);
    f.observe(1280, 720, 2560, 1440);
    expect(onResize).not.toHaveBeenCalled();
  });
});

describe('resolveBackingSize with an exact device-pixel size', () => {
  const base = { cssWidth: 1279, cssHeight: 719, devicePixelRatio: 1.25, renderScale: 1, quality: 'ultra' as const };

  it('uses the measured size when nothing scales or caps the backing store', () => {
    // floor(1279 * 1.25) = 1598, but the compositor rounds the box to 1599 device pixels.
    expect(resolveBackingSize(base)).toMatchObject({ width: 1598 });
    expect(resolveBackingSize({ ...base, devicePixelSize: { width: 1599, height: 899 } })).toMatchObject({ width: 1599, height: 899, cap: 'none' });
  });

  it('ignores it when render scale, the governor or a cap changes the size', () => {
    const exact = { width: 1599, height: 899 };
    expect(resolveBackingSize({ ...base, renderScale: 0.5, devicePixelSize: exact }).width).toBe(Math.floor(1279 * 0.625));
    expect(resolveBackingSize({ ...base, factor: 0.5, devicePixelSize: exact }).width).toBe(Math.floor(1279 * 0.625));
    expect(resolveBackingSize({ ...base, devicePixelRatio: 3, devicePixelSize: exact }).cap).toBe('dpr');
  });
});

describe('renderer views', () => {
  it('all three size through CanvasSizer, with no inline-bound (unremovable) resize listener', async () => {
    const { readFileSync } = await import('node:fs');
    for (const file of ['src/viewWebGPU.ts', 'src/viewWebGL2/viewWebGL2.ts', 'src/viewCpp/EmscriptenView.ts']) {
      const src = readFileSync(file, 'utf8');
      expect(src, file).toContain('new CanvasSizer(');
      expect(src, file).toMatch(/dispose\(\): void \{[\s\S]*?this\.sizer\?\.dispose\(\)/);
      expect(src, file).not.toMatch(/addEventListener\('resize'/);
      expect(src, file).not.toMatch(/window\.devicePixelRatio \|\| 1;\n\s*this\.canvasWebGPU\.width = Math\.floor/);
    }
  });
});
