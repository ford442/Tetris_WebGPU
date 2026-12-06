/**
 * Listener and loop lifetimes (the audit behind docs/ARCHITECTURE.md "Listener lifetimes").
 *
 * A disposed renderer must leave nothing behind: its video background used to keep a
 * requestAnimationFrame loop and DOM nodes alive forever, and `ChaosModeController` kept a `document`
 * keydown listener. One AbortController per scope releases all of it in one call; these tests count what
 * is still attached afterwards, the way a browser would (a listener registered with a `signal` is
 * dropped when it aborts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ChaosModeController } from '../src/webgpu/chaosMode.js';
import { ReactiveVideoBackground } from '../src/webgpu/reactiveVideo.js';

type Handler = (event?: unknown) => void;

/** An EventTarget stand-in that tracks live listeners and honours `{ signal }` / `{ once }`. */
function trackedTarget() {
  const live = new Map<number, { type: string; handler: Handler }>();
  let next = 0;
  const target = {
    addEventListener(type: string, handler: Handler, options?: { signal?: AbortSignal; once?: boolean }) {
      if (options?.signal?.aborted) return;
      const id = next++;
      live.set(id, { type, handler });
      options?.signal?.addEventListener('abort', () => live.delete(id), { once: true });
    },
    removeEventListener() {},
    /** Live listeners, optionally of one type. */
    count: (type?: string) => [...live.values()].filter((l) => !type || l.type === type).length,
    /** Call every live handler of `type`. */
    fire: (type: string) => [...live.values()].filter((l) => l.type === type).forEach((l) => l.handler()),
  };
  return target;
}

function fakeElement(playResult: () => Promise<void> = () => Promise.resolve()) {
  const el = trackedTarget() as ReturnType<typeof trackedTarget> & Record<string, unknown>;
  el.style = {};
  el.removed = 0;
  el.appendChild = () => undefined;
  el.setAttribute = () => undefined;
  el.removeAttribute = () => undefined;
  el.load = () => undefined;
  el.pause = () => undefined;
  el.remove = () => {
    (el.removed as number)++;
  };
  el.play = playResult;
  return el;
}

describe('ReactiveVideoBackground.dispose()', () => {
  let doc: ReturnType<typeof trackedTarget> & { createElement(tag: string): unknown; getElementById(): null };
  let elements: Array<ReturnType<typeof fakeElement>>;
  let scheduled: number;
  let cancelled: number[];

  beforeEach(() => {
    elements = [];
    scheduled = 0;
    cancelled = [];
    // Autoplay blocked, so each video registers its click / keydown retry hooks on `document`.
    doc = Object.assign(trackedTarget(), {
      createElement: () => {
        const el = fakeElement(() => Promise.reject(new Error('autoplay blocked')));
        elements.push(el);
        return el;
      },
      getElementById: () => null,
    });
    vi.stubGlobal('document', doc);
    vi.stubGlobal('requestAnimationFrame', () => ++scheduled);
    vi.stubGlobal('cancelAnimationFrame', (id: number) => cancelled.push(id));
    vi.stubGlobal('fetch', async () => ({ ok: false, status: 404, json: async () => ({}) }));
  });
  afterEach(() => vi.unstubAllGlobals());

  function make() {
    const parent = fakeElement() as unknown as HTMLElement;
    const bg = new ReactiveVideoBackground(parent, 800, 600);
    const [primary, secondary] = elements as [ReturnType<typeof fakeElement>, ReturnType<typeof fakeElement>];
    return { bg, primary, secondary };
  }

  it('stops the animation loop: cancels the pending frame and never schedules another', () => {
    const { bg } = make();
    const pending = scheduled; // the constructor's step scheduled the next frame
    expect(pending).toBeGreaterThan(0);

    bg.dispose();
    expect(cancelled).toEqual([pending]);

    // A frame the browser had already queued still runs once; it must not re-arm the loop.
    (bg as unknown as { animate(t: number): void }).animate(performance.now() + 16);
    expect(scheduled).toBe(pending);
  });

  it('drops every listener on both videos, including the autoplay-retry hooks on document', async () => {
    const { bg, primary, secondary } = make();
    expect(primary.count()).toBe(5);
    expect(secondary.count()).toBe(5);

    primary.fire('canplaythrough'); // play() rejects: click + keydown hooks go onto document
    secondary.fire('canplaythrough');
    await Promise.resolve();
    await Promise.resolve();
    expect(doc.count()).toBe(4);

    bg.dispose();
    expect(primary.count()).toBe(0);
    expect(secondary.count()).toBe(0);
    expect(doc.count()).toBe(0);
  });

  it('takes its elements out of the page, and is idempotent', () => {
    const { bg, primary, secondary } = make();
    const overlay = elements[2]!;
    bg.dispose();
    bg.dispose();
    expect(primary.removed).toBe(1);
    expect(secondary.removed).toBe(1);
    expect(overlay.removed).toBe(1);
    expect(cancelled).toHaveLength(1);
  });
});

describe('ChaosModeController.dispose()', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('removes its document keydown hotkey, once', () => {
    const doc = trackedTarget();
    vi.stubGlobal('document', doc);
    const chaos = new ChaosModeController();
    expect(doc.count('keydown')).toBe(1);

    chaos.dispose();
    expect(doc.count('keydown')).toBe(0);
    chaos.dispose(); // idempotent
    expect(doc.count('keydown')).toBe(0);
  });
});
