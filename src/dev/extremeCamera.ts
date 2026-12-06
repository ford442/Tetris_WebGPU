/**
 * Dev/QA: the extreme oblique camera used to check transparency and mask edges.
 *
 * Persisted in localStorage (`tetris_debug_extreme_camera = '1'`) but read once at module load and
 * cached here, so the render loop polls a boolean instead of hitting storage every frame.
 */
const KEY = 'tetris_debug_extreme_camera';

function readStored(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

let enabled = readStored();

export function isExtremeCamera(): boolean {
  return enabled;
}

/** Flip the flag and persist it. Returns the new state. */
export function toggleExtremeCamera(): boolean {
  enabled = !enabled;
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(KEY, enabled ? '1' : '0');
  } catch {
    // Storage unavailable (private mode / quota): the toggle still works for this session.
  }
  return enabled;
}
