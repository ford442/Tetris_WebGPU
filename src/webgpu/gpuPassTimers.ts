/**
 * WebGPU timestamp-query pass timers. No-ops cleanly when `timestamp-query` is absent.
 *
 * Timing uses **`timestampWrites` on the pass descriptor** — the only form the WebGPU spec (and
 * stock Chrome) has. The older `pass.writeTimestamp()` needs the experimental
 * `chromium-experimental-timestamp-query-inside-passes` feature, which we do not request: calling
 * it throws on the first frame, before the rules loop ever steps (the P0 this file used to cause).
 * `tests/gpu-pass-timers.test.ts` runs a real frame's worth of passes on a device that has
 * `timestamp-query`, and greps `src/` so `writeTimestamp` cannot come back.
 *
 * What a pass-level timestamp can and cannot do:
 *  - A **region is a whole pass** (or the span first-pass-start → last-pass-end of a chain).
 *    `mainPass` therefore covers the board *and* the particle draw, which share one render pass;
 *    splitting that pass just to time the halves would cost an extra colour/depth load+store.
 *  - Every `*Writes()` method returns a cached object and `undefined` when timing is off, so
 *    the call sites are `beginRenderPass({ ..., timestampWrites: timers?.passWrites('mainPass') })`
 *    with no per-frame allocation and no branching.
 *
 * Results are resolved at most every `resolveInterval` frames and read back asynchronously, so the
 * render loop never stalls on them; `snapshot()` shows the most recent completed readback.
 */

export const PASS_TIMER_REGIONS = [
  'particleCompute',
  'dissolveCompute',
  /** Grid + blocks + particle draw: one render pass. */
  'mainPass',
  'postProcess',
  /** Threshold pass start → composite pass end (several passes). */
  'bloom',
] as const;

export type PassTimerRegion = (typeof PASS_TIMER_REGIONS)[number];

/**
 * Structurally identical to both `GPUComputePassTimestampWrites` and
 * `GPURenderPassTimestampWrites`, so one cached object serves either pass type.
 */
export type PassTimestampWrites = GPUComputePassTimestampWrites & GPURenderPassTimestampWrites;

export interface PassTimerSnapshot {
  enabled: boolean;
  frameMs: number;
  /** Per-region GPU time in milliseconds (0 when unavailable). */
  regions: Record<PassTimerRegion, number>;
}

const REGION_COUNT = PASS_TIMER_REGIONS.length;
const QUERY_COUNT = REGION_COUNT * 2;
const RESOLVE_BYTE_SIZE = 256; // WebGPU minimum alignment for resolveQuerySet; also fits QUERY_COUNT * 8

interface RegionWrites {
  /** The pass is the whole region. */
  whole: PassTimestampWrites;
  /** First pass of a multi-pass region: stamps the start only. */
  start: PassTimestampWrites;
  /** Last pass of a multi-pass region: stamps the end only. */
  end: PassTimestampWrites;
}

function regionIndex(region: PassTimerRegion): number {
  return PASS_TIMER_REGIONS.indexOf(region);
}

export class GpuPassTimers {
  readonly enabled: boolean;

  private readonly querySet: GPUQuerySet | null;
  private readonly resolveBuffer: GPUBuffer | null;
  private readonly stagingBuffer: GPUBuffer | null;
  private readonly writes: RegionWrites[] = [];
  private readonly regionMs = new Float32Array(REGION_COUNT);
  /** One live snapshot, refreshed in place: `snapshot()` is called every frame. */
  private readonly live: PassTimerSnapshot;
  private frameMs = 0;
  private pendingReadback = false;
  private readbacks = 0;
  /** A resolve + copy was encoded this frame and its readback has not been started yet. */
  private resolveEncoded = false;
  private framesSinceResolve = 0;
  private destroyed = false;
  /** Resolve every N frames to amortize readback cost. */
  private readonly resolveInterval = 2;

  constructor(device: GPUDevice) {
    this.enabled = device.features.has('timestamp-query');

    const regions = {} as Record<PassTimerRegion, number>;
    for (const r of PASS_TIMER_REGIONS) regions[r] = 0;
    this.live = { enabled: this.enabled, frameMs: 0, regions };

    if (!this.enabled) {
      this.querySet = null;
      this.resolveBuffer = null;
      this.stagingBuffer = null;
      return;
    }

    const querySet = device.createQuerySet({
      type: 'timestamp',
      count: QUERY_COUNT,
      label: 'pass-timers',
    });
    this.querySet = querySet;
    this.resolveBuffer = device.createBuffer({
      size: RESOLVE_BYTE_SIZE,
      usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
      label: 'pass-timers-resolve',
    });
    this.stagingBuffer = device.createBuffer({
      size: RESOLVE_BYTE_SIZE,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      label: 'pass-timers-staging',
    });

    for (let r = 0; r < REGION_COUNT; r++) {
      const begin = r * 2;
      const end = r * 2 + 1;
      this.writes.push({
        whole: { querySet, beginningOfPassWriteIndex: begin, endOfPassWriteIndex: end },
        start: { querySet, beginningOfPassWriteIndex: begin },
        end: { querySet, endOfPassWriteIndex: end },
      });
    }
  }

  /** The pass IS the region: `beginComputePass/beginRenderPass({ timestampWrites })`. */
  passWrites(region: PassTimerRegion): PassTimestampWrites | undefined {
    return this.writes[regionIndex(region)]?.whole;
  }

  /** First pass of a region that spans several passes (stamps the start only). */
  startWrites(region: PassTimerRegion): PassTimestampWrites | undefined {
    return this.writes[regionIndex(region)]?.start;
  }

  /** Last pass of a region that spans several passes (stamps the end only). */
  endWrites(region: PassTimerRegion): PassTimestampWrites | undefined {
    return this.writes[regionIndex(region)]?.end;
  }

  /**
   * Encode the query resolve + copy for this frame. Call once, on the frame's command encoder,
   * after every timed pass and BEFORE `encoder.finish()`; then call `afterSubmit()` once the
   * encoder has been submitted.
   */
  encodeResolve(commandEncoder: GPUCommandEncoder): void {
    if (!this.enabled || !this.querySet || !this.resolveBuffer || !this.stagingBuffer) return;

    this.framesSinceResolve++;
    if (this.framesSinceResolve < this.resolveInterval) return;
    this.framesSinceResolve = 0;

    // The staging buffer is mapped (or about to be) until the previous readback completes.
    if (this.pendingReadback) return;

    commandEncoder.resolveQuerySet(this.querySet, 0, QUERY_COUNT, this.resolveBuffer, 0);
    commandEncoder.copyBufferToBuffer(this.resolveBuffer, 0, this.stagingBuffer, 0, RESOLVE_BYTE_SIZE);
    this.resolveEncoded = true;
  }

  /**
   * Call right after `queue.submit()`: starts the non-blocking readback of the resolve above.
   * The render loop ignores the returned promise (it never rejects); tests await it.
   */
  afterSubmit(): Promise<void> {
    if (!this.resolveEncoded || !this.stagingBuffer) return Promise.resolve();
    this.resolveEncoded = false;
    this.pendingReadback = true;

    const staging = this.stagingBuffer;
    const regionMs = this.regionMs;
    // mapAsync waits for the submitted copy; no onSubmittedWorkDone round trip needed.
    return staging.mapAsync(GPUMapMode.READ).then(() => {
      const mapped = new BigUint64Array(staging.getMappedRange());
      let totalNs = 0;
      for (let r = 0; r < REGION_COUNT; r++) {
        const start = mapped[r * 2]!;
        const end = mapped[r * 2 + 1]!;
        const deltaNs = end > start ? Number(end - start) : 0;
        regionMs[r] = deltaNs / 1_000_000;
        totalNs += deltaNs;
      }
      this.frameMs = totalNs / 1_000_000;
      staging.unmap();
      this.readbacks++;
      this.pendingReadback = false;
    }).catch(() => {
      // Device lost / destroyed mid-flight: timing is advisory, never fatal. If the map succeeded
      // and the read threw, the buffer must not stay mapped or the next copy is a validation error.
      try { staging.unmap(); } catch { /* not mapped */ }
      this.pendingReadback = false;
    });
  }

  /** How many readbacks have completed (lets a test or the overlay tell "0 ms" from "never measured"). */
  get completedReadbacks(): number {
    return this.readbacks;
  }

  /** The latest completed readback. The returned object is reused: read it, do not keep it. */
  snapshot(): PassTimerSnapshot {
    for (let i = 0; i < REGION_COUNT; i++) {
      this.live.regions[PASS_TIMER_REGIONS[i]!] = this.regionMs[i]!;
    }
    this.live.frameMs = this.frameMs;
    return this.live;
  }

  /** Release the query set and buffers. Idempotent; a destroyed timer encodes nothing. */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.resolveEncoded = false;
    this.pendingReadback = true; // blocks encodeResolve for good
    for (const resource of [this.querySet, this.resolveBuffer, this.stagingBuffer]) {
      try {
        resource?.destroy();
      } catch {
        /* device already lost */
      }
    }
  }
}
