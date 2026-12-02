import { beforeAll, describe, expect, it } from 'vitest';
import Game from '../src/game.js';
import { CURRENT_RULES_VERSION, LEGACY_RULES_VERSION } from '../src/game/rulesVersion.js';
import { evaluateTSpin } from '../src/game/tSpin.js';
import { type BotCore } from '../src/bot/BotCore.js';
import { makeBotCore, emptyPosition, makePiece } from './helpers/bot.js';
import vectors from '../shared/srsVectors.json';
import { createReplayFile, fromShareCode, parseReplayFile, toShareCode } from '../src/replay/format.js';
import { GameSimulator, runReplayFile } from '../src/replay/simulator.js';
import { ReplayPlayback } from '../src/replay/playback.js';
import { ReplayRecorder } from '../src/replay/recorder.js';
import { REPLAY_ACTION } from '../src/replay/actions.js';
import { decodeNetMessage, encodeNetMessage, netMessageFromBase64 } from '../src/net/codec.js';
import { NetMessageType } from '../src/net/types.js';
import { LockstepEngine } from '../src/net/lockstepEngine.js';
import { createSeededRng } from '../src/game/pieces.js';
import { rotateActivePiece, type RotateHost } from '../src/game/rotateFlow.js';
import { PIECE_TYPES } from '../src/bot/types.js';
import { hashGameState } from '../src/replay/boardHash.js';

const oracle = {
  normal: [
    [[0, 0], [-1, 0], [-1, -1], [0, 2], [-1, 2]],
    [[0, 0], [1, 0], [1, 1], [0, -2], [1, -2]],
    [[0, 0], [1, 0], [1, 1], [0, -2], [1, -2]],
    [[0, 0], [-1, 0], [-1, -1], [0, 2], [-1, 2]],
    [[0, 0], [1, 0], [1, -1], [0, 2], [1, 2]],
    [[0, 0], [-1, 0], [-1, 1], [0, -2], [-1, -2]],
    [[0, 0], [-1, 0], [-1, 1], [0, -2], [-1, -2]],
    [[0, 0], [1, 0], [1, -1], [0, 2], [1, 2]],
  ],
  i: [
    [[0, 0], [-2, 0], [1, 0], [-2, 1], [1, -2]],
    [[0, 0], [2, 0], [-1, 0], [2, -1], [-1, 2]],
    [[0, 0], [-1, 0], [2, 0], [-1, -2], [2, 1]],
    [[0, 0], [1, 0], [-2, 0], [1, 2], [-2, -1]],
    [[0, 0], [2, 0], [-1, 0], [2, -1], [-1, 2]],
    [[0, 0], [-2, 0], [1, 0], [-2, 1], [1, -2]],
    [[0, 0], [1, 0], [-2, 0], [1, 2], [-2, -1]],
    [[0, 0], [-1, 0], [2, 0], [-1, -2], [2, 1]],
  ],
};
const transitions = [[0, 1], [1, 0], [1, 2], [2, 1], [2, 3], [3, 2], [3, 0], [0, 3]] as const;

let core: BotCore;
beforeAll(async () => { core = await makeBotCore(); });

describe('versioned SRS', () => {
  it('tries every oracle kick in order for every non-O piece and transition', () => {
    for (const type of 'IJLSTZ') {
      for (const [transition, [from, to]] of transitions.entries()) {
        const offsets = type === 'I' ? oracle.i[transition]! : oracle.normal[transition]!;
        for (let k = 0; k < 5; k++) {
          let probes = 0;
          let resultIndex = -99;
          const piece = makePiece(type, 4, 8, from);
          const host: RotateHost = {
            activPiece: piece, rulesVersion: CURRENT_RULES_VERSION, isTSpin: 'none',
            _tempPiece: makePiece(type, 0, 0, 0), _tempBlocks: [],
            hasCollisionPiece: () => probes++ !== (k === 0 ? 0 : k + 1),
            handleMoveReset: () => {},
            checkTSpin: (index = -1) => { resultIndex = index; },
            triggerTSpinReactive: () => {},
          };
          rotateActivePiece(host, to === (from + 1) % 4);
          expect([piece.x - 4, piece.y - 8]).toEqual(offsets[k]);
          expect(resultIndex).toBe(k === 0 ? -1 : k);
          expect([core.raw.botKick(PIECE_TYPES.indexOf(type), from, to, k, 0),
            core.raw.botKick(PIECE_TYPES.indexOf(type), from, to, k, 1)]).toEqual(offsets[k]);
        }
      }
    }
  });
  it('uses the shared kick vectors in both the game and bot, including test five promotion', () => {
    for (const v of vectors) {
      const game = new Game();
      game.useWasmCollision = false;
      game.playfield.fill(0);
      for (const [x, y] of v.cells) game.playfield[y! * 10 + x!] = 1;
      game.collisionDetector.updatePlayfield(game.playfield);
      game.activPiece = makePiece('T', v.x, v.y, v.rotation);
      expect(game.hasCollision()).toBe(false);
      core.setPosition(emptyPosition({ cells: game.playfield }));
      const kick = core.raw.botRotate(5, v.rotation, 1, v.x, v.y);
      expect(kick).toBe(v.kick);
      game.rotatePiece(true);
      expect([game.activPiece.x, game.activPiece.y]).toEqual([core.raw.botRotX(), core.raw.botRotY()]);
      if (v.upgrade) {
        const corners = Array.from({ length: 4 }, () => ({ x: 0, y: 0 }));
        const cell = (x: number, y: number) => game.getCell(x, y);
        expect(evaluateTSpin(game.activPiece, cell, 10, 20, corners, 3)).toBe('mini');
        expect(game.isTSpin).toBe('normal');
        expect(core.raw.botTSpinClass(game.activPiece.x, game.activPiece.y, game.activPiece.rotation, 1)).toBe(2);
      }
    }
  });

  it('preserves skipped tests for legacy rules', () => {
    const v = vectors[0]!;
    const game = new Game();
    game.useWasmCollision = false;
    game.rulesVersion = LEGACY_RULES_VERSION;
    game.playfield.fill(0);
    for (const [x, y] of v.cells) game.playfield[y! * 10 + x!] = 1;
    game.collisionDetector.updatePlayfield(game.playfield);
    game.activPiece = makePiece('T', v.x, v.y, v.rotation);
    game.rotatePiece(true);
    expect([game.activPiece.x, game.activPiece.y]).not.toEqual([v.x + 1, v.y]);
  });

  it.each([2, 3])('scores a known T-spin %i-line lock', (lines) => {
    const game = new Game();
    game.useWasmCollision = false;
    game.playfield.fill(0);
    game.activPiece = makePiece('T', 3, 17, 1);
    const piece = game.activPiece;
    for (let y = 20 - lines; y < 20; y++) {
      for (let x = 0; x < 10; x++) game.playfield[y * 10 + x] = 1;
    }
    for (let y = 0; y < piece.blocks.length; y++) {
      for (let x = 0; x < piece.blocks[y]!.length; x++) {
        if (piece.blocks[y]![x]) game.playfield[(piece.y + y) * 10 + piece.x + x] = 0;
      }
    }
    if (lines === 2) game.playfield[17 * 10 + 5] = 1;
    game.collisionDetector.updatePlayfield(game.playfield);
    game.checkTSpin();
    expect(game.isTSpin).toBe('normal');
    const result = game.hardDrop();
    expect(result.linesCleared).toHaveLength(lines);
    expect(result.tSpin).toBe('normal');
    expect(game.score).toBeGreaterThanOrEqual(lines === 2 ? 1200 : 1600);
  });
});

describe('replay and lockstep rules', () => {
  it('replays a kick-dependent legacy recording to its pinned hash', () => {
    const seed = 4;
    const rng = createSeededRng(seed ^ 0x918273);
    const actions = [REPLAY_ACTION.LEFT, REPLAY_ACTION.RIGHT, REPLAY_ACTION.ROTATE_CW,
      REPLAY_ACTION.ROTATE_CCW, REPLAY_ACTION.DOWN, 0];
    const recorder = new ReplayRecorder();
    recorder.start(seed, 'marathon', LEGACY_RULES_VERSION);
    for (let frame = 0; frame < 192; frame++) {
      recorder.recordMask(frame % 12 === 11 ? REPLAY_ACTION.HARD_DROP : actions[Math.floor(rng() * actions.length)]!);
      recorder.endFrame();
    }
    const recorded = recorder.stop();
    const oldFile = parseReplayFile({ ...recorded, v: 1, rules: undefined });
    expect(runReplayFile(oldFile).boardHash()).toBe(3778306353);
    expect(runReplayFile({ ...oldFile, v: 2, rules: CURRENT_RULES_VERSION }).boardHash()).toBe(2453514257);
    const playback = new ReplayPlayback(oldFile);
    playback.scrubTo(192);
    expect(hashGameState(playback.game.playfield, playback.game.score, playback.game.lines)).toBe(3778306353);
  });
  it('round-trips rules and cheese configuration through recorder, share, scrub and reset', () => {
    const recorder = new ReplayRecorder();
    recorder.start(123, 'cheese', CURRENT_RULES_VERSION, 9);
    recorder.recordMask(REPLAY_ACTION.ROTATE_CW);
    recorder.endFrame();
    const file = fromShareCode(toShareCode(recorder.stop()));
    expect(file.rules).toBe(CURRENT_RULES_VERSION);
    expect(file.cheeseRows).toBe(9);
    const sim = runReplayFile(file);
    const playback = new ReplayPlayback(file);
    playback.scrubTo(1);
    expect(playback.game.playfield).toEqual(sim.game.playfield);
    expect(playback.game.activPiece.blocks).toEqual(sim.game.activPiece.blocks);
    expect([playback.game.activPiece.x, playback.game.activPiece.y, playback.game.activPiece.rotation])
      .toEqual([sim.game.activPiece.x, sim.game.activPiece.y, sim.game.activPiece.rotation]);
    const reset = new GameSimulator(123, 'cheese', CURRENT_RULES_VERSION, 9);
    reset.reset(123, 'cheese', CURRENT_RULES_VERSION, 9);
    expect(reset.game.countGarbageCells()).toBe(81);
    expect(new GameSimulator(123, 'cheese', CURRENT_RULES_VERSION, 9).game.playfield).toEqual(reset.game.playfield);
  });

  it('accepts all replay modes, missing rules as legacy, and rejects unknown rules', () => {
    for (const mode of ['marathon', 'sprint', 'ultra', 'cheese', 'zen', 'versus'] as const) {
      const file = createReplayFile({ seed: 1, mode, frames: 1, tickMs: 1000 / 60 }, []);
      expect(fromShareCode(toShareCode(file)).mode).toBe(mode);
      if (mode === 'cheese') {
        expect(parseReplayFile({ ...file, v: 1, rules: undefined }).nonDeterministic).toBe(true);
      } else {
        expect(parseReplayFile({ ...file, v: 1, rules: undefined }).rules).toBe(LEGACY_RULES_VERSION);
      }
      expect(() => parseReplayFile({ ...file, rules: undefined })).toThrow(/missing replay rules/);
      expect(() => parseReplayFile({ ...file, rules: 99 })).toThrow(/unsupported rules/);
    }
  });

  it('validates wire versions and applies them to both lockstep boards', () => {
    const payload = { matchSeed: 5, p0Seed: 5, p1Seed: 6, inputDelay: 3, startFrame: 0, rules: CURRENT_RULES_VERSION };
    const message = { type: NetMessageType.MatchStart, payload };
    const bytes = encodeNetMessage(message);
    expect(decodeNetMessage(bytes)).toEqual(message);
    const engine = new LockstepEngine(0, {});
    engine.receiveMessage(decodeNetMessage(bytes));
    expect([engine.sim.g0.rulesVersion, engine.sim.g1.rulesVersion]).toEqual([2, 2]);
    engine.receiveMessage(decodeNetMessage(bytes.subarray(0, bytes.length - 1)));
    expect([engine.sim.g0.rulesVersion, engine.sim.g1.rulesVersion]).toEqual([1, 1]);
    bytes[bytes.length - 1] = 99;
    expect(() => decodeNetMessage(bytes)).toThrow(/unsupported rules/);
    expect(() => netMessageFromBase64(btoa(String.fromCharCode(...bytes)))).toThrow(/unsupported rules/);
  });
});
