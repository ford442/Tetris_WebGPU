import { expect, test, type Locator } from '@playwright/test';
import { boot } from './app.js';

async function box(locator: Locator) {
  const rect = await locator.boundingBox();
  expect(rect).not.toBeNull();
  return rect!;
}

for (const viewport of [
  { width: 1280, height: 720 },
  { width: 1920, height: 1080 },
  { width: 390, height: 844 },
]) {
  test(`HUD and settings fit ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await boot(page, { renderer: 'webgl2' });
    await expect(page.locator('#tetris-fatal-webgpu-overlay')).toHaveCount(0);

    const selectors = [
      '.header h1', '.left-panel > .hold-piece-container', '.mode-select-box',
      '#mode-hud-box', '.left-panel > .score-box', '.high-score-box',
      '#lines', '#level-panel-box', '.right-panel > .next-piece-container:not(.p2-panel)',
      '#start-button', '#pause-button', '#replay-open-btn', '#settings-button', '#fullscreen-button',
    ];
    const boxes: Array<{ selector: string; rect: NonNullable<Awaited<ReturnType<Locator['boundingBox']>>> }> = [];
    for (const selector of selectors) {
      const element = page.locator(selector).first();
      await expect(element).toBeVisible();
      const rect = await box(element);
      boxes.push({ selector, rect });
      expect(rect.x, selector).toBeGreaterThanOrEqual(0);
      expect(rect.y, selector).toBeGreaterThanOrEqual(0);
      expect(rect.x + rect.width, selector).toBeLessThanOrEqual(viewport.width);
      expect(rect.y + rect.height, selector).toBeLessThanOrEqual(viewport.height);
    }
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i]!;
        const b = boxes[j]!;
        const overlap = a.rect.x < b.rect.x + b.rect.width && b.rect.x < a.rect.x + a.rect.width
          && a.rect.y < b.rect.y + b.rect.height && b.rect.y < a.rect.y + a.rect.height;
        expect(overlap, `${a.selector} overlaps ${b.selector}`).toBe(false);
      }
    }

    const panels = await page.locator('.left-panel, .right-panel').evaluateAll((els) =>
      els.map((el) => ({
        client: el.clientHeight, scroll: el.scrollHeight,
        clientWidth: el.clientWidth, scrollWidth: el.scrollWidth,
      })),
    );
    for (const panel of panels) {
      expect(panel.scroll).toBeLessThanOrEqual(panel.client + 1);
      expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth + 1);
    }
    const left = await box(page.locator('.left-panel'));
    const right = await box(page.locator('.right-panel'));
    if (viewport.width > 720) {
      expect(left.x + left.width).toBeLessThan(right.x);
      // The board's projected frame is approximately 0.45 viewport heights wide.
      expect(left.x + left.width).toBeLessThanOrEqual(viewport.width / 2 - viewport.height * 0.225);
      expect(right.x).toBeGreaterThanOrEqual(viewport.width / 2 + viewport.height * 0.225);
    } else {
      // The mobile canvas scales the centered, roughly 90%-height board frame to 58%.
      const boardTop = viewport.height / 2 - viewport.height * 0.45 * 0.58;
      const boardBottom = viewport.height / 2 + viewport.height * 0.45 * 0.58;
      expect(left.y + left.height).toBeLessThanOrEqual(boardTop);
      expect(right.y).toBeGreaterThanOrEqual(boardBottom);
    }
    const canvas = page.locator('#next-piece-canvas');
    const dimensions = await canvas.evaluate((el: HTMLCanvasElement) => ({ width: el.width, height: el.height }));
    expect(dimensions.width).toBe(120);
    expect(dimensions.height).toBeGreaterThanOrEqual(200);
    const canvasBox = await box(canvas);
    expect(canvasBox.width / canvasBox.height).toBeCloseTo(dimensions.width / dimensions.height, 2);

    const drawer = page.getByRole('dialog', { name: 'Settings' });
    await expect(drawer).toBeHidden();
    await page.locator('#settings-button').click();
    await expect(drawer).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { controller: { isPaused: boolean } }).controller.isPaused)).toBe(true);
    const drawerSize = await drawer.evaluate((el) => ({ client: el.clientHeight, scroll: el.scrollHeight }));
    expect(drawerSize.scroll).toBeLessThanOrEqual(drawerSize.client + 1);
    for (const id of ['glitch-button', 'bloom-button', 'wire-button', 'video-toggle', 'image-sampled-theme', 'music-toggle']) {
      await expect(drawer.locator(`#${id}`)).toBeVisible();
    }
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await expect.poll(() => page.evaluate(() => (window as unknown as { controller: { isPlaying: boolean } }).controller.isPlaying)).toBe(true);
    await expect(page.locator('#pause-menu')).toBeHidden();
    await expect(page.locator('#settings-button')).toBeFocused();
    await page.locator('#settings-button').click();
    await page.getByRole('button', { name: 'Close settings' }).click();
    await expect(drawer).toBeHidden();
  });

  test(`CPU and versus panels fit ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await boot(page, { renderer: 'webgl2' });
    await page.locator('#game-mode-select').selectOption('versus-cpu');
    await expect(page.locator('#cpu-difficulty-select')).toBeVisible();
    await page.locator('#game-mode-select').selectOption('versus');
    await page.locator('#start-button').click();
    await expect(page.locator('.p2-panel').first()).toBeVisible();
    const panels = page.locator('.left-panel, .right-panel');
    for (const panel of await panels.all()) {
      const size = await panel.evaluate((el) => ({
        height: el.clientHeight, scrollHeight: el.scrollHeight,
        width: el.clientWidth, scrollWidth: el.scrollWidth,
      }));
      expect(size.scrollHeight).toBeLessThanOrEqual(size.height + 1);
      expect(size.scrollWidth).toBeLessThanOrEqual(size.width + 1);
    }
    for (const element of await page.locator('.p2-panel, #settings-button').all()) {
      await expect(element).toBeVisible();
      const rect = await box(element);
      expect(rect.x).toBeGreaterThanOrEqual(0);
      expect(rect.y).toBeGreaterThanOrEqual(0);
      expect(rect.x + rect.width).toBeLessThanOrEqual(viewport.width);
      expect(rect.y + rect.height).toBeLessThanOrEqual(viewport.height);
    }
    await page.locator('#settings-button').click();
    await expect(page.locator('#settings-drawer')).toBeHidden();
    await expect(page.locator('#settings-unavailable')).toContainText('unavailable');
  });
}
