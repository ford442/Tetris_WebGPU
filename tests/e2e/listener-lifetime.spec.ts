/**
 * Scopes release what they registered, in a real page (docs/ARCHITECTURE.md "Listener lifetimes").
 *
 * - `Controller.destroy()` used to remove only blur + visibilitychange and leave keydown/keyup attached.
 * - A disposed view left its video background in the page (and animating); see
 *   tests/listener-lifetime.test.ts for the rAF / listener counts.
 */
import { expect, test, type Page } from '@playwright/test';

import { boot, collectConsole, until } from './app.js';
import { classifyConsole } from './knownIssues.js';

interface Hooks {
  game: { getState(): { elapsedMs: number } };
  controller: { isPaused: boolean; destroy(): void };
  view: { dispose(): void; reactiveVideoBackground: { videoElement: HTMLVideoElement; secondaryVideo: HTMLVideoElement; glitchOverlay: HTMLElement } };
}

const isPaused = (page: Page) => page.evaluate(() => (window as unknown as Hooks).controller.isPaused);

test('Controller.destroy() detaches the keyboard and focus handlers', async ({ page }) => {
  const log = collectConsole(page);
  await boot(page, { renderer: 'webgl2' });
  await until(page, () => (window as unknown as Hooks).game.getState().elapsedMs > 300, null, { what: 'the match clock to run' });

  // Alive: Escape pauses and resumes.
  await page.keyboard.press('Escape');
  await expect.poll(() => isPaused(page)).toBe(true);
  await page.keyboard.press('Escape');
  await expect.poll(() => isPaused(page)).toBe(false);

  await page.evaluate(() => (window as unknown as Hooks).controller.destroy());

  // Destroyed: neither Escape nor losing focus reaches it any more.
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.waitForTimeout(500);
  expect(await isPaused(page)).toBe(false);

  expect(classifyConsole('webgl2', log.errors).unexpected).toEqual([]);
});

test('disposing a view takes its video background out of the page', async ({ page }) => {
  const log = collectConsole(page);
  await boot(page, { renderer: 'webgl2' });

  const connected = () =>
    page.evaluate(() => {
      const bg = (window as unknown as Hooks).view.reactiveVideoBackground;
      return [bg.videoElement, bg.secondaryVideo, bg.glitchOverlay].map((el) => el.isConnected);
    });
  expect(await connected()).toEqual([true, true, true]);

  await page.evaluate(() => (window as unknown as Hooks).view.dispose());
  expect(await connected()).toEqual([false, false, false]);

  // The dead view's loop no longer touches the page: the page keeps running without errors.
  await page.waitForTimeout(500);
  expect(classifyConsole('webgl2', log.errors).unexpected).toEqual([]);
});
