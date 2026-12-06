import { describe, expect, it } from 'vitest';
import {
  applyInputTimingPreset, applyQualityPreset, createDefaultInputSettings,
  createDefaultSettings, findBindingConflict, inputKeyMap, parseGameSettings,
  parseInputSettings, resetInputSettings,
} from '../src/config/gameSettings.js';

describe('input settings', () => {
  it('migrates old settings to independent defaults matching local versus', () => {
    const old = parseGameSettings({ version: 1, quality: 'high', mute: true });
    expect(old.version).toBe(2);
    expect(old.mute).toBe(true);
    expect(old.input).toEqual(createDefaultInputSettings());
    expect(inputKeyMap(old.input.players.player1)).toMatchObject({
      ArrowLeft: 'left', ArrowUp: 'hardDrop', ShiftRight: 'hold',
    });
    expect(inputKeyMap(old.input.players.player2)).toMatchObject({
      KeyA: 'left', KeyL: 'rotateCW', Tab: 'hold',
    });
    expect(old.input.players.player1.timing).toEqual({
      dasMs: 100, arrMs: 0, softDropFactor: 1000, dasCutMs: 0,
    });
    old.input.players.player1.bindings.left.push('KeyB');
    expect(createDefaultInputSettings().players.player1.bindings.left).toEqual(['ArrowLeft']);
  });

  it('round-trips edits and preserves them across graphics presets', () => {
    const settings = createDefaultSettings();
    settings.input.players.player1.bindings.left = ['KeyB'];
    settings.input.players.player2.timing.softDropFactor = 42;
    const loaded = parseGameSettings(JSON.parse(JSON.stringify(settings)));
    expect(loaded.input).toEqual(settings.input);
    expect(applyQualityPreset(loaded, 'low').input).toEqual(settings.input);
    expect(applyQualityPreset(loaded, 'low').mute).toBe(loaded.mute);
  });

  it('rejects invalid timings and conflicting or reserved bindings', () => {
    const raw = createDefaultInputSettings();
    raw.players.player1.timing.dasMs = -1;
    raw.players.player1.timing.arrMs = Infinity;
    raw.players.player1.timing.softDropFactor = 1001;
    raw.players.player2.timing.dasCutMs = 120;
    raw.players.player1.bindings.left = ['KeyA'];
    const parsed = parseInputSettings(raw);
    expect(parsed.players.player1.timing).toEqual({
      dasMs: 100, arrMs: 0, softDropFactor: 1000, dasCutMs: 0,
    });
    expect(parsed.players.player2.timing.dasCutMs).toBe(120);
    expect(parsed.players.player1.bindings).toEqual(createDefaultInputSettings().players.player1.bindings);
    raw.players.player1.bindings.left = ['Escape'];
    expect(parseInputSettings(raw).players.player1.bindings.left).toEqual(['ArrowLeft']);
    expect(parseInputSettings({ players: { player1: { bindings: { left: ['KeyA'] } } } }))
      .toEqual(createDefaultInputSettings());
  });

  it('detects intra- and inter-player conflicts while allowing the edited slot', () => {
    const input = createDefaultInputSettings();
    expect(findBindingConflict(input, 'KeyA')).toEqual({ code: 'KeyA', player: 'player2', action: 'left' });
    expect(findBindingConflict(input, 'ArrowLeft', { player: 'player1', action: 'left', index: 0 })).toBeUndefined();
    expect(findBindingConflict(input, 'ArrowLeft', { player: 'player1', action: 'right', index: 0 })?.action).toBe('left');
  });

  it('applies timing presets to one player and resets without shared objects', () => {
    const input = createDefaultInputSettings();
    input.players.player1.bindings.left = [];
    const updated = applyInputTimingPreset(input, 'player2', 'beginner');
    expect(updated.players.player1).toEqual(input.players.player1);
    expect(updated.players.player2.timing.softDropFactor).toBe(20);
    expect(resetInputSettings()).toEqual(createDefaultInputSettings());
    expect(parseInputSettings(input).players.player1.bindings.left).toEqual([]);
  });
});
