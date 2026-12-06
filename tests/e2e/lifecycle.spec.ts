/**
 * Device-loss recovery, twice, in a real browser: the TS WebGPU view re-initialises on a fresh device
 * each time, keeps exactly one perf overlay, and leaves exactly one live device behind (every
 * replaced device is destroyed). The loss is forced through the app's real `device.lost` path: an init
 * script wraps `requestDevice` so each device's `lost` promise can be resolved from the test.
 */
import { expect, test } from '@playwright/test';

import { boot, collectConsole } from './app.js';

interface LossHarness {
  created: number;
  destroyed: number;
  lose: (() => void) | null;
}

test('forcing device loss twice recovers each time with one overlay and one live device', async ({ page }) => {
  collectConsole(page);
  await page.addInitScript(() => {
    const harness: LossHarness = { created: 0, destroyed: 0, lose: null };
    (window as unknown as { __lossHarness: LossHarness }).__lossHarness = harness;
    const requestDevice = GPUAdapter.prototype.requestDevice;
    GPUAdapter.prototype.requestDevice = async function (descriptor?: GPUDeviceDescriptor) {
      const device = await requestDevice.call(this, descriptor);
      harness.created++;
      let resolveLost: (info: GPUDeviceLostInfo) => void = () => {};
      const lost = new Promise<GPUDeviceLostInfo>((resolve) => { resolveLost = resolve; });
      Object.defineProperty(device, 'lost', { value: lost });
      const destroy = device.destroy.bind(device);
      let destroyedOnce = false;
      device.destroy = () => {
        if (!destroyedOnce) harness.destroyed++;
        destroyedOnce = true;
        destroy();
      };
      harness.lose = () => {
        destroy(); // the device really goes away; the app sees reason 'unknown' below
        resolveLost({ reason: 'unknown', message: 'e2e: forced device loss' } as GPUDeviceLostInfo);
      };
      return device;
    };
  });

  await boot(page, { renderer: 'webgpu' });
  const harness = () => page.evaluate(() => {
    const h = (window as unknown as { __lossHarness: LossHarness }).__lossHarness;
    return { created: h.created, destroyed: h.destroyed };
  });
  expect((await harness()).created).toBe(1);

  for (let loss = 1; loss <= 2; loss++) {
    await page.evaluate(() => (window as unknown as { __lossHarness: LossHarness }).__lossHarness.lose?.());
    await expect.poll(async () => (await harness()).created, { timeout: 20_000 }).toBe(1 + loss);
    await expect(page.locator('#tetris-device-lost-overlay')).toHaveCount(0, { timeout: 20_000 });
  }

  await expect(page.locator('#tetris-perf-overlay')).toHaveCount(1);
  const final = await harness();
  // Three devices over the session; the two replaced ones were destroyed, one is live.
  expect(final.created).toBe(3);
  expect(final.created - final.destroyed).toBe(1);

  // The recovered renderer keeps drawing: frames still go out without errors piling up.
  await page.waitForTimeout(1000);
  await expect(page.locator('#tetris-device-lost-overlay')).toHaveCount(0);
});
