/**
 * Per-instance data for the instanced block draw: playfield cells, ghost, garbage telegraph,
 * trails and the lock squash all become records in one `Float32Array`, drawn with ONE
 * `draw(36, count)` per frame (the border is a second, static, draw). This replaced one bind
 * group + one 256-byte uniform slot + one draw call per cell (`viewPlayfield.ts`).
 *
 * Record layout: `shared/blockInstanceLayout.json` (position xyz, colour rgba, scale xy). The model
 * transform of every block was a translate (plus, for the squash, a pivoted scale) and the normal
 * matrix was always identity, so a translate + scale is all the vertex stage needs; the
 * view-projection matrix is a per-frame uniform instead of being copied into every cell's slot.
 *
 * Pure and GPU-free: `tests/block-instances.test.ts` runs it in Node.
 */

import layout from '../../shared/blockInstanceLayout.json';
import type { GameState } from '../game/gameState.js';
import type { EchoTrail, SquashAndFlashState } from './effects.js';
import { boardWorldX, boardWorldY, borderWorldX, borderWorldY } from './renderMetrics.js';
import type { ThemeColors } from './themes.js';

/** Bytes per instance record. */
export const BLOCK_INSTANCE_STRIDE: number = layout.stride;
/** Floats per instance record. */
export const BLOCK_INSTANCE_FLOATS = BLOCK_INSTANCE_STRIDE / 4;

/** Vertex attributes of the instance buffer (`stepMode: 'instance'`), straight from the shared layout. */
export const BLOCK_INSTANCE_ATTRIBUTES: GPUVertexAttribute[] = layout.attributes.map((a) => ({
  shaderLocation: a.shaderLocation,
  format: a.format as GPUVertexFormat,
  offset: a.offset,
}));

const OFFSET = Object.fromEntries(layout.attributes.map((a) => [a.name, a.offset / 4])) as Record<
  'position' | 'color' | 'scale',
  number
>;

/**
 * Instances one board may contribute per frame. Kept at the old bind-group cache size (200) so a
 * full board drops exactly the trail blocks it dropped before; the GPU cost no longer depends on it.
 */
export const BOARD_INSTANCE_BUDGET = 200;
/** Trails only start while at least this much of the budget is left (the old `CACHE.length - 8`). */
const TRAIL_HEADROOM = 8;

/** Border cells: 12 x 22 frame minus the 10 x 20 well. */
export const BORDER_INSTANCE_COUNT = 12 * 2 + 20 * 2;

/** The slice of `VisualEffects` the instance builder reads (and, for the ghost trail / magnet, writes). */
export interface BlockInstanceEffects {
  rotationFlashTimer: number;
  ghostTrailTimer: number;
  magnetWorldX: number;
  magnetWorldY: number;
  magnetStrength: number;
  hardDropTrail: {
    active: boolean;
    startRow: number;
    endRow: number;
    pieceX: number;
    blocks: number[][] | null;
    colorIdx: number;
    timer: number;
    duration: number;
  };
  echoTrails: EchoTrail[];
  squashAndFlash: SquashAndFlashState;
  /** Ghost-trail re-arm bookkeeping (not declared on VisualEffects; created on first use). */
  _lastActiveY?: number;
  _lastActiveRot?: number;
}

const FALLBACK_TRAIL_COLOR = [0.9, 0.9, 0.9];
const WHITE = [1.0, 1.0, 1.0];

/** A growable-by-reset, fixed-capacity instance array. Allocation-free after construction. */
export class BlockInstanceBatch {
  readonly data: Float32Array;
  count = 0;

  constructor(readonly capacity: number) {
    this.data = new Float32Array(capacity * BLOCK_INSTANCE_FLOATS);
  }

  reset(): void {
    this.count = 0;
  }

  /** Bytes in use (what to upload). */
  get byteLength(): number {
    return this.count * BLOCK_INSTANCE_STRIDE;
  }

  /** Append one block; returns false (and writes nothing) when the batch is full. */
  push(x: number, y: number, z: number, r: number, g: number, b: number, a: number, sx = 1, sy = 1): boolean {
    if (this.count >= this.capacity) return false;
    const d = this.data;
    const at = this.count * BLOCK_INSTANCE_FLOATS;
    const p = at + OFFSET.position;
    d[p] = x; d[p + 1] = y; d[p + 2] = z;
    const c = at + OFFSET.color;
    d[c] = r; d[c + 1] = g; d[c + 2] = b; d[c + 3] = a;
    const s = at + OFFSET.scale;
    d[s] = sx; d[s + 1] = sy;
    this.count++;
    return true;
  }
}

/** Append the static border frame (one colour, never animated). */
export function appendBorderInstances(batch: BlockInstanceBatch, theme: ThemeColors, worldOffsetX = 0): void {
  const border = theme.border;
  const r = border[0] ?? 0;
  const g = border[1] ?? 0;
  const b = border[2] ?? 0;
  for (let row = 0; row < 22; row++) {
    const edgeRow = row === 0 || row === 21;
    for (let col = 0; col < 12; col++) {
      if (!edgeRow && col !== 0 && col !== 11) continue;
      batch.push(borderWorldX(col) + worldOffsetX, borderWorldY(row), 0, r, g, b, 1.0);
    }
  }
}

/** Reused column scratch for the ghost trail (a piece spans at most 4 columns). */
const trailColumns = new Int32Array(4);

/**
 * Append one board's blocks in draw order: cells (locked, ghost, active piece at its smoothed
 * position), the versus garbage telegraph, the ghost light-trail, the hard-drop trail, neon echo
 * trails and the lock squash. Returns how many instances were appended.
 */
export function appendBoardInstances(
  batch: BlockInstanceBatch,
  state: GameState,
  theme: ThemeColors,
  fx: BlockInstanceEffects,
  visualX: number,
  visualY: number,
  worldOffsetX = 0,
): number {
  const start = batch.count;
  const limit = Math.min(start + BOARD_INSTANCE_BUDGET, batch.capacity);
  const worldX = (col: number) => boardWorldX(col) + worldOffsetX;
  const { playfield, activePiece } = state;
  const pieceRows = activePiece ? activePiece.blocks.length : 0;
  const pieceCols = pieceRows > 0 ? (activePiece.blocks[0]?.length ?? 0) : 0;

  // Magnetic UV wobble: world-space centre of the (smoothed) active piece, read by the block shader.
  if (activePiece) {
    const firstRow = activePiece.blocks[0];
    const pieceWidth = firstRow ? firstRow.length : 1;
    fx.magnetWorldX = worldX(visualX + pieceWidth * 0.5);
    fx.magnetWorldY = boardWorldY(visualY + pieceRows * 0.5);
    fx.magnetStrength = 1.0;
  } else {
    fx.magnetStrength = 0.0;
  }

  for (let row = 0; row < playfield.length; row++) {
    const cells = playfield[row]!;
    for (let col = 0; col < cells.length; col++) {
      const value = cells[col]!;
      if (!value) continue;
      if (batch.count >= limit) break;

      const color = theme[Math.abs(value)] || theme[0]!;
      let r = color[0]!;
      let g = color[1]!;
      let b = color[2]!;
      const alpha = value < 0 ? 0.35 : 1.0;

      const relX = col - (activePiece?.x ?? 0);
      const relY = row - (activePiece?.y ?? 0);
      const solidActive = value > 0 && relY >= 0 && relY < pieceRows && relX >= 0 && relX < pieceCols
        && activePiece.blocks[relY]![relX] !== 0;

      if (solidActive) {
        if (fx.rotationFlashTimer > 0) {
          const flash = fx.rotationFlashTimer * 3.0;
          r = Math.min(r + flash, 1.0);
          g = Math.min(g + flash, 1.0);
          b = Math.min(b + flash, 1.0);
        }
        batch.push(worldX(visualX + relX), boardWorldY(visualY + relY), 0, r, g, b, alpha);
      } else {
        batch.push(worldX(col), boardWorldY(row), 0, r, g, b, alpha);
      }
    }
  }

  appendGarbageTelegraph(batch, limit, state.pendingGarbageRows ?? 0, visualX, visualY, worldX);
  appendGhostTrail(batch, limit, state, theme, fx, visualX, visualY, worldX);
  appendHardDropTrail(batch, limit, theme, fx, worldX);
  appendEchoTrails(batch, limit, theme, fx, worldX);
  appendSquash(batch, limit, theme, fx, worldX);

  return batch.count - start;
}

/** Versus: a pulsing red bar just left of the well, one block per pending garbage row. */
function appendGarbageTelegraph(
  batch: BlockInstanceBatch,
  limit: number,
  rows: number,
  visualX: number,
  visualY: number,
  worldX: (col: number) => number,
): void {
  if (rows <= 0) return;
  const pulse = (Math.sin(Date.now() / 150) * 0.5 + 0.5) * 0.5 + 0.5;
  const alpha = 0.8 * pulse;
  for (let r = 0; r < rows; r++) {
    if (batch.count >= limit) break;
    batch.push(worldX(visualX + -1), boardWorldY(visualY + (19 - r)), 0, 1.0, 0.1, 0.1, alpha);
  }
}

/** Fading copies of the active piece between its smoothed position and its ghost (~200 ms after a move). */
function appendGhostTrail(
  batch: BlockInstanceBatch,
  limit: number,
  state: GameState,
  theme: ThemeColors,
  fx: BlockInstanceEffects,
  visualX: number,
  visualY: number,
  worldX: (col: number) => number,
): void {
  const piece = state.activePiece;
  if (!piece || fx.ghostTrailTimer <= 0 || batch.count >= limit - TRAIL_HEADROOM) return;

  // Detect a move/rotate this frame and (re)arm the 200 ms window.
  const lastY = fx._lastActiveY ?? Number.NaN;
  if (Math.abs(piece.y - lastY) > 0.01 || piece.rotation !== fx._lastActiveRot) {
    fx.ghostTrailTimer = 0.2;
    fx._lastActiveY = piece.y;
    fx._lastActiveRot = piece.rotation;
  }
  const progress = Math.max(0.0, Math.min(1.0, fx.ghostTrailTimer / 0.2));

  const blocks = piece.blocks;
  const pieceH = blocks.length;
  const pieceW = blocks[0]?.length ?? 0;
  if (pieceW <= 0 || pieceH <= 0) return;

  // Columns the piece occupies (deduplicated, in first-seen order), then the topmost ghost cell.
  let columnCount = 0;
  for (let ly = 0; ly < pieceH; ly++) {
    for (let lx = 0; lx < pieceW; lx++) {
      if (blocks[ly]![lx] === 0) continue;
      const c = piece.x + lx;
      let seen = false;
      for (let i = 0; i < columnCount; i++) if (trailColumns[i] === c) seen = true;
      if (!seen && columnCount < trailColumns.length) trailColumns[columnCount++] = c;
    }
  }
  const playfield = state.playfield;
  let ghostTopY = -1;
  for (let r = 0; r < playfield.length && ghostTopY < 0; r++) {
    for (let i = 0; i < columnCount; i++) {
      const c = trailColumns[i]!;
      if (c >= 0 && c < 10 && playfield[r]![c]! < 0) {
        ghostTopY = r;
        break;
      }
    }
  }

  const gap = ghostTopY >= 0 ? ghostTopY - piece.y : 0;
  if (gap <= 0.6) return;

  let colorIdx = 4;
  for (let ly = 0; ly < pieceH && colorIdx === 4; ly++) {
    for (let lx = 0; lx < pieceW; lx++) {
      const v = blocks[ly]![lx]!;
      if (v > 0) {
        colorIdx = v;
        break;
      }
    }
  }
  const baseCol = theme[colorIdx] || theme[1] || FALLBACK_TRAIL_COLOR;

  const numSamples = Math.min(5, Math.max(2, Math.floor(gap * 0.6)));
  for (let s = 0; s < numSamples; s++) {
    const t = numSamples <= 1 ? 0.5 : s / (numSamples - 1);
    const fade = 1.0 - t * 0.85;
    const alpha = 0.55 + fade * 0.30; // stays >= ~0.42 so the shader does not take the ghost path
    const brightness = 1.0 + fade * 2.2;
    const r = Math.min(2.0, baseCol[0]! * brightness);
    const g = Math.min(2.0, baseCol[1]! * brightness);
    const b = Math.min(2.0, baseCol[2]! * brightness);
    const baseRow = visualY + t * gap;
    for (let ly = 0; ly < pieceH; ly++) {
      for (let lx = 0; lx < pieceW; lx++) {
        if (blocks[ly]![lx] === 0) continue;
        if (batch.count >= limit) break;
        batch.push(worldX(visualX + lx), boardWorldY(baseRow + ly), 0, r, g, b, alpha * progress);
      }
    }
  }
}

/** Optional (setting) trail along the hard-drop path. */
function appendHardDropTrail(
  batch: BlockInstanceBatch,
  limit: number,
  theme: ThemeColors,
  fx: BlockInstanceEffects,
  worldX: (col: number) => number,
): void {
  const hdt = fx.hardDropTrail;
  const blocks = hdt.blocks;
  if (!hdt.active || !blocks || hdt.timer <= 0 || batch.count >= limit - TRAIL_HEADROOM) return;
  const progress = Math.max(0, hdt.timer / hdt.duration);
  const gap = hdt.endRow - hdt.startRow;
  const pieceH = blocks.length;
  const pieceW = blocks[0]?.length ?? 0;
  const baseCol = theme[hdt.colorIdx || 4] || theme[1] || FALLBACK_TRAIL_COLOR;
  const numSamples = Math.min(8, Math.max(2, Math.floor(gap * 0.5)));

  for (let s = 0; s < numSamples; s++) {
    const t = numSamples <= 1 ? 0.5 : s / (numSamples - 1);
    const fade = 1 - t * 0.85;
    const alpha = (0.35 + fade * 0.4) * progress;
    const brightness = 1 + fade * 1.8;
    const r = Math.min(2, baseCol[0]! * brightness);
    const g = Math.min(2, baseCol[1]! * brightness);
    const b = Math.min(2, baseCol[2]! * brightness);
    const baseRow = hdt.startRow + t * gap;
    for (let ly = 0; ly < pieceH; ly++) {
      for (let lx = 0; lx < pieceW; lx++) {
        if (blocks[ly]![lx] === 0) continue;
        if (batch.count >= limit) break;
        batch.push(worldX(hdt.pieceX + lx), boardWorldY(baseRow + ly), 0, r, g, b, alpha);
      }
    }
  }
}

/** Neon Bricklayer holographic movement / soft-drop trails (alpha < 0.4 takes the shader's ghost path). */
function appendEchoTrails(
  batch: BlockInstanceBatch,
  limit: number,
  theme: ThemeColors,
  fx: BlockInstanceEffects,
  worldX: (col: number) => number,
): void {
  for (const trail of fx.echoTrails) {
    if (batch.count >= limit - TRAIL_HEADROOM) break;
    const pieceH = trail.blocks.length;
    const pieceW = trail.blocks[0]?.length ?? 0;
    const baseCol = theme[trail.colorIdx] || theme[1] || FALLBACK_TRAIL_COLOR;
    const decay = Math.exp(-trail.age * 15.0);
    const alpha = Math.min(0.38, 0.35 * decay * trail.intensity);
    const cyan = trail.colorIdx % 2 === 0;
    const tr = cyan ? 0.2 : 1.0;
    const tg = cyan ? 0.9 : 0.2;
    const tb = cyan ? 1.0 : 0.8;
    const mix = 0.6;
    const gain = 1.5 + trail.intensity;
    const r = Math.min(2.0, (baseCol[0]! * (1 - mix) + tr * mix) * gain);
    const g = Math.min(2.0, (baseCol[1]! * (1 - mix) + tg * mix) * gain);
    const b = Math.min(2.0, (baseCol[2]! * (1 - mix) + tb * mix) * gain);
    for (let ly = 0; ly < pieceH; ly++) {
      for (let lx = 0; lx < pieceW; lx++) {
        if (trail.blocks[ly]![lx] === 0) continue;
        if (batch.count >= limit) break;
        batch.push(worldX(trail.x + lx), boardWorldY(trail.y + ly), 0, r, g, b, alpha);
      }
    }
  }
}

/** Lock squash: scale about the block's bottom edge and flash white, recovering over ~120 ms. */
function appendSquash(
  batch: BlockInstanceBatch,
  limit: number,
  theme: ThemeColors,
  fx: BlockInstanceEffects,
  worldX: (col: number) => number,
): void {
  const sq = fx.squashAndFlash;
  if (!sq.active || !sq.blocks || batch.count >= limit - TRAIL_HEADROOM) return;
  const pieceH = sq.blocks.length;
  const pieceW = sq.blocks[0]?.length ?? 0;
  const baseCol = theme[theme[4] ? 4 : 1] || WHITE;
  const t = sq.timer;
  const sx = 1.0 + 0.08 * (1.0 - t);
  const sy = 1.0 - 0.18 * (1.0 - t);
  const flash = (1.0 - t) * 1.5;
  const r = Math.min(1.0, baseCol[0]! + flash);
  const g = Math.min(1.0, baseCol[1]! + flash);
  const b = Math.min(1.0, baseCol[2]! + flash);
  for (let ly = 0; ly < pieceH; ly++) {
    for (let lx = 0; lx < pieceW; lx++) {
      if (sq.blocks[ly]![lx] === 0) continue;
      if (batch.count >= limit) break;
      // translate(bottom edge) * scale * translate(back up) == scale, then this translation.
      const y = boardWorldY(sq.y + ly) - 1.1 + 1.1 * sy;
      batch.push(worldX(sq.x + lx), y, 0, r, g, b, 1.0, sx, sy);
    }
  }
}
