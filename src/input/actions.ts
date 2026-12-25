/**
 * Logical player actions — the vocabulary every input source (keyboard, touch, gamepad) speaks and
 * the replay stream records (`replay/actions.ts` maps each one to a mask bit). Physical devices and
 * handling settings (DAS/ARR/…) live on the input side of this line; nothing below it knows them.
 */

export type Action = 'left' | 'right' | 'down' | 'rotateCW' | 'rotateCCW' | 'hardDrop' | 'hold';

export const ACTIONS: readonly Action[] = [
  'left',
  'right',
  'down',
  'rotateCW',
  'rotateCCW',
  'hardDrop',
  'hold',
];

/** Actions that auto-repeat while held (DAS/ARR for sideways, soft-drop rate for down). */
export type RepeatAction = 'left' | 'right' | 'down';

export function isRepeatAction(action: Action): action is RepeatAction {
  return action === 'left' || action === 'right' || action === 'down';
}

export const ACTION_LABELS: Record<Action, string> = {
  left: 'Move left',
  right: 'Move right',
  down: 'Soft drop',
  rotateCW: 'Rotate clockwise',
  rotateCCW: 'Rotate counter-clockwise',
  hardDrop: 'Hard drop',
  hold: 'Hold',
};

/** Local player slot: 0 = P1 (also the only player outside versus), 1 = P2. */
export type PlayerIndex = 0 | 1;

export const PLAYER_COUNT = 2;
