import { describe, expect, it } from 'vitest';

import { GpuScopeError, withGpuErrorScope, type ScopedDevice } from '../src/viewCpp/gpuErrorScope.js';

/** A device whose scopes behave like WebGPU's: a stack, popped in reverse, each holding what was reported while open. */
function fakeDevice(report: (filter: string) => string | null): { device: ScopedDevice; log: string[] } {
  const log: string[] = [];
  const stack: string[] = [];
  const device: ScopedDevice = {
    pushErrorScope(filter) {
      log.push(`push:${filter}`);
      stack.push(filter);
    },
    async popErrorScope() {
      const filter = stack.pop()!;
      log.push(`pop:${filter}`);
      const message = report(filter);
      return message === null ? null : { message };
    },
  };
  return { device, log };
}

describe('withGpuErrorScope', () => {
  it('returns the callback result when the device reports nothing', async () => {
    const { device, log } = fakeDevice(() => null);
    await expect(withGpuErrorScope(device, 'init', () => 1)).resolves.toBe(1);
    // Nested and popped in reverse: validation closes before internal.
    expect(log).toEqual(['push:internal', 'push:validation', 'pop:validation', 'pop:internal']);
  });

  it('turns a validation error into a GpuScopeError that names the label and the headline only', async () => {
    const { device } = fakeDevice((f) =>
      f === 'validation' ? 'The sample count (0) of the texture is not supported.\n - While validating [TextureDescriptor].' : null,
    );
    const err = await withGpuErrorScope(device, 'cpp init_renderer', () => 1).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GpuScopeError);
    expect((err as Error).message).toBe('cpp init_renderer: The sample count (0) of the texture is not supported.');
  });

  it('reports every scope that caught something and still pops all of them', async () => {
    const { device, log } = fakeDevice((f) => `${f} problem`);
    const err = (await withGpuErrorScope(device, 'x', () => 0).catch((e: unknown) => e)) as GpuScopeError;
    expect(err.messages).toEqual(['validation problem', 'internal problem']);
    expect(err.message).toContain('(+1 more)');
    expect(log.filter((l) => l.startsWith('pop:'))).toHaveLength(2);
  });

  it('pops the scopes even when the callback throws, and rethrows its error when the GPU is clean', async () => {
    const { device, log } = fakeDevice(() => null);
    await expect(
      withGpuErrorScope(device, 'x', () => {
        throw new Error('wasm trap');
      }),
    ).rejects.toThrow('wasm trap');
    expect(log.filter((l) => l.startsWith('pop:'))).toHaveLength(2);
  });

  it('prefers the GPU error over the thrown one (it is the root cause)', async () => {
    const { device } = fakeDevice((f) => (f === 'validation' ? 'bad descriptor' : null));
    await expect(
      withGpuErrorScope(device, 'x', () => {
        throw new Error('follow-on failure');
      }),
    ).rejects.toThrow('x: bad descriptor');
  });
});
