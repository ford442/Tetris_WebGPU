/**
 * Pipelines that cannot fail silently.
 *
 * `device.createRenderPipeline()` never throws on a bad shader or an incompatible state: it hands
 * back an *invalid* pipeline and reports the problem through the device's error scopes. Our setup
 * code only logged what those scopes caught, so a renderer whose block shader did not compile
 * reported a successful boot probe and then drew nothing — every draw is a validation error, the
 * board is blank, and nothing tells the player or CI.
 *
 * `createRenderPipelineAsync` / `createComputePipelineAsync` do the opposite: the promise REJECTS
 * with a `GPUPipelineError` when the pipeline is invalid (and the compile happens off the main
 * thread). These wrappers add the pipeline's label to the message and a typed error, so the boot
 * path can fail the probe with "pipeline "main pipeline": <Tint message>" instead of an opaque
 * "validation error".
 *
 * Use them for every pipeline the board needs to be drawn. Optional helpers that have their own
 * fallback (the GPU chores) may keep the sync API.
 */

export type PipelineKind = 'render' | 'compute';

export class GpuPipelineError extends Error {
  readonly label: string;
  readonly kind: PipelineKind;
  /** `GPUPipelineError.reason`: `validation` (bad shader/state) or `internal` (driver). */
  readonly reason: string;

  /**
   * @param detail the shaders' own compile error, when there is one. A pipeline built from a module that
   *   failed to compile only says "[Invalid ShaderModule] is invalid due to a previous error", which names
   *   nothing; the compile message ("cannot assign to 'let x'", file position) is what a person can act on.
   */
  constructor(label: string, kind: PipelineKind, cause: unknown, detail = '') {
    const raw = cause instanceof Error ? cause.message : String(cause);
    // Dawn appends "- While calling [Device].CreateRenderPipelineAsync(...)" stack-ish lines.
    const firstLine = raw.split('\n').find((l) => l.trim().length > 0)?.trim() ?? 'unknown error';
    super(`${kind} pipeline "${label}" rejected: ${detail ? `${detail} (${firstLine})` : firstLine}`);
    this.name = 'GpuPipelineError';
    this.label = label;
    this.kind = kind;
    this.reason = (cause as { reason?: string } | null)?.reason ?? 'unknown';
    this.cause = cause;
  }
}

/** The first compile error of any of the modules, as `stage L:C message`; empty when they all compiled. */
async function firstCompileError(stages: ReadonlyArray<readonly [string, GPUShaderModule | undefined]>): Promise<string> {
  for (const [stage, module] of stages) {
    if (!module) continue;
    try {
      const info = await module.getCompilationInfo();
      const error = info.messages.find((m) => m.type === 'error');
      if (error) {
        const firstLine = error.message.split('\n').find((l) => l.trim().length > 0)?.trim() ?? error.message;
        return `${stage} shader ${error.lineNum}:${error.linePos}: ${firstLine}`;
      }
    } catch {
      // The device may be gone; the pipeline error itself still says what happened.
    }
  }
  return '';
}

export async function createRenderPipelineChecked(
  device: GPUDevice,
  descriptor: GPURenderPipelineDescriptor,
): Promise<GPURenderPipeline> {
  try {
    return await device.createRenderPipelineAsync(descriptor);
  } catch (err) {
    const detail = await firstCompileError([
      ['vertex', descriptor.vertex.module],
      ['fragment', descriptor.fragment?.module],
    ]);
    throw new GpuPipelineError(descriptor.label ?? '(unlabeled)', 'render', err, detail);
  }
}

export async function createComputePipelineChecked(
  device: GPUDevice,
  descriptor: GPUComputePipelineDescriptor,
): Promise<GPUComputePipeline> {
  try {
    return await device.createComputePipelineAsync(descriptor);
  } catch (err) {
    const detail = await firstCompileError([['compute', descriptor.compute.module]]);
    throw new GpuPipelineError(descriptor.label ?? '(unlabeled)', 'compute', err, detail);
  }
}
