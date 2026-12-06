/** Connected-pad queries for the UI (the game itself samples pads in `GamepadSource.poll`). */

import { isStandardPad, type PadSnapshot } from './gamepadMap.js';

export interface PadInfo {
  index: number;
  /** `Gamepad.id`, the key pad→player preferences are stored under. */
  id: string;
  /** Standard mapping — the only layout the game maps. */
  standard: boolean;
}

interface PadHost {
  getGamepads(): ArrayLike<PadSnapshot | null>;
}

export function listPads(
  host: PadHost | undefined = typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function'
    ? (navigator as unknown as PadHost)
    : undefined,
): PadInfo[] {
  const out: PadInfo[] = [];
  const list = host?.getGamepads();
  if (!list) return out;
  for (let i = 0; i < list.length; i++) {
    const pad = list[i];
    if (pad?.connected) out.push({ index: pad.index, id: pad.id, standard: isStandardPad(pad) });
  }
  return out;
}

/** "Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 02fd)" → "Xbox Wireless Controller". */
export function shortPadName(id: string): string {
  const name = id.replace(/\s*\(.*\)\s*$/, '').replace(/\s*Vendor:.*$/i, '').trim();
  return name.length > 0 ? name : 'Gamepad';
}

/** Call `cb` when a pad connects or disconnects. Removed with `signal`. */
export function onPadsChanged(cb: () => void, signal?: AbortSignal, target: EventTarget = window): void {
  target.addEventListener('gamepadconnected', cb, { signal });
  target.addEventListener('gamepaddisconnected', cb, { signal });
}
