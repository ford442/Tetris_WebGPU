import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { InputProfile } from '../src/input/inputProfile.js';
import { HANDLING_PRESETS, type HandlingSettings } from '../src/input/handling.js';
import { defaultControlSettings } from '../src/input/controlSettings.js';
import { runReplayFile } from '../src/replay/simulator.js';
import { decodeInputStream } from '../src/replay/format.js';
import { makeScript, playLive } from './helpers/liveInputRun.js';

const FRAMES = 2400;
const SEED = 0x5eed1234;
const script = makeScript(FRAMES, 7);

const EXTREME: HandlingSettings = { das: 20, arr: 0, softDropFactor: 5, dasCutDelay: 300 };
const SLOW: HandlingSettings = { das: 300, arr: 100, softDropFactor: 41, dasCutDelay: 0 };
const profiles: { name: string; handling: HandlingSettings }[] = [
  ...HANDLING_PRESETS.map((p) => ({ name: p.id, handling: p.values })),
  { name: 'extreme', handling: EXTREME },
  { name: 'slow', handling: SLOW },
];

describe('handling settings never affect replay playback', () => {
  const live = profiles.map((p) => ({ ...p, run: playLive(SEED, script, p.handling, FRAMES) }));

  it('the live script is non-trivial (pieces get placed, lines clear or the stack grows)', () => {
    for (const { run } of live) {
      expect(run.game.runStats.piecesPlaced).toBeGreaterThan(10);
    }
  });

  it('different handling records different press streams (so the test is not vacuous)', () => {
    const streams = new Set(live.map(({ run }) => run.file.inputs));
    expect(streams.size).toBeGreaterThan(2);
  });

  it('every recording replays to exactly the board it was played on', () => {
    for (const { name, run } of live) {
      const replayed = runReplayFile(run.file);
      expect(replayed.boardHash(), name).toBe(run.hash);
    }
  });

  it('the same replay yields the same final hash under any handling settings', () => {
    const profile = new InputProfile(defaultControlSettings());
    for (const recorded of live) {
      const expected = recorded.run.hash;
      for (const p of profiles) {
        // Change the live handling to p, then play the recording back.
        const controls = defaultControlSettings();
        controls.handling = [{ ...p.handling }, { ...p.handling }];
        profile.set(controls);
        expect(runReplayFile(recorded.run.file).boardHash(), `${recorded.name} replayed under ${p.name}`).toBe(expected);
      }
    }
  });

  it('a recording is just presses: decoding it needs no handling', () => {
    const events = decodeInputStream(live[0]!.run.file.inputs);
    expect(events.length).toBeGreaterThan(0);
    for (const e of events) expect(e.mask).toBeGreaterThan(0);
  });
});

describe('replay code is independent of the input layer (ratchet)', () => {
  function sources(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const p = join(dir, name);
      return statSync(p).isDirectory() ? sources(p) : p.endsWith('.ts') ? [p] : [];
    });
  }

  it('src/replay/ imports nothing from src/input/ or the settings', () => {
    for (const file of sources('src/replay')) {
      const text = readFileSync(file, 'utf8');
      expect(text, file).not.toMatch(/from ['"][^'"]*\/input\//);
      expect(text, file).not.toMatch(/gameSettings|controlSettings|inputProfile/);
    }
  });
});
