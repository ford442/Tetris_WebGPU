/**
 * Input in a real browser: gamepad-only play (menus, Marathon, game over → retry), Local 2P with two
 * pads, hot-plug, and the rebinding / handling UI persisting across a reload.
 *
 * Pads are faked through `navigator.getGamepads` + the connect events, so the real polling,
 * assignment and menu-navigation code runs; only the hardware is absent.
 */

import { expect, test, type Page } from '@playwright/test';

import { boot, cheapFrames, until } from './app.js';

/** Standard-mapping button indices. */
const B = { a: 0, b: 1, x: 2, y: 3, start: 9, up: 12, down: 13, left: 14, right: 15 } as const;

async function installFakePads(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    const pads: (object | null)[] = [null, null, null, null];
    w.__rumbles = [] as unknown[];
    navigator.getGamepads = () => pads as unknown as (Gamepad | null)[];
    w.__setPad = (i: number, pressed: number[] = [], axes: number[] = [0, 0]) => {
      pads[i] = {
        index: i,
        id: `Fake Pad ${i} (STANDARD GAMEPAD)`,
        connected: true,
        mapping: 'standard',
        buttons: Array.from({ length: 17 }, (_, b) => ({ pressed: pressed.includes(b), touched: false, value: pressed.includes(b) ? 1 : 0 })),
        axes: [axes[0] ?? 0, axes[1] ?? 0, 0, 0],
        timestamp: performance.now(),
        vibrationActuator: {
          playEffect: (...args: unknown[]) => {
            (w.__rumbles as unknown[]).push(args);
            return Promise.resolve('complete');
          },
        },
      };
    };
    w.__plug = () => window.dispatchEvent(new Event('gamepadconnected'));
    w.__unplug = (i: number) => {
      pads[i] = null;
      window.dispatchEvent(new Event('gamepaddisconnected'));
    };
  });
}

const setPad = (page: Page, i: number, pressed: number[] = [], axes: number[] = [0, 0]) =>
  page.evaluate(([idx, p, a]) => (window as unknown as { __setPad(i: number, p: number[], a: number[]): void }).__setPad(idx, p, a), [i, pressed, axes] as const);

const plug = (page: Page) => page.evaluate(() => (window as unknown as { __plug(): void }).__plug());

/** Hold `buttons` on pad `i` until `done` is true in the page (frames can be slow under SwiftShader), then release. */
async function holdUntil<A>(page: Page, i: number, buttons: number[], done: (arg: A) => unknown, arg: A, what: string): Promise<void> {
  await setPad(page, i, buttons);
  try {
    await until(page, done, arg, { timeoutMs: 20_000, what });
  } finally {
    await setPad(page, i, []);
    // Frames are slow on a software GPU: leave the button up for a few of them, so the release is seen
    // before the next press (a real press lasts tens of ms, far longer than this test's gap would).
    await page.waitForTimeout(400);
  }
}

interface SoloWindow {
  controller: {
    isPlaying: boolean;
    isPaused: boolean;
    game: { activPiece: { x: number; rotation: number }; runStats: { piecesPlaced: number; keyPresses: number }; isRunEnded: boolean; score: number; canHold: boolean };
  };
}
interface VersusWindow {
  controller: { players: { game: { activPiece: { x: number }; runStats: { piecesPlaced: number } } }[]; isPlaying: boolean };
}

const solo = <T>(page: Page, fn: (c: SoloWindow['controller']) => T) =>
  page.evaluate((src) => new Function('c', `return (${src})(c)`)((window as unknown as SoloWindow).controller), fn.toString());

// The Marathon test free-runs the game loop for ~30 s on a software GPU, and a page booted right after it stalls until the
// GPU process has drained (see `cheapFrames`; how long that takes varies). So end it by booting a throwaway page: the stall
// lands here, not in the next test, and a fixed sleep would only be a guess at how long it lasts.
test.afterEach(async ({ page }, testInfo) => {
  if (!testInfo.title.startsWith('Marathon')) return;
  test.setTimeout(testInfo.timeout + 150_000);
  await page.goto('about:blank');
  const probe = await page.context().newPage();
  try {
    await cheapFrames(probe);
    for (let attempt = 0; attempt < 2; attempt++) {
      const booted = await boot(probe, { renderer: 'auto' }).then(() => true, () => false);
      if (booted) break;
    }
  } finally {
    await probe.close();
  }
});

test.describe('gamepad only', () => {
  test('Marathon: start, move, rotate, hold, drop, pause / resume, menus, game over and retry', async ({ page }) => {
    // Uncaught exceptions only: the 404s for optional video assets are the suite's known console noise.
    const uncaught: string[] = [];
    page.on('pageerror', (e) => uncaught.push(e.message));
    await installFakePads(page);
    await cheapFrames(page);
    await boot(page, { renderer: 'auto' });
    await setPad(page, 0);
    await plug(page);

    // The game is already running behind the start screen at load; Start on the pad pauses it …
    expect(await solo(page, (c) => c.isPlaying)).toBe(true);
    await holdUntil(page, 0, [B.start], () => (window as unknown as SoloWindow).controller.isPaused, null, 'Start to pause');
    await expect(page.locator('#pause-menu')).toBeVisible();
    // … and the next Start resumes. Keep it held: the press that resumed must not pause it again.
    await setPad(page, 0, [B.start]);
    await until(page, () => (window as unknown as SoloWindow).controller.isPlaying, null, { what: 'Start to resume' });
    await page.waitForTimeout(800);
    expect(await solo(page, (c) => c.isPlaying && !c.isPaused), 'the Start that resumed must not pause again').toBe(true);
    await setPad(page, 0, []);
    await page.waitForTimeout(400);

    const x0 = await solo(page, (c) => c.game.activPiece.x);
    await holdUntil(page, 0, [B.left], (x: number) => (window as unknown as SoloWindow).controller.game.activPiece.x < x - 2, x0, 'the piece to slide left');

    const keys0 = await solo(page, (c) => c.game.runStats.keyPresses);
    await holdUntil(page, 0, [B.a], (n: number) => (window as unknown as SoloWindow).controller.game.runStats.keyPresses > n, keys0, 'A to rotate');

    await holdUntil(page, 0, [B.y], () => !(window as unknown as SoloWindow).controller.game.canHold, null, 'Y to hold');

    await holdUntil(page, 0, [B.up], (n: number) => (window as unknown as SoloWindow).controller.game.runStats.piecesPlaced > n, 0, 'D-pad up to hard drop');
    expect(await solo(page, (c) => c.game.runStats.keyPresses)).toBeGreaterThanOrEqual(4);
    // Rumble on the hard drop.
    await until(page, () => ((window as unknown as { __rumbles: unknown[] }).__rumbles.length > 0), null, { what: 'a rumble effect' });

    // Pause, move focus around the pause menu with the pad, close it with B (resume).
    await holdUntil(page, 0, [B.start], () => (window as unknown as SoloWindow).controller.isPaused, null, 'Start to pause');
    await expect(page.locator('#pause-menu')).toBeVisible();
    const focusBefore = await page.evaluate(() => document.activeElement?.id ?? '');
    await holdUntil(page, 0, [B.down], (id: string) => (document.activeElement?.id ?? '') !== id, focusBefore, 'D-pad down to move focus');
    await holdUntil(page, 0, [B.b], () => (window as unknown as SoloWindow).controller.isPlaying, null, 'B to resume');

    // Top out with hard drops, then retry with the pad.
    await setPad(page, 0, [B.up]);
    await until(page, () => (window as unknown as SoloWindow).controller.game.isRunEnded, null, { timeoutMs: 90_000, what: 'the stack to top out' });
    await setPad(page, 0, []);
    await expect(page.locator('#game-over-overlay')).toBeVisible();
    await expect(page.locator('#game-over-overlay')).toContainText('KEYS/PIECE');
    await holdUntil(page, 0, [B.start], () => !document.getElementById('game-over-overlay') && (window as unknown as SoloWindow).controller.isPlaying, null, 'Start to retry');
    expect(await solo(page, (c) => c.game.score)).toBe(0);
    expect(uncaught).toEqual([]);
  });

  test('hot-plug: unplugging mid-game pauses, replugging and pressing Start resumes', async ({ page }) => {
    await installFakePads(page);
    await cheapFrames(page);
    await boot(page, { renderer: 'auto' });
    await setPad(page, 0);
    await plug(page);
    await setPad(page, 0, [B.left]);
    await page.waitForTimeout(300);
    await page.evaluate(() => (window as unknown as { __unplug(i: number): void }).__unplug(0));
    await until(page, () => (window as unknown as SoloWindow).controller.isPaused, null, { what: 'the game to pause on unplug' });
    await setPad(page, 0);
    await plug(page);
    await holdUntil(page, 0, [B.start], () => (window as unknown as SoloWindow).controller.isPlaying, null, 'Start to resume');
    await setPad(page, 0, []);
  });

  test('Local 2P: two pads each drive their own board', async ({ page }) => {
    await installFakePads(page);
    await cheapFrames(page);
    await boot(page, { renderer: 'auto' });
    await setPad(page, 0);
    await setPad(page, 1);
    await plug(page);

    // Pad-only route to Local 2P: pause, MODE / MENU, pick the mode with left / right, START.
    const padStep = (button: number, done: string, what: string) =>
      holdUntil(page, 0, [button], (src: string) => new Function(`return (${src})()`)(), done, what);
    await padStep(B.start, '() => window.controller.isPaused', 'Start to pause');
    await padStep(B.down, "() => document.activeElement && document.activeElement.id === 'restart-button'", 'down to RESTART');
    await padStep(B.down, "() => document.activeElement && document.activeElement.id === 'menu-button'", 'down to MODE / MENU');
    await padStep(B.a, "() => document.activeElement && document.activeElement.id === 'game-mode-select'", 'A on MODE / MENU');
    for (let i = 1; i <= 5; i++) {
      await padStep(B.right, `() => document.getElementById('game-mode-select').selectedIndex === ${i}`, `right to mode ${i}`);
    }
    expect(await page.locator('#game-mode-select').inputValue()).toBe('versus');
    await padStep(B.down, "() => document.activeElement && document.activeElement.id === 'start-button'", 'down to START');
    await padStep(B.a, '() => window.controller.players && window.controller.isPlaying', 'A on START');
    await page.waitForTimeout(300);

    const xs = () => page.evaluate(() => (window as unknown as VersusWindow).controller.players.map((p) => p.game.activPiece.x));
    // Pad 0 acts first, so it takes player 1; pad 1 then takes player 2.
    const [p1x, p2x] = await xs();
    await holdUntil(page, 0, [B.left], (x: number) => (window as unknown as VersusWindow).controller.players[0]!.game.activPiece.x < x, p1x!, 'pad 0 to move player 1');
    await holdUntil(page, 1, [B.right], (x: number) => (window as unknown as VersusWindow).controller.players[1]!.game.activPiece.x > x, p2x!, 'pad 1 to move player 2');
    const after = await xs();
    expect(after[0]).toBeLessThan(p1x!);
    expect(after[1]).toBeGreaterThan(p2x!);

    await holdUntil(page, 1, [B.up], () => (window as unknown as VersusWindow).controller.players[1]!.game.runStats.piecesPlaced > 0, null, 'pad 1 to hard drop');
    expect(await page.evaluate(() => (window as unknown as VersusWindow).controller.players.map((p) => p.game.runStats.piecesPlaced))).toEqual([0, 1]);
  });
});

test.describe('rebinding and handling', () => {
  const startAndPause = async (page: Page) => {
    await page.evaluate(() => document.getElementById('start-button')!.click());
    await until(page, () => (window as unknown as SoloWindow).controller.isPlaying, null, { what: 'play' });
    await page.keyboard.press('Escape');
    await expect(page.locator('#pause-menu')).toBeVisible();
  };
  const bindings = (page: Page) =>
    page.evaluate(() => JSON.parse(localStorage.getItem('tetris_settings') ?? '{}').controls ?? null);

  test('rebind with conflict detection, handling sliders, reset — and all of it survives a reload', async ({ page }) => {
    // cheapFrames() rewrites tetris_settings on every load; this test needs the saved controls to stay.
    await page.setViewportSize({ width: 640, height: 360 });
    await page.addInitScript(() => {
      if (!localStorage.getItem('tetris_settings')) {
        localStorage.setItem('tetris_settings', JSON.stringify({ version: 1, quality: 'low', adaptiveQuality: false, lockQuality: true }));
      }
    });
    await boot(page, { renderer: 'auto' });
    await startAndPause(page);

    // A fresh profile shows the defaults, generated into the controls reference.
    await expect(page.locator('#controls-reference [data-row-id="key-rotateCW"]')).toContainText('X');

    // Rebind rotate clockwise to V.
    await page.getByRole('button', { name: 'Add a key to Rotate clockwise', exact: true }).first().click();
    await expect(page.locator('#controls-settings .input-status')).toContainText('Press a key');
    await page.keyboard.press('KeyV');
    await expect(page.getByRole('button', { name: 'Remove V from Rotate clockwise' })).toBeVisible();
    // The pause shortcut did not fire while capturing, and the reference follows the rebind.
    await expect(page.locator('#pause-menu')).toBeVisible();
    await expect(page.locator('#controls-reference [data-row-id="key-rotateCW"]')).toContainText('V');

    // Conflict: D already belongs to Player 2's "Move right".
    await page.getByRole('button', { name: 'Add a key to Move left', exact: true }).click();
    await page.keyboard.press('KeyD');
    await expect(page.locator('.input-conflict')).toBeVisible();
    await expect(page.locator('#controls-settings .input-status')).toContainText('already Player 2');
    await page.getByRole('button', { name: 'Keep existing' }).click();
    await expect(page.locator('.input-conflict')).toHaveCount(0);
    expect((await bindings(page)).bindings[0].left).toEqual(['ArrowLeft']);

    // Reserved keys are refused.
    await page.getByRole('button', { name: 'Add a key to Move left', exact: true }).click();
    await page.keyboard.press('KeyH');
    await expect(page.locator('#controls-settings .input-status')).toContainText('reserved');
    await page.keyboard.press('Escape'); // cancels the capture, does not resume
    await expect(page.locator('#pause-menu')).toBeVisible();

    // Handling: DAS 61, preset becomes Custom.
    await page.evaluate(() => {
      const el = document.getElementById('input-handling-das') as HTMLInputElement;
      el.value = '61';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await expect(page.locator('#input-handling-preset')).toHaveValue('custom');
    await page.locator('#input-handling-preset').selectOption('relaxed');
    await expect(page.locator('#input-handling-das')).toHaveValue('167');
    await page.evaluate(() => {
      const el = document.getElementById('input-handling-das') as HTMLInputElement;
      el.value = '61';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const saved = await bindings(page);
    expect(saved.bindings[0].rotateCW).toContain('KeyV');
    expect(saved.handling[0].das).toBe(61);

    await page.reload();
    await until(page, () => !!(window as unknown as { game?: unknown }).game, null, { what: 'the game to boot again' });
    await startAndPause(page);
    await expect(page.getByRole('button', { name: 'Remove V from Rotate clockwise' })).toBeVisible();
    await expect(page.locator('#input-handling-das')).toHaveValue('61');
    await expect(page.locator('#controls-reference [data-row-id="key-rotateCW"]')).toContainText('V');

    // Reset to defaults.
    await page.getByRole('button', { name: 'Reset all controls' }).click();
    await expect(page.getByRole('button', { name: 'Remove V from Rotate clockwise' })).toHaveCount(0);
    await expect(page.locator('#input-handling-das')).toHaveValue('100');
    expect((await bindings(page)).bindings[0].rotateCW).toEqual(['KeyX']);
  });

  test('a rebound key rotates the piece in the next game; the old key no longer does', async ({ page }) => {
    await cheapFrames(page);
    await boot(page, { renderer: 'auto' });
    await startAndPause(page);
    await page.getByRole('button', { name: 'Remove X from Rotate clockwise' }).click();
    await page.getByRole('button', { name: 'Add a key to Rotate clockwise', exact: true }).first().click();
    await page.keyboard.press('KeyV');
    await page.keyboard.press('Escape'); // resume
    await until(page, () => (window as unknown as SoloWindow).controller.isPlaying, null, { what: 'resume' });

    const rot0 = await solo(page, (c) => c.game.activPiece.rotation);
    await page.keyboard.press('KeyX');
    await page.waitForTimeout(300);
    expect(await solo(page, (c) => c.game.activPiece.rotation)).toBe(rot0);
    await page.keyboard.press('KeyV');
    await until(page, (r: number) => (window as unknown as SoloWindow).controller.game.activPiece.rotation !== r, rot0, { what: 'V to rotate' });
  });
});
