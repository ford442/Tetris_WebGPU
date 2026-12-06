/**
 * Pausing does not count against your time, through the real Controller and the real pause key.
 *
 * `Game.modeElapsedMs` is what medals-style rewards, leaderboards and the HUD clock read. It only
 * advances in rules ticks, so three seconds of wall time spent paused must leave it exactly where it
 * was, and play must continue from there (not from three seconds later).
 */
import { expect, test, type Page } from '@playwright/test';

import { boot, collectConsole, until } from './app.js';
import { classifyConsole } from './knownIssues.js';

interface Hooks {
  game: { getState(): { elapsedMs: number } };
  controller: { isPaused: boolean; isPlaying: boolean };
}

const elapsed = (page: Page) =>
  page.evaluate(() => (window as unknown as Hooks).game.getState().elapsedMs);
const paused = (page: Page) =>
  page.evaluate(() => (window as unknown as Hooks).controller.isPaused);

test('three seconds paused do not add to the match time, and play resumes from where it stopped', async ({ page }) => {
  const log = collectConsole(page);
  await boot(page, { renderer: 'webgl2' });
  await until(page, () => (window as unknown as Hooks).game.getState().elapsedMs > 500, null, { what: 'the match clock to run' });

  await page.keyboard.press('Escape');
  await expect.poll(() => paused(page)).toBe(true);
  const frozenAt = await elapsed(page);

  await page.waitForTimeout(3000);
  expect(await elapsed(page), 'the clock did not move while paused').toBe(frozenAt);

  await page.keyboard.press('Escape');
  await expect.poll(() => paused(page)).toBe(false);
  await until(page, (from: number) => (window as unknown as Hooks).game.getState().elapsedMs > from + 300, frozenAt, {
    what: 'the clock to run again after resume',
  });

  // Roughly the time we actually played since resume, nowhere near the 3 s spent paused.
  const delta = (await elapsed(page)) - frozenAt;
  expect(delta).toBeGreaterThan(300);
  expect(delta, `resumed from ${frozenAt}, now ${frozenAt + delta}: the pause leaked into the clock`).toBeLessThan(2500);

  expect(classifyConsole('webgl2', log.errors).unexpected).toEqual([]);
});
