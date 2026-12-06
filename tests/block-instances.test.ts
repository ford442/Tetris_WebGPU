/**
 * The instanced block draw's CPU side (src/webgpu/blockInstances.ts), in Node: what every board
 * cell, ghost, telegraph, trail and squash becomes, and that the shared record layout is the one
 * the C++ renderer's instance buffer already uses.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as Matrix from 'gl-matrix';
import { describe, expect, it } from 'vitest';

import layout from '../shared/blockInstanceLayout.json';
import {
  BLOCK_INSTANCE_FLOATS,
  BLOCK_INSTANCE_STRIDE,
  BOARD_INSTANCE_BUDGET,
  BORDER_INSTANCE_COUNT,
  BlockInstanceBatch,
  appendBoardInstances,
  appendBorderInstances,
  type BlockInstanceEffects,
} from '../src/webgpu/blockInstances.js';
import { createEmptyGameState, type GameState } from '../src/game/gameState.js';
import { boardWorldX, boardWorldY, borderWorldX, borderWorldY } from '../src/webgpu/renderMetrics.js';
import { themes } from '../src/webgpu/themes.js';

const ROOT = join(__dirname, '..');
const theme = themes.imageSampled;

function quietEffects(): BlockInstanceEffects {
  return {
    rotationFlashTimer: 0,
    ghostTrailTimer: 0,
    magnetWorldX: 0,
    magnetWorldY: 0,
    magnetStrength: 0,
    hardDropTrail: { active: false, startRow: 0, endRow: 0, pieceX: 0, blocks: null, colorIdx: 4, timer: 0, duration: 0.35 },
    echoTrails: [],
    squashAndFlash: { blocks: [], x: 0, y: 0, timer: 0, active: false },
  };
}

function boardWith(cells: Array<[row: number, col: number, value: number]>): GameState {
  const state = createEmptyGameState();
  state.activePiece = { blocks: [], x: 0, y: 0, rotation: 0, type: '' };
  for (const [r, c, v] of cells) state.playfield[r]![c] = v;
  return state;
}

function record(batch: BlockInstanceBatch, i: number) {
  const at = i * BLOCK_INSTANCE_FLOATS;
  const d = batch.data;
  return {
    pos: [d[at]!, d[at + 1]!, d[at + 2]!],
    color: [d[at + 3]!, d[at + 4]!, d[at + 5]!, d[at + 6]!],
    scale: [d[at + 7]!, d[at + 8]!],
  };
}

describe('shared instance layout', () => {
  it('is position(3) + colour(4) + scale(2), tightly packed', () => {
    expect(BLOCK_INSTANCE_STRIDE).toBe(36);
    expect(BLOCK_INSTANCE_FLOATS).toBe(9);
    expect(layout.attributes.map((a) => [a.name, a.format, a.offset, a.shaderLocation])).toEqual([
      ['position', 'float32x3', 0, 3],
      ['color', 'float32x4', 12, 4],
      ['scale', 'float32x2', 28, 5],
    ]);
  });

  it("the C++ renderer's BlockInstance is the {position, colour} prefix at the same offsets and locations", () => {
    const header = readFileSync(join(ROOT, 'cpp/src/instance_builder.h'), 'utf8');
    expect(header).toMatch(/struct BlockInstance \{\s*float pos\[3\];\s*float color\[4\];\s*\};/);
    expect(header).toContain('static_assert(sizeof(BlockInstance) == 28');
    const pipelines = readFileSync(join(ROOT, 'cpp/src/gpu/pipelines.cpp'), 'utf8');
    const cppAttrs = [...pipelines.matchAll(/set_attribute\(&instance_attrs\[\d\], wgpu::VertexFormat::(\w+), (\d+), (\d+)\)/g)]
      .map((m) => [m[1]!.toLowerCase(), Number(m[2]), Number(m[3])]);
    const shared = layout.attributes.slice(0, 2).map((a) => [a.format, a.offset, a.shaderLocation]);
    expect(cppAttrs).toEqual(shared);
    expect(layout.attributes[2]!.offset).toBe(28); // the TS extension starts where the C++ record ends
  });

  it('the WGSL vertex stage reads the instance attributes at the shared locations', () => {
    const wgsl = readFileSync(join(ROOT, 'src/webgpu/shaders/wgsl/block/vertex.wgsl'), 'utf8');
    expect(wgsl).toContain('@location(3) instancePos   : vec3<f32>');
    expect(wgsl).toContain('@location(4) instanceColor : vec4<f32>');
    expect(wgsl).toContain('@location(5) instanceScale : vec2<f32>');
    expect(wgsl).not.toContain('modelMatrix');
  });
});

describe('board instances', () => {
  it('one instance per non-empty cell; an empty board is zero instances', () => {
    const batch = new BlockInstanceBatch(BOARD_INSTANCE_BUDGET);
    expect(appendBoardInstances(batch, boardWith([]), theme, quietEffects(), 0, 0)).toBe(0);
    batch.reset();
    expect(appendBoardInstances(batch, boardWith([[19, 0, 1], [19, 1, 2], [18, 0, -3]]), theme, quietEffects(), 0, 0)).toBe(3);
  });

  it('a full board is capped at the per-board budget', () => {
    const cells: Array<[number, number, number]> = [];
    for (let r = 0; r < 20; r++) for (let c = 0; c < 10; c++) cells.push([r, c, 1]);
    const batch = new BlockInstanceBatch(BOARD_INSTANCE_BUDGET * 2);
    expect(appendBoardInstances(batch, boardWith(cells), theme, quietEffects(), 0, 0)).toBe(200);
  });

  it('locked cells sit on the grid in the theme colour; ghosts are translucent', () => {
    const batch = new BlockInstanceBatch(8);
    appendBoardInstances(batch, boardWith([[19, 3, 2], [10, 4, -2]]), theme, quietEffects(), 0, 0);
    const locked = record(batch, 1); // row-major: row 10 comes first
    const ghost = record(batch, 0);
    expect(locked.pos).toEqual([Math.fround(boardWorldX(3)), Math.fround(boardWorldY(19)), 0]);
    expect(locked.color.slice(0, 3)).toEqual(theme[2]!.map(Math.fround));
    expect(locked.color[3]).toBe(1);
    expect(locked.scale).toEqual([1, 1]);
    expect(ghost.color[3]).toBeCloseTo(0.35);
  });

  it('active-piece cells are drawn at the smoothed position, not the logical one', () => {
    const state = boardWith([[5, 4, 6]]);
    state.activePiece = { blocks: [[6]], x: 4, y: 5, rotation: 0, type: 'T' };
    const batch = new BlockInstanceBatch(4);
    appendBoardInstances(batch, state, theme, quietEffects(), 3.5, 4.25);
    expect(record(batch, 0).pos).toEqual([Math.fround(boardWorldX(3.5)), Math.fround(boardWorldY(4.25)), 0]);
  });

  it('applies the split-screen world offset and keeps both boards (the second no longer overwrites the first)', () => {
    const batch = new BlockInstanceBatch(BOARD_INSTANCE_BUDGET * 2);
    appendBoardInstances(batch, boardWith([[19, 0, 1]]), theme, quietEffects(), 0, 0, -20);
    appendBoardInstances(batch, boardWith([[19, 0, 7]]), theme, quietEffects(), 0, 0, 20);
    expect(batch.count).toBe(2);
    expect(record(batch, 0).pos[0]).toBe(Math.fround(boardWorldX(0) - 20));
    expect(record(batch, 1).pos[0]).toBe(Math.fround(boardWorldX(0) + 20));
    expect(record(batch, 1).color.slice(0, 3)).toEqual(theme[7]!.map(Math.fround));
  });

  it('the lock squash reproduces translate(bottom) * scale * translate(back) on every corner', () => {
    const fx = quietEffects();
    fx.squashAndFlash = { blocks: [[1]], x: 2, y: 7, timer: 0.25, active: true };
    const batch = new BlockInstanceBatch(BOARD_INSTANCE_BUDGET);
    appendBoardInstances(batch, boardWith([]), theme, fx, 0, 0);
    const inst = record(batch, 0);

    const sx = 1 + 0.08 * 0.75;
    const sy = 1 - 0.18 * 0.75;
    const model = Matrix.mat4.create();
    Matrix.mat4.translate(model, model, [boardWorldX(2), boardWorldY(7) - 1.1, 0]);
    Matrix.mat4.scale(model, model, [sx, sy, 1]);
    Matrix.mat4.translate(model, model, [0, 1.1, 0]);
    for (const corner of [[-1, -1, -1], [1, 1, 1], [1, -1, 0.5]] as const) {
      const expected = Matrix.vec3.transformMat4(Matrix.vec3.create(), corner, model);
      const got = [corner[0] * inst.scale[0]! + inst.pos[0]!, corner[1] * inst.scale[1]! + inst.pos[1]!, corner[2] + inst.pos[2]!];
      expect(got[0]).toBeCloseTo(expected[0]!, 5);
      expect(got[1]).toBeCloseTo(expected[1]!, 5);
      expect(got[2]).toBeCloseTo(expected[2]!, 5);
    }
    expect(inst.color[3]).toBe(1);
  });

  it('places the magnet at the smoothed active-piece centre', () => {
    const state = boardWith([]);
    state.activePiece = { blocks: [[0, 1, 0], [1, 1, 1]], x: 3, y: 0, rotation: 0, type: 'T' };
    const fx = quietEffects();
    appendBoardInstances(new BlockInstanceBatch(8), state, theme, fx, 3.25, 1.5);
    expect(fx.magnetWorldX).toBeCloseTo(boardWorldX(3.25 + 1.5));
    expect(fx.magnetWorldY).toBeCloseTo(boardWorldY(1.5 + 1));
    expect(fx.magnetStrength).toBe(1);
  });

  it('versus garbage telegraph adds one block per pending row left of the well', () => {
    const state = boardWith([]);
    state.pendingGarbageRows = 3;
    const batch = new BlockInstanceBatch(8);
    expect(appendBoardInstances(batch, state, theme, quietEffects(), 0, 0)).toBe(3);
    expect(record(batch, 0).pos[0]).toBe(Math.fround(boardWorldX(-1)));
    expect(record(batch, 0).color.slice(0, 3).map((v) => +v.toFixed(3))).toEqual([1, 0.1, 0.1]);
  });

  it('a full batch refuses more instances instead of overflowing', () => {
    const batch = new BlockInstanceBatch(1);
    expect(batch.push(0, 0, 0, 1, 1, 1, 1)).toBe(true);
    expect(batch.push(0, 0, 0, 1, 1, 1, 1)).toBe(false);
    expect(batch.count).toBe(1);
    expect(batch.byteLength).toBe(BLOCK_INSTANCE_STRIDE);
  });
});

describe('border instances', () => {
  it('is the 12 x 22 frame around the well, in the border colour', () => {
    const batch = new BlockInstanceBatch(BORDER_INSTANCE_COUNT);
    appendBorderInstances(batch, theme, 0);
    expect(batch.count).toBe(64);
    expect(record(batch, 0).pos).toEqual([Math.fround(borderWorldX(0)), Math.fround(borderWorldY(0)), 0]);
    const last = record(batch, 63);
    expect(last.pos).toEqual([Math.fround(borderWorldX(11)), Math.fround(borderWorldY(21)), 0]);
    expect(last.color).toEqual([...theme.border.slice(0, 3).map(Math.fround), 1]);
  });
});
