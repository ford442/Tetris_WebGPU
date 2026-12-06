/**
 * WebGL2 context-loss wiring (src/viewWebGL2/contextLoss.ts). The rebuild itself needs a real GL
 * context and is covered end to end by tests/e2e/context-loss.spec.ts.
 */
import { describe, expect, it, vi } from 'vitest';

import { watchContextLoss } from '../src/viewWebGL2/contextLoss.js';

function lostEvent(): Event {
  // WebGLContextEvent is cancelable; a plain cancelable Event behaves the same for preventDefault().
  return new Event('webglcontextlost', { cancelable: true });
}

describe('watchContextLoss', () => {
  it('prevents the default on loss, or the browser never restores the context', () => {
    const canvas = new EventTarget();
    watchContextLoss(canvas, { onLost: () => {}, onRestored: () => {} }, new AbortController().signal);
    const event = lostEvent();
    canvas.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });

  it('reports loss and restore, in the order the browser fires them', () => {
    const canvas = new EventTarget();
    const calls: string[] = [];
    watchContextLoss(
      canvas,
      { onLost: () => calls.push('lost'), onRestored: () => calls.push('restored') },
      new AbortController().signal,
    );
    canvas.dispatchEvent(lostEvent());
    canvas.dispatchEvent(new Event('webglcontextrestored'));
    canvas.dispatchEvent(lostEvent());
    expect(calls).toEqual(['lost', 'restored', 'lost']);
  });

  it('stops listening when the signal aborts, so dispose()\'s own loseContext() is not a real loss', () => {
    const canvas = new EventTarget();
    const handlers = { onLost: vi.fn(), onRestored: vi.fn() };
    const lifetime = new AbortController();
    watchContextLoss(canvas, handlers, lifetime.signal);

    lifetime.abort();
    const event = lostEvent();
    canvas.dispatchEvent(event);
    canvas.dispatchEvent(new Event('webglcontextrestored'));

    expect(handlers.onLost).not.toHaveBeenCalled();
    expect(handlers.onRestored).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it('ignores unrelated events', () => {
    const canvas = new EventTarget();
    const handlers = { onLost: vi.fn(), onRestored: vi.fn() };
    watchContextLoss(canvas, handlers, new AbortController().signal);
    canvas.dispatchEvent(new Event('webglcontextcreationerror'));
    canvas.dispatchEvent(new Event('resize'));
    expect(handlers.onLost).not.toHaveBeenCalled();
    expect(handlers.onRestored).not.toHaveBeenCalled();
  });
});
