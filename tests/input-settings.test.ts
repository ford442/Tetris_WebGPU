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
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyQualityPreset,
  loadGameSettings,
  migrateSettings,
  parseGameSettings,
  saveGameSettings,
  SETTINGS_STORAGE_KEY,
  SETTINGS_VERSION,
  settingsFromPreset,
} from '../src/config/gameSettings.js';
import { bindKey } from '../src/input/bindings.js';
import { defaultControlSettings, parseControlSettings } from '../src/input/controlSettings.js';
import {
  ARR_RANGE,
  DAS_RANGE,
  DEFAULT_HANDLING,
  HANDLING_PRESETS,
  matchHandlingPreset,
  parseHandling,
  SDF_RANGE,
  SOFT_DROP_INSTANT,
  softDropIntervalMs,
} from '../src/input/handling.js';
import { InputProfile } from '../src/input/inputProfile.js';

function createStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() { return map.size; },
    clear: () => map.clear(),
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    removeItem: (k: string) => { map.delete(k); },
    setItem: (k: string, v: string) => { map.set(k, v); },
  };
}

describe('input settings persistence', () => {
  let storage: Storage;
  beforeEach(() => {
    storage = createStorage();
    vi.stubGlobal('localStorage', storage);
  });

  it('is schema version 2 and carries default controls', () => {
    expect(SETTINGS_VERSION).toBe(2);
    const s = settingsFromPreset('high');
    expect(s.version).toBe(2);
    expect(s.controls).toEqual(defaultControlSettings());
  });

  it('migrates a v1 blob: every old setting kept, controls defaulted, version bumped', () => {
    const v1 = { version: 1, quality: 'low', mute: true, sfxVolume: 0.5, nextQueueDepth: 3, colorPalette: 'highContrast' };
    storage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(v1));
    const loaded = loadGameSettings();
    expect(loaded.version).toBe(2);
    expect(loaded.mute).toBe(true);
    expect(loaded.sfxVolume).toBe(0.5);
    expect(loaded.nextQueueDepth).toBe(3);
    expect(loaded.colorPalette).toBe('highContrast');
    expect(loaded.controls).toEqual(defaultControlSettings());
  });

  it('migrateSettings is idempotent and never overwrites existing controls', () => {
    const once = migrateSettings({ version: 1 });
    expect(once.version).toBe(2);
    expect(migrateSettings(once)).toBe(once);
    const kept = { version: 2, controls: { showInputDisplay: true } };
    expect(migrateSettings(kept)).toBe(kept);
    expect(migrateSettings({ version: 1, controls: { showInputDisplay: true } }).controls).toEqual({ showInputDisplay: true });
  });

  it('a settings blob from a newer build is read best-effort, not discarded', () => {
    const parsed = parseGameSettings({ version: 9, quality: 'low', mute: true });
    expect(parsed.mute).toBe(true);
    expect(parsed.version).toBe(2);
  });

  it('rebinds and handling survive a reload (save → load)', () => {
    const settings = settingsFromPreset('medium');
    const rebind = bindKey(settings.controls.bindings, 0, 'rotateCW', 'KeyV');
    expect(rebind.ok).toBe(true);
    if (!rebind.ok) return;
    settings.controls.bindings = rebind.set;
    settings.controls.handling[0] = { das: 83, arr: 7, softDropFactor: 23, dasCutDelay: 40 };
    settings.controls.handling[1] = { das: 150, arr: 0, softDropFactor: SOFT_DROP_INSTANT, dasCutDelay: 0 };
    settings.controls.gamepad = { deadzone: 0.55, rumble: false, players: { 'Pad A': 1 } };
    settings.controls.showInputDisplay = true;
    saveGameSettings(settings);

    const reloaded = loadGameSettings();
    expect(reloaded.controls).toEqual(settings.controls);
    expect(reloaded.controls.bindings[0].rotateCW).toContain('KeyV');
    expect(reloaded.controls.handling[0].das).toBe(83);
    expect(reloaded.controls.handling[1].das).toBe(150);
  });

  it('a graphics preset change does not touch controls', () => {
    const current = settingsFromPreset('low');
    current.controls.handling[0] = { das: 55, arr: 3, softDropFactor: 12, dasCutDelay: 9 };
    const next = applyQualityPreset(current, 'ultra');
    expect(next.quality).toBe('ultra');
    expect(next.controls).toEqual(current.controls);
  });

  it('a profile change persisted through GameSettings reaches a fresh profile after reload', () => {
    const settings = settingsFromPreset('high');
    const profile = new InputProfile(settings.controls);
    const saved: unknown[] = [];
    profile.onChange((c) => {
      saved.push(c);
      saveGameSettings({ ...settings, controls: c });
    });
    const next = defaultControlSettings();
    next.handling[1] = { das: 120, arr: 20, softDropFactor: 30, dasCutDelay: 5 };
    profile.set(next);
    expect(saved).toHaveLength(1);
    const fresh = new InputProfile(loadGameSettings().controls);
    expect(fresh.handling(1).das).toBe(120);
    expect(fresh.handling(0)).toEqual(DEFAULT_HANDLING);
  });

  it('garbage in storage falls back field by field', () => {
    const parsed = parseControlSettings({
      bindings: 'x',
      handling: [{ das: 'fast', arr: -5, softDropFactor: 1e9 }, null],
      gamepad: { deadzone: 7, rumble: 'yes', players: { a: 2, b: 1, c: 'z' } },
      showInputDisplay: 1,
    });
    expect(parsed.handling[0]).toEqual({ ...DEFAULT_HANDLING, arr: ARR_RANGE.min, softDropFactor: SDF_RANGE.max });
    expect(parsed.handling[1]).toEqual(DEFAULT_HANDLING);
    expect(parsed.gamepad.deadzone).toBeLessThanOrEqual(0.9);
    expect(parsed.gamepad.rumble).toBe(true);
    expect(parsed.gamepad.players).toEqual({ b: 1 });
    expect(parsed.showInputDisplay).toBe(false);
  });
});

describe('handling', () => {
  it('the default preset is the handling the game shipped with (DAS 100, ARR 0, instant soft drop)', () => {
    expect(DEFAULT_HANDLING).toEqual({ das: 100, arr: 0, softDropFactor: SOFT_DROP_INSTANT, dasCutDelay: 0 });
    expect(matchHandlingPreset(DEFAULT_HANDLING)).toBe('default');
    expect(matchHandlingPreset({ ...DEFAULT_HANDLING, das: 101 })).toBeNull();
  });

  it('every preset is inside the slider ranges', () => {
    for (const p of HANDLING_PRESETS) {
      expect(parseHandling(p.values)).toEqual(p.values);
    }
  });

  it('clamps and rounds slider values', () => {
    const h = parseHandling({ das: 5, arr: 250.4, softDropFactor: 0, dasCutDelay: 1e6 });
    expect(h.das).toBe(DAS_RANGE.min);
    expect(h.arr).toBe(ARR_RANGE.max);
    expect(h.softDropFactor).toBe(SDF_RANGE.min);
    expect(h.dasCutDelay).toBe(300);
  });

  it('soft-drop interval is gravity / factor, and 0 (no limit) at the top stop', () => {
    expect(softDropIntervalMs({ ...DEFAULT_HANDLING, softDropFactor: 20 }, 1000)).toBe(50);
    expect(softDropIntervalMs({ ...DEFAULT_HANDLING, softDropFactor: SOFT_DROP_INSTANT }, 1000)).toBe(0);
  });
});
