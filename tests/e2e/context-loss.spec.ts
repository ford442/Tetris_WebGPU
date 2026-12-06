/**
 * WebGL2 context loss, twice, in a real browser. `WEBGL_lose_context` drives the same
 * `webglcontextlost` / `webglcontextrestored` events a GPU reset or mobile backgrounding does.
 *
 * What a player must get: the match stops behind an overlay (and cannot be resumed into a board that
 * is not drawn), the match clock does not run while it is stopped, and once the browser restores the
 * context the renderer has rebuilt itself, so resuming leaves a playable game that draws again.
 */
import { expect, test, type Page } from '@playwright/test';

import { boot, collectConsole, rendererName, until } from './app.js';
import { classifyConsole } from './knownIssues.js';

const OVERLAY = '#tetris-device-lost-overlay';

interface Hooks {
  game: { getState(): { elapsedMs: number } };
  view: { renderContextLost?: boolean; render(dt: number): void; canvasWebGPU: HTMLCanvasElement };
  controller: { isPaused: boolean; isPlaying: boolean; resume(): void };
  __loseContext?: WEBGL_lose_context;
}

const elapsedMs = (page: Page) => page.evaluate(() => (window as unknown as Hooks).game.getState().elapsedMs);
const state = (page: Page) =>
  page.evaluate(() => ({
    lost: (window as unknown as Hooks).view.renderContextLost === true,
    paused: (window as unknown as Hooks).controller.isPaused,
  }));

/**
 * Draw one frame ourselves and count the canvas pixels that came out non-transparent. The drawing
 * buffer is only readable in the task that drew it, hence the render + readPixels pair in one go.
 */
const drawnPixels = (page: Page) =>
  page.evaluate(() => {
    const { view } = (window as unknown as Hooks);
    const canvas = view.canvasWebGPU;
    const gl = canvas.getContext('webgl2') as WebGL2RenderingContext;
    view.render(0);
    const pixels = new Uint8Array(canvas.width * canvas.height * 4);
    gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    let lit = 0;
    for (let i = 3; i < pixels.length; i += 4) if (pixels[i] !== 0) lit++;
    return lit;
  });

test('losing the WebGL2 context twice pauses behind an overlay, then rebuilds into a playable, drawing game', async ({ page }) => {
  const log = collectConsole(page);
  await boot(page, { renderer: 'webgl2' });
  expect(await rendererName(page)).toBe('webgl2');

  await page.evaluate(() => {
    const gl = (window as unknown as Hooks).view.canvasWebGPU.getContext('webgl2') as WebGL2RenderingContext;
    (window as unknown as Hooks).__loseContext = gl.getExtension('WEBGL_lose_context') ?? undefined;
  });
  expect(await page.evaluate(() => !!(window as unknown as Hooks).__loseContext), 'WEBGL_lose_context is available').toBe(true);

  await until(page, () => (window as unknown as Hooks).game.getState().elapsedMs > 300, null, { what: 'the match clock to run' });
  expect(await drawnPixels(page), 'the board draws before the loss').toBeGreaterThan(0);

  for (let cycle = 1; cycle <= 2; cycle++) {
    // --- loss: the match stops, behind an overlay.
    await page.evaluate(() => (window as unknown as Hooks).__loseContext?.loseContext());
    await expect(page.locator(OVERLAY)).toHaveCount(1);
    await expect.poll(() => state(page)).toEqual({ lost: true, paused: true });

    // The clock is frozen, and neither the keyboard nor a direct call can resume a board nobody sees.
    const frozenAt = await elapsedMs(page);
    await page.keyboard.press('Escape');
    await page.evaluate(() => (window as unknown as Hooks).controller.resume());
    await page.waitForTimeout(500);
    expect(await state(page), `cycle ${cycle}: still paused after resume attempts`).toEqual({ lost: true, paused: true });
    expect(await elapsedMs(page), `cycle ${cycle}: the match clock did not run while lost`).toBe(frozenAt);

    // --- restore: the renderer rebuilds itself; the match stays paused until the player resumes.
    await page.evaluate(() => (window as unknown as Hooks).__loseContext?.restoreContext());
    await expect(page.locator(OVERLAY)).toHaveCount(0);
    expect(await state(page)).toEqual({ lost: false, paused: true });
    expect(await drawnPixels(page), `cycle ${cycle}: the rebuilt renderer draws the board`).toBeGreaterThan(0);

    // --- resume: playable again.
    await page.evaluate(() => (window as unknown as Hooks).controller.resume());
    expect((await state(page)).paused).toBe(false);
    await until(page, (from: number) => (window as unknown as Hooks).game.getState().elapsedMs > from + 300, frozenAt, {
      what: `the match clock to run again after restore ${cycle}`,
    });
  }

  // Nothing threw along the way. (Chrome's own "context lost" notices are warnings, not errors.)
  const { unexpected } = classifyConsole('webgl2', log.errors);
  expect(unexpected).toEqual([]);
});
