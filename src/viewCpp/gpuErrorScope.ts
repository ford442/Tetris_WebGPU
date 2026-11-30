/**
 * Run a synchronous piece of GPU work inside validation error scopes and turn anything the browser
 * reports into a thrown error.
 *
 * Why this exists: WebGPU never throws for a bad descriptor, a bad bind group or a shader that fails
 * Tint — it hands back an *invalid* object and reports the error asynchronously. The C++ renderer's
 * `init_renderer` happily returned 1 while the console filled with "sample count (0) ... not
 * supported" and "[Invalid Texture]", and the boot probe recorded `ok: true`. Wrapping init (and the
 * first frame, and each upload) in a scope makes that a hard, greppable init failure instead.
 */

export interface ScopedDevice {
  pushErrorScope(filter: 'validation' | 'internal' | 'out-of-memory'): void;
  popErrorScope(): Promise<{ message: string } | null>;
}

export class GpuScopeError extends Error {
  constructor(
    readonly label: string,
    readonly messages: readonly string[],
  ) {
    super(`${label}: ${messages[0] ?? 'GPU error'}${messages.length > 1 ? ` (+${messages.length - 1} more)` : ''}`);
    this.name = 'GpuScopeError';
  }
}

/** First line only: Dawn messages carry a multi-line "While calling ..." backtrace. */
function headline(message: string): string {
  return message.split('\n', 1)[0]?.trim() ?? message;
}

/**
 * `fn` must be synchronous: the scope belongs to the device timeline, and an `await` inside it would
 * let unrelated work land in it. Scopes are popped in reverse order whether or not `fn` throws.
 */
export async function withGpuErrorScope<T>(device: ScopedDevice, label: string, fn: () => T): Promise<T> {
  device.pushErrorScope('internal');
  device.pushErrorScope('validation');
  let result: T;
  let thrown: unknown;
  let failed = false;
  try {
    result = fn();
  } catch (err) {
    failed = true;
    thrown = err;
  }
  const validation = await device.popErrorScope();
  const internal = await device.popErrorScope();
  const messages = [validation, internal].filter((e): e is { message: string } => e !== null).map((e) => headline(e.message));
  if (messages.length > 0) throw new GpuScopeError(label, messages);
  if (failed) throw thrown;
  return result!;
}
