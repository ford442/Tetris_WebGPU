/** The dev extreme-camera flag is read from storage once, not per frame (src/dev/extremeCamera.ts). */
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('extreme camera flag', () => {
  it('reads localStorage once at load; polling and toggling do not read it again', async () => {
    const store = new Map([['tetris_debug_extreme_camera', '1']]);
    const getItem = vi.fn((k: string) => store.get(k) ?? null);
    const setItem = vi.fn((k: string, v: string) => store.set(k, v));
    vi.stubGlobal('localStorage', { getItem, setItem });
    const cam = await import('../src/dev/extremeCamera.js');
    for (let i = 0; i < 100; i++) expect(cam.isExtremeCamera()).toBe(true);
    expect(cam.toggleExtremeCamera()).toBe(false);
    expect(cam.isExtremeCamera()).toBe(false);
    expect(getItem).toHaveBeenCalledTimes(1);
    expect(setItem).toHaveBeenCalledWith('tetris_debug_extreme_camera', '0');
  });

  it('works without storage', async () => {
    const cam = await import('../src/dev/extremeCamera.js');
    expect(cam.isExtremeCamera()).toBe(false);
    expect(cam.toggleExtremeCamera()).toBe(true);
  });
});
