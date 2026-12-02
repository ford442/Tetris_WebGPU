import { afterEach, describe, expect, it, vi } from 'vitest';
import Game from '../src/game.js';
import { PieceGenerator } from '../src/game/pieces.js';
import { renderMainScreen } from '../src/webgpu/viewGameEvents.js';
import { renderNextQueue, renderPiece } from '../src/webgpu/viewMaterials.js';
import type { ThemeColors } from '../src/webgpu/themes.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function canvas() {
  const fills: number[][] = [];
  const colors: string[] = [];
  const ctx = {
    canvas: { width: 120, height: 200 },
    clearRect: vi.fn(),
    fillRect: (x: number, y: number, w: number, h: number) => fills.push([x, y, w, h]),
    strokeRect: vi.fn(),
    createLinearGradient: () => ({ addColorStop: (_offset: number, color: string) => colors.push(color) }),
    save: vi.fn(), restore: vi.fn(), beginPath: vi.fn(), rect: vi.fn(),
    clip: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn(),
    fillStyle: '', strokeStyle: '', lineWidth: 1,
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, fills, colors };
}

describe('preview queue', () => {
  it('draws five centered bounding boxes with visible cells and the same palette lookup as hold', () => {
    const generator = new PieceGenerator();
    const queue = ['I', 'O', 'T', 'L', 'Z'].map((type) => generator.createPieceByType(type));
    const theme: ThemeColors = {
      1: [1, 0, 0], 3: [0, 1, 0], 4: [0, 0, 1], 6: [1, 0, 1], 7: [0, 1, 1],
      border: [], backgroundColors: [], materialTheme: 'imageSampled',
    };
    const next = canvas();
    renderNextQueue(next.ctx, queue, theme, 22);
    const blocks = next.fills.slice(1);
    expect(blocks).toHaveLength(20);
    expect(blocks.every(([, , w, h]) => w >= 10 && h >= 10)).toBe(true);
    expect(blocks.slice(0, 4)[0]![2]).toBeGreaterThan(blocks.slice(4)[0]![2]!);
    for (let i = 0; i < 5; i++) {
      const pieceBlocks = blocks.slice(i * 4, i * 4 + 4);
      const left = Math.min(...pieceBlocks.map(([x]) => x!));
      const right = Math.max(...pieceBlocks.map(([x, , w]) => x! + w!));
      expect((left + right) / 2).toBeCloseTo(60);
    }
    const hold = canvas();
    renderPiece(hold.ctx, queue[0]!, theme);
    expect(next.colors[1]).toBe('rgb(153, 0, 0)');
    expect(hold.colors[1]).toBe('rgb(255, 0, 0)');
  });
});

describe('T-spin snapshot to view', () => {
  it('shows and emits only for a live T-spin, and clears on non-T or game over', () => {
    const game = new Game();
    const active = new Set<string>();
    const indicator = {
      classList: {
        add: (name: string) => active.add(name),
        remove: (name: string) => active.delete(name),
      },
    };
    vi.stubGlobal('document', { getElementById: (id: string) => id === 'tspin-indicator' ? indicator : null });
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const emitParticlesRadial = vi.fn();
    const view = {
      visualEffects: { currentLevel: game.level },
      particleSystem: { emitParticlesRadial },
      renderPlayfield_WebGPU: vi.fn(),
      renderPiece: vi.fn(),
      nextPieceContext: canvas().ctx,
      holdPieceContext: canvas().ctx,
      currentTheme: { 1: [1, 0, 0], 2: [1, 0, 0], 3: [1, 0, 0], 4: [1, 0, 0], 5: [1, 0, 0], 6: [1, 0, 0], 7: [1, 0, 0] },
    };
    game.activPiece = new PieceGenerator().createPieceByType('T');
    renderMainScreen(view as never, game.getState());
    expect(active.has('active')).toBe(false);
    expect(emitParticlesRadial).not.toHaveBeenCalled();

    game.isTSpin = 'mini';
    renderMainScreen(view as never, game.getState());
    expect(active.has('active')).toBe(true);
    expect(emitParticlesRadial).toHaveBeenCalledTimes(1);

    game.isTSpin = 'normal';
    renderMainScreen(view as never, game.getState());
    expect(active.has('active')).toBe(true);
    expect(emitParticlesRadial).toHaveBeenCalledTimes(2);

    game.activPiece = new PieceGenerator().createPieceByType('I');
    renderMainScreen(view as never, game.getState());
    expect(active.has('active')).toBe(false);
    expect(emitParticlesRadial).toHaveBeenCalledTimes(2);

    game.activPiece = new PieceGenerator().createPieceByType('T');
    game.gameOver = true;
    renderMainScreen(view as never, game.getState());
    expect(active.has('active')).toBe(false);
    expect(emitParticlesRadial).toHaveBeenCalledTimes(2);
  });
});
