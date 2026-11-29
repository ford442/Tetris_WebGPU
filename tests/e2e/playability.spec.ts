/**
 * The TS WebGPU renderer is the default (`auto`) renderer, so "does the game play?" is a release gate.
 *
 * What was wrong when this file was written: the probe said `ok: true`, the console had validation errors,
 * the board drew nothing, and the active piece never left y = -2 (the first frame threw, and the rules loop
 * ended with it). CI was green because `knownIssues.ts` / `wgslBaseline.ts` asserted that it stayed broken.
 * These tests fail if any of that comes back, and they run with NO known-issue allowance for `webgpu`.
 *
 * Presentation: the frame is rendered offscreen (`?present=offscreen`, see app.ts `usesOffscreenPresent`)
 * because headless SwiftShader cannot back a WebGPU canvas. Real-canvas presentation on a real GPU is a
 * manual check (docs/gpu-testing.md).
 */

import { expect, test, type Page } from '@playwright/test';

import {
  boot,
  breakBlockPipeline,
  breakRendererAfterBoot,
  captureFrame,
  cheapFrames,
  collectConsole,
  expectConsole,
  FATAL_OVERLAY_ID,
  probe,
  until,
} from './app.js';
import { diffPngs } from './visualDiff.js';

/** A board with ~4 pieces covers a few percent of the board rect; anything less is "no blocks". */
const MIN_BLOCK_DIFF_RATIO = 0.02;

const hudTime = (page: Page) =>
  page.locator('#mode-hud-secondary-value').textContent();

test.describe('default renderer plays', () => {
  test('the piece falls, the clock runs, and the console stays clean', async ({ page }) => {
    const log = collectConsole(page);
    await cheapFrames(page);
    await boot(page, { renderer: 'auto' });
    expect(await probe(page)).toMatchObject({ ok: true, renderer: 'ts' });
    await expect(page.locator(`#${FATAL_OVERLAY_ID}`)).toHaveCount(0);

    const y0 = await page.evaluate(() => (window as unknown as { game: { activPiece: { y: number } } }).game.activPiece.y);
    // The rules loop runs on real time, independent of how fast the software GPU draws.
    await until(
      page,
      (start: number) => (window as unknown as { game: { activPiece: { y: number } } }).game.activPiece.y > start,
      y0,
      { timeoutMs: 15_000, what: 'the active piece to fall' },
    );
    await until(
      page,
      () => (window as unknown as { game: { getState(): { elapsedMs: number } } }).game.getState().elapsedMs > 500,
      null,
      { timeoutMs: 15_000, what: 'the match clock to advance' },
    );
    // The HUD shows it too (this read 0:00 forever when the rules loop died on the first frame).
    await expect.poll(() => hudTime(page), { timeout: 15_000 }).not.toBe('0:00');

    expectConsole('webgpu', log);
  });

  test('the board draws: a filled board differs from an empty one', async ({ context }) => {
    const filled = await captureFrame(context, 'webgpu', 'fixture');
    expect(filled, 'the TS WebGPU renderer hard-failed to boot').not.toBeNull();
    const empty = (await captureFrame(context, 'webgpu', 'empty'))!;
    const { ratio } = diffPngs(empty, filled!);
    expect(
      ratio,
      `only ${(ratio * 100).toFixed(3)}% of the board rect changed between an empty board and the fixture board — the board is not drawing blocks`,
    ).toBeGreaterThan(MIN_BLOCK_DIFF_RATIO);
  });

  test('GPU pass timers use timestampWrites and resolve on a device with timestamp-query', async ({ page }) => {
    const log = collectConsole(page);
    await cheapFrames(page);
    await boot(page, { renderer: 'webgpu' });
    const p = await probe(page);
    // The software adapter offers it; the timers must work, not merely not-throw.
    expect(p?.features).toContain('timestamp-query');
    expect(await page.evaluate(() => (window as unknown as { view: { passTimers: { enabled: boolean } } }).view.passTimers.enabled)).toBe(true);
    await expect
      .poll(
        () => page.evaluate(() => (window as unknown as { view: { passTimers: { completedReadbacks: number } } }).view.passTimers.completedReadbacks),
        { timeout: 60_000, intervals: [1000] },
      )
      .toBeGreaterThanOrEqual(1);
    expect(log.errors.filter((e) => /writeTimestamp|timestamp-query-inside-passes/.test(e))).toEqual([]);
  });
});

test.describe('a broken renderer is loud, never a blank board', () => {
  test('a pipeline that fails to build produces the fatal overlay (stage "pipeline"), not a blank board', async ({ page }) => {
    await breakBlockPipeline(page);
    await cheapFrames(page);
    await boot(page, { renderer: 'webgpu' });

    const overlay = page.locator(`#${FATAL_OVERLAY_ID}`);
    await expect(overlay).toBeVisible();
    await expect(overlay).toHaveAttribute('data-stage', 'pipeline');
    await expect(overlay).toContainText('shader pipeline');

    // The probe stops claiming the boot worked (it used to report ok: true on a dead renderer).
    const p = await probe(page);
    expect(p).toMatchObject({ ok: false, renderer: 'ts', failedStage: 'pipeline' });
    expect(String(p?.reason)).toContain('main pipeline');

    // No game was built behind the overlay.
    expect(await page.evaluate(() => !!(window as unknown as { game?: unknown }).game)).toBe(false);
  });

  test('a renderer that keeps throwing after boot stops the match behind the overlay, and the rules kept running until then', async ({ page }) => {
    const log = collectConsole(page);
    await cheapFrames(page);
    await boot(page, { renderer: 'webgpu' });
    await expect(page.locator(`#${FATAL_OVERLAY_ID}`)).toHaveCount(0);

    const frameOf = () =>
      page.evaluate(() => (window as unknown as { controller: { stepper: { frame: number } } }).controller.stepper.frame);
    const before = await frameOf();
    await breakRendererAfterBoot(page);

    // Failing frames do not stop the rules loop (it used to end with the first thrown frame)...
    await expect.poll(frameOf, { timeout: 5_000 }).toBeGreaterThan(before);
    // ...but a renderer that never recovers does not play on invisibly either.
    const overlay = page.locator(`#${FATAL_OVERLAY_ID}`);
    await expect(overlay).toBeVisible({ timeout: 10_000 });
    await expect(overlay).toHaveAttribute('data-stage', 'runtime');
    await expect(overlay).toContainText('stopped');
    expect(await page.evaluate(() => (window as unknown as { controller: { isPlaying: boolean } }).controller.isPlaying)).toBe(false);
    expect(log.errors.some((e) => e.includes('injected renderer failure'))).toBe(true);
  });
});
