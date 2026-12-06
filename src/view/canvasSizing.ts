/**
 * One canvas-sizing policy for all three renderers (WebGPU, WebGL2, C++/Emscripten).
 *
 * - CSS size: the window's inner size, as before (the canvas fills the viewport).
 * - Device pixels: a ResizeObserver on the canvas with `device-pixel-content-box`, so the backing
 *   store maps 1:1 onto physical pixels and a DPR-only change (dragging the window to another
 *   monitor, browser zoom) re-sizes too. Where that box is unsupported (Safari) the observer falls
 *   back to plain `window.devicePixelRatio`.
 * - Listeners are named and removed by `dispose()`; nothing is bound inline.
 */

export interface CanvasSize {
  cssWidth: number;
  cssHeight: number;
  /** Device pixels per CSS pixel: measured when the observer can, else `window.devicePixelRatio`. */
  devicePixelRatio: number;
  /** The canvas's exact device-pixel size, when the browser reports it. */
  devicePixelSize?: { width: number; height: number };
}

type SizingWindow = Pick<Window, 'innerWidth' | 'innerHeight' | 'devicePixelRatio' | 'addEventListener' | 'removeEventListener'>;

export interface CanvasSizingEnv {
  window: SizingWindow;
  ResizeObserver?: typeof ResizeObserver;
}

function defaultEnv(): CanvasSizingEnv {
  return {
    window,
    ResizeObserver: typeof ResizeObserver === 'undefined' ? undefined : ResizeObserver,
  };
}

export class CanvasSizer {
  private readonly env: CanvasSizingEnv;
  private observer: ResizeObserver | null = null;
  private measured: { ratio: number; width: number; height: number } | null = null;
  private lastEmittedRatio = 0;
  private disposed = false;

  constructor(
    canvas: HTMLCanvasElement,
    private readonly onResize: (size: CanvasSize) => void,
    env: CanvasSizingEnv = defaultEnv(),
  ) {
    this.env = env;
    this.env.window.addEventListener('resize', this.handleWindowResize);
    const RO = env.ResizeObserver;
    if (!RO) return;
    this.observer = new RO(this.handleObserved);
    try {
      this.observer.observe(canvas, { box: 'device-pixel-content-box' });
    } catch {
      this.observer.observe(canvas);
    }
  }

  /** The size a renderer should use right now (also what `onResize` receives). */
  current(): CanvasSize {
    const w = this.env.window;
    const size: CanvasSize = {
      cssWidth: w.innerWidth,
      cssHeight: w.innerHeight,
      devicePixelRatio: this.measured?.ratio ?? (w.devicePixelRatio || 1),
    };
    // The measured device-pixel box is only exact while the canvas is laid out at the window size.
    const m = this.measured;
    if (m && Math.abs(m.width - w.innerWidth * m.ratio) < 1 && Math.abs(m.height - w.innerHeight * m.ratio) < 1) {
      size.devicePixelSize = { width: m.width, height: m.height };
    }
    return size;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.env.window.removeEventListener('resize', this.handleWindowResize);
    this.observer?.disconnect();
    this.observer = null;
  }

  private emit(): void {
    if (this.disposed) return;
    const size = this.current();
    this.lastEmittedRatio = size.devicePixelRatio;
    this.onResize(size);
  }

  private readonly handleWindowResize = (): void => {
    this.emit();
  };

  private readonly handleObserved = (entries: ResizeObserverEntry[]): void => {
    const entry = entries[entries.length - 1];
    if (!entry) return;
    const box = entry.devicePixelContentBoxSize?.[0];
    const cssWidth = entry.contentRect.width;
    if (!box || cssWidth <= 0) return; // no exact box (Safari): window.devicePixelRatio it is
    const first = this.measured === null;
    this.measured = { ratio: box.inlineSize / cssWidth, width: box.inlineSize, height: box.blockSize };
    // Window resizes already emit; the observer only adds what the window event cannot see: a
    // DPR change. The first observation just records the ratio (the renderer sized itself at boot).
    if (!first && Math.abs(this.measured.ratio - this.lastEmittedRatio) > 1e-6) this.emit();
    else if (first) this.lastEmittedRatio = this.measured.ratio;
  };
}
