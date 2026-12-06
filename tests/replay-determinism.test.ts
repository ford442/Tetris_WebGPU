import { describe, expect, it, vi } from 'vitest';
import { REPLAY_ACTION } from '../src/replay/actions.js';
import { hashGameState } from '../src/replay/boardHash.js';
import {
  createReplayFile,
  decodeInputStream,
  encodeInputStream,
  eventsFromActionNames,
  fromShareCode,
  toShareCode,
  type ReplayInputEvent,
} from '../src/replay/format.js';
import { runReplayFile, runSimulation } from '../src/replay/simulator.js';
import { createDefaultSettings, SETTINGS_STORAGE_KEY } from '../src/config/gameSettings.js';

describe('replay determinism', () => {
  const seed = 0xdecafbad;
  const events: ReplayInputEvent[] = eventsFromActionNames([
    { frame: 30, action: 'left' },
    { frame: 31, action: 'left' },
    { frame: 45, action: 'rotateCW' },
    { frame: 60, action: 'down' },
    { frame: 61, action: 'down' },
    { frame: 62, action: 'hardDrop' },
    { frame: 120, action: 'rotateCCW' },
    { frame: 150, action: 'hold' },
    { frame: 200, action: 'right' },
    { frame: 201, action: 'right' },
    { frame: 250, action: 'hardDrop' },
  ]);
  const maxFrame = 400;

  it('same seed + inputs yields identical board hash', () => {
    const a = runSimulation(seed, events, maxFrame);
    const b = runSimulation(seed, events, maxFrame);
    const hashA = hashGameState(a.game.playfield, a.game.score, a.game.lines);
    const hashB = hashGameState(b.game.playfield, b.game.score, b.game.lines);
    expect(hashB).toBe(hashA);
    expect(hashA).not.toBe(0);
  });

  it('plays recorded actions identically regardless of live handling settings', () => {
    const file = createReplayFile(
      { seed, mode: 'marathon', tickMs: 1000 / 60, frames: maxFrame },
      events,
    );
    const settings = createDefaultSettings();
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    });
    try {
      settings.input.players.player1.timing = { dasMs: 0, arrMs: 0, softDropFactor: 1000, dasCutMs: 0 };
      storage.set(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
      const fast = runReplayFile(file).boardHash();
      settings.input.players.player1.timing = { dasMs: 1000, arrMs: 1000, softDropFactor: 1, dasCutMs: 1000 };
      storage.set(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
      expect(runReplayFile(file).boardHash()).toBe(fast);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('encodes and decodes input stream losslessly', () => {
    const b64 = encodeInputStream(events);
    const decoded = decodeInputStream(b64);
    expect(decoded).toEqual(events);
  });

  it('share code round-trips seed and inputs', () => {
    const file = createReplayFile(
      { seed, mode: 'marathon', tickMs: 1000 / 60, frames: maxFrame },
      events,
    );
    const code = toShareCode(file);
    const parsed = fromShareCode(code);
    expect(parsed.seed).toBe(seed);
    expect(decodeInputStream(parsed.inputs)).toEqual(events);
  });

  it('action bitfield composes on the same frame', () => {
    const merged = eventsFromActionNames([
      { frame: 10, action: 'left' },
      { frame: 10, action: 'rotateCW' },
    ]);
    expect(merged).toEqual([
      { frame: 10, mask: REPLAY_ACTION.LEFT | REPLAY_ACTION.ROTATE_CW },
    ]);
  });
});
