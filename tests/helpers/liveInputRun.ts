import Game from '../../src/game.js';
import type { Action } from '../../src/input/actions.js';
import { DasArr } from '../../src/input/dasArr.js';
import { HeldActions } from '../../src/input/heldActions.js';
import type { HandlingSettings } from '../../src/input/handling.js';
import { actionNameToMask } from '../../src/replay/actions.js';
import { hashGameState } from '../../src/replay/boardHash.js';
import { FrameStepper, SIM_TICK_MS, gravityIntervalMs } from '../../src/replay/frameStepper.js';
import type { ReplayFile } from '../../src/replay/format.js';
import { ReplayRecorder } from '../../src/replay/recorder.js';

/** One physical control going down or up at a sim frame. */
export interface KeyScriptEvent {
  frame: number;
  token: string;
  action: Action;
  down: boolean;
}

export interface LiveRunResult {
  file: ReplayFile;
  hash: number;
  game: Game;
}

/**
 * The controller's live loop without the DOM: physical holds → HeldActions → DasArr (handling) →
 * stepper.press (the recorded part) → stepper.advance, one SIM tick per frame. Handling is the only
 * thing that differs between runs of the same script.
 */
export function playLive(seed: number, script: readonly KeyScriptEvent[], handling: HandlingSettings, frames: number): LiveRunResult {
  const game = new Game();
  game.view = null;
  game.reset({ seed });
  const stepper = new FrameStepper(game);
  const recorder = new ReplayRecorder();
  stepper.sink = recorder;
  recorder.start(seed, game.modeId, game.rulesVersion, game.cheeseRows);

  const held = new HeldActions();
  const dasArr = new DasArr();
  const mover = (action: 'left' | 'right' | 'down') => (): boolean => {
    const x = game.activPiece?.x;
    const y = game.activPiece?.y;
    stepper.press(actionNameToMask(action));
    return game.activPiece?.x !== x || game.activPiece?.y !== y;
  };
  const moves = { left: mover('left'), right: mover('right'), down: mover('down') };

  let placed = game.runStats.piecesPlaced;
  for (let f = 0; f < frames && !game.isRunEnded; f++) {
    for (const e of script) {
      if (e.frame !== f) continue;
      if (e.down) {
        if (!held.hold(e.token, e.action)) continue;
        stepper.press(actionNameToMask(e.action));
        dasArr.press(e.action);
      } else {
        const a = held.release(e.token);
        if (a !== undefined) dasArr.release(a, held);
      }
    }
    if (game.runStats.piecesPlaced !== placed) {
      placed = game.runStats.piecesPlaced;
      if (handling.dasCutDelay > 0) dasArr.cut(handling.dasCutDelay);
    }
    dasArr.update(SIM_TICK_MS, held, handling, moves, gravityIntervalMs(game.getEffectiveLevel()));
    if (game.isRunEnded) break;
    stepper.advance();
  }
  return { file: recorder.stop(), hash: hashGameState(game.playfield, game.score, game.lines), game };
}

/** Deterministic "player": holds a direction, taps rotate, soft-drops a bit, hard-drops — repeatedly. */
export function makeScript(frames: number, rngSeed = 1): KeyScriptEvent[] {
  let s = rngSeed >>> 0;
  const rnd = (n: number) => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s % n;
  };
  const out: KeyScriptEvent[] = [];
  let f = 3;
  while (f < frames) {
    const dir: 'left' | 'right' = rnd(2) === 0 ? 'left' : 'right';
    const holdFor = 2 + rnd(30);
    out.push({ frame: f, token: `kb:${dir}`, action: dir, down: true });
    out.push({ frame: f + holdFor, token: `kb:${dir}`, action: dir, down: false });
    if (rnd(2) === 0) {
      out.push({ frame: f + 1, token: 'kb:rot', action: 'rotateCW', down: true });
      out.push({ frame: f + 2, token: 'kb:rot', action: 'rotateCW', down: false });
    }
    if (rnd(3) === 0) {
      out.push({ frame: f + holdFor, token: 'kb:soft', action: 'down', down: true });
      out.push({ frame: f + holdFor + 1 + rnd(8), token: 'kb:soft', action: 'down', down: false });
    }
    const drop = f + holdFor + 10;
    out.push({ frame: drop, token: 'kb:drop', action: 'hardDrop', down: true });
    out.push({ frame: drop + 1, token: 'kb:drop', action: 'hardDrop', down: false });
    f = drop + 3 + rnd(10);
  }
  return out;
}
