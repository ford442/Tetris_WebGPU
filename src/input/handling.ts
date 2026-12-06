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
}
