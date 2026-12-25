import type { InputTiming } from '../settings/inputSettings.js';
import { gravityIntervalMs } from '../replay/frameStepper.js';
import type { DasAction, DasArrTiming } from './dasArr.js';

export function repeatTiming(timing: InputTiming, level: number): DasArrTiming {
  return {
    dasMs: timing.dasMs,
    arrMs: timing.arrMs,
    softDropIntervalMs: gravityIntervalMs(level) / timing.softDropFactor,
  };
}

export function applyDasCut(timers: Record<DasAction, number>, timing: InputTiming): void {
  if (timing.dasCutMs <= 0) return;
  const maxCharge = timing.dasMs - timing.dasCutMs;
  timers.left = Math.min(timers.left, maxCharge);
  timers.right = Math.min(timers.right, maxCharge);
/**
 * Handling: how held directions turn into moves. Pure data + clamping; the repeat engine is
 * `dasArr.ts`. Handling decides WHEN the controller presses an action, never what a press does, so
 * the recorded replay stream (a list of presses) plays back identically under any of it.
 */

export interface HandlingSettings {
  /** Delayed Auto Shift: ms a direction is held before it starts repeating. */
  das: number;
  /** Auto Repeat Rate: ms between repeats once DAS has charged. 0 = slide to the wall at once. */
  arr: number;
  /** Soft-drop factor: rows fall this many times faster than gravity. {@link SOFT_DROP_INSTANT} = no limit. */
  softDropFactor: number;
  /** DAS Cut Delay: ms after a piece locks during which a held direction does not shift the next piece. */
  dasCutDelay: number;
}

export const DAS_RANGE = { min: 20, max: 300, step: 1 } as const;
export const ARR_RANGE = { min: 0, max: 100, step: 1 } as const;
/** Slider stop meaning "drop instantly"; shown as ∞. */
export const SOFT_DROP_INSTANT = 41;
export const SDF_RANGE = { min: 5, max: SOFT_DROP_INSTANT, step: 1 } as const;
export const DCD_RANGE = { min: 0, max: 300, step: 1 } as const;

export type HandlingPresetId = 'default' | 'competitive' | 'relaxed' | 'classic';

export interface HandlingPreset {
  id: HandlingPresetId;
  label: string;
  values: HandlingSettings;
}

/** `default` is the handling the game shipped with before it became configurable (DAS 100, ARR 0). */
export const HANDLING_PRESETS: readonly HandlingPreset[] = [
  { id: 'default', label: 'Default', values: { das: 100, arr: 0, softDropFactor: SOFT_DROP_INSTANT, dasCutDelay: 0 } },
  { id: 'competitive', label: 'Competitive', values: { das: 80, arr: 0, softDropFactor: SOFT_DROP_INSTANT, dasCutDelay: 17 } },
  { id: 'relaxed', label: 'Relaxed', values: { das: 167, arr: 33, softDropFactor: 20, dasCutDelay: 0 } },
  { id: 'classic', label: 'Classic (NES-like)', values: { das: 267, arr: 100, softDropFactor: 15, dasCutDelay: 0 } },
];

export const DEFAULT_HANDLING: Readonly<HandlingSettings> = HANDLING_PRESETS[0]!.values;

export function cloneHandling(h: HandlingSettings): HandlingSettings {
  return { das: h.das, arr: h.arr, softDropFactor: h.softDropFactor, dasCutDelay: h.dasCutDelay };
}

function clampInt(value: unknown, range: { min: number; max: number }, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(range.max, Math.max(range.min, Math.round(value)));
}

/** Validate untrusted data (localStorage, a slider) into usable handling; missing fields keep `fallback`. */
export function parseHandling(raw: unknown, fallback: HandlingSettings = DEFAULT_HANDLING): HandlingSettings {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    das: clampInt(o.das, DAS_RANGE, fallback.das),
    arr: clampInt(o.arr, ARR_RANGE, fallback.arr),
    softDropFactor: clampInt(o.softDropFactor, SDF_RANGE, fallback.softDropFactor),
    dasCutDelay: clampInt(o.dasCutDelay, DCD_RANGE, fallback.dasCutDelay),
  };
}

export function handlingEquals(a: HandlingSettings, b: HandlingSettings): boolean {
  return a.das === b.das && a.arr === b.arr &&
    a.softDropFactor === b.softDropFactor && a.dasCutDelay === b.dasCutDelay;
}

/** The preset these values equal exactly, or null when the player has customised them. */
export function matchHandlingPreset(h: HandlingSettings): HandlingPresetId | null {
  for (const p of HANDLING_PRESETS) {
    if (handlingEquals(p.values, h)) return p.id;
  }
  return null;
}

/** ms between soft-drop rows at `gravityMs` per row (0 = unlimited). */
export function softDropIntervalMs(h: HandlingSettings, gravityMs: number): number {
  if (h.softDropFactor >= SOFT_DROP_INSTANT) return 0;
  return gravityMs / h.softDropFactor;
}

export function formatSoftDropFactor(factor: number): string {
  return factor >= SOFT_DROP_INSTANT ? '∞' : `${factor}×`;
}
