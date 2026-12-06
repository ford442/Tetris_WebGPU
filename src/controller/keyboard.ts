/**
 * Keyboard handling split out of controller.ts: what a fresh key press / release does to the
 * game (initial-press actions, input-buffer fallbacks, SOCD direction tracking). Continuous
 * DAS/ARR repeat lives in input/dasArr.ts; Controller owns the DOM listeners and lifecycle.
 *
 * Every game mutation goes through `host.press(action)` (the shared FrameStepper), which also
 * records it — a key event between two rules ticks is the same as a press at the start of the next.
 */

import type Game from '../game.js';
import type { IView } from '../view/IView.js';
import type SoundManager from '../sound.js';
import type { ReplayActionName } from '../replay/actions.js';
import { emitSoftDropBurst } from './softDropFx.js';
import type { Action } from '../input/actions.js';
import type { DasArr } from '../input/dasArr.js';
import type { HeldActions } from '../input/heldActions.js';

export type { Action } from '../input/actions.js';

/** The slice of Controller that keyboard handling reads and writes. */
export interface ControllerInputHost {
  game: Game;
  viewWebGPU: IView;
  soundManager: SoundManager;
  /** Which logical actions are physically held (any device). */
  held: HeldActions;
  /** Auto-repeat state: SOCD lead and per-direction charge. */
  dasArr: DasArr;
  bufferedAction: Action | null;
  bufferedActionTime: number;
  bufferedMoveAction: 'left' | 'right' | null;
  bufferedMoveActionTime: number;
  /** Apply `action` through the shared FrameStepper (recorded for replay). */
  press(action: ReplayActionName): void;
  playMoveSound(direction: 'left' | 'right' | 'down'): void;
  recordFinesseFault(): void;
  performHardDrop(): void;
}

/** First-press behaviour for `action` (key-repeat events never reach here). */
export function applyKeyDownAction(host: ControllerInputHost, action: Action): void {
    switch (action) {
        case 'left':
            host.dasArr.press('left');
            {
                const pxBefore = host.game.activPiece.x;
                host.press('left');
                if (host.game.activPiece.x === pxBefore) {
                    host.bufferedMoveAction = 'left';
                    host.bufferedMoveActionTime = performance.now();
                    host.recordFinesseFault();
                } else {
                    host.playMoveSound('left');
                }
            }
            break;
        case 'right':
            host.dasArr.press('right');
            {
                const pxBefore = host.game.activPiece.x;
                host.press('right');
                if (host.game.activPiece.x === pxBefore) {
                    host.bufferedMoveAction = 'right';
                    host.bufferedMoveActionTime = performance.now();
                    host.recordFinesseFault();
                } else {
                    host.playMoveSound('right');
                }
            }
            break;
        case 'down':
            host.press('down');
            host.playMoveSound('down');
            // Remove heavy movement flash to let continuous soft drop take over
            host.viewWebGPU.visualEffects?.triggerSoftDropPressure?.(0.2);
            emitSoftDropBurst(host.game, host.viewWebGPU);
            host.dasArr.press('down');
            break;
        case 'rotateCW':
            {
                const rBefore = host.game.activPiece.rotation;
                host.press('rotateCW');
                if (host.game.activPiece.rotation !== rBefore) {
                     host.game.runStats.recordRotate();
                     host.viewWebGPU.onRotate?.();
                } else {
                     host.bufferedAction = 'rotateCW';
                     host.bufferedActionTime = performance.now();
                     host.recordFinesseFault();
                }
                host.soundManager.playRotate();
            }
            break;
        case 'rotateCCW':
            {
                const rBefore = host.game.activPiece.rotation;
                host.press('rotateCCW');
                if (host.game.activPiece.rotation !== rBefore) {
                     host.viewWebGPU.onRotate?.();
                } else {
                     // Jump buffer: if rotation failed, buffer it
                     host.bufferedAction = 'rotateCCW';
                     host.bufferedActionTime = performance.now();
                }
                host.soundManager.playRotate();
            }
            break;
        case 'hardDrop':
            {
                const yBefore = host.game.activPiece?.y;
                host.performHardDrop();
                if (host.game.activPiece?.y === yBefore && !host.game.getState().isGameOver) {
                    host.bufferedAction = 'hardDrop';
                    host.bufferedActionTime = performance.now();
                }
            }
            break;
        case 'hold':
            if (host.game.canHold) {
                host.press('hold');
              const holdEl = document.querySelector('.hold-piece-container');
              if (holdEl) {
                  holdEl.classList.remove('swap-whoosh-active');
                  void (holdEl as HTMLElement).offsetWidth; // trigger reflow
                  holdEl.classList.add('swap-whoosh-active');
              }
                host.soundManager.playHold();
                host.viewWebGPU.onHold?.();
            } else {
                host.bufferedAction = 'hold';
                host.bufferedActionTime = performance.now();
            }
            break;
    }
}

/**
 * A control (key, pad button) was released: clear its held state and, for a direction, hand the lead
 * to the opposite one if that is still held (SOCD).
 */
export function releaseInput(host: ControllerInputHost, token: string): void {
    const action = host.held.release(token);
    if (action !== undefined) host.dasArr.release(action, host.held);
}
