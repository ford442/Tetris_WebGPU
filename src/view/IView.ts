import type { GameSettings } from '../config/gameSettings.js';
import type { GameState } from '../game/gameState.js';
import type { TSpinResult } from '../game/tSpin.js';
import type { Piece } from '../game/pieces.js';
import type { VisualEffects } from '../webgpu/effects.js';
import type { ThemeColors, Themes } from '../webgpu/themes.js';
import type { ParticleSystemLike } from './viewTypes.js';

/** Shared surface area used by Controller and index.ts for any renderer backend. */
export interface IView {
  state: GameState | null;
  rendererName: 'webgpu' | 'webgl2' | 'webgpu-cpp';
  /** Set when WebGL2 was chosen automatically because WebGPU had no adapter. */
  fallbackReason?: string;
  canvasWebGPU: HTMLCanvasElement;
  currentTheme: ThemeColors;
  visualEffects?: VisualEffects;
  particleSystem?: ParticleSystemLike;
  useGlitch?: boolean;
  useReactiveVideo?: boolean;
  useReactiveMusic?: boolean;
  bloomEnabled?: boolean;
  useWireframe?: boolean;

  /**
   * The renderer has lost its GPU context (WebGL2 `webglcontextlost`) and has not finished rebuilding.
   * Controllers refuse to resume or start a match while it is set. Absent = the renderer cannot lose one
   * this way (WebGPU recovers a lost device in place, behind its own overlay).
   */
  readonly renderContextLost?: boolean;

  render(dt: number): void;
  /** Release the renderer: listeners, GPU resources/device, and the DOM it added. Idempotent. */
  dispose?(): void;
  renderMainScreen(state: GameState): void;
  renderDualScreen?(state1: GameState, state2: GameState, offset1: [number, number], offset2: [number, number], ghostY1?: number, ghostY2?: number): void;
  renderEndScreen(state: GameState): void;
  renderPauseScreen(): void;
  renderPiece(ctx: CanvasRenderingContext2D, piece: Piece | null, blockSize?: number): void;
  showFloatingText(text: string, subText?: string): void;

  setTheme(themeName: keyof Themes): void;
  setMaterialTheme?(themeName: string, pieceType?: number): void;
  setPremiumVisualsPreset?(options?: Record<string, unknown>): void;
  applyGameSettings?(settings: GameSettings): void;
  initReactiveMusic?(audioContext: AudioContext, masterGain: GainNode): void;

  toggleGlitch?(): void;
  toggleBloom?(enabled?: boolean): void;
  setWireframe?(enabled: boolean): void;
  /**
   * Dev material inspector: 0 = final frame, 1 = albedo, 2 = metal mask,
   * 3 = glass mask, 4 = roughness, 5 = shading normals (MaterialDebugView).
   * Implemented by renderers that consume the authored material maps.
   */
  setMaterialDebugView?(mode: number): void;

  onLineClear?(
    lines: number[],
    tSpin?: TSpinResult,
    combo?: number,
    backToBack?: boolean,
    isAllClear?: boolean,
  ): void;
  onLock?(isTSpin?: TSpinResult, blocks?: number[][], x?: number, y?: number): void;
  onHardDrop?(x: number, ghostY: number, dropDist: number, colorIdx: number, blocks?: number[][]): void;
  onMove?(x: number, y: number): void;
  onRotate?(): void;
  onHold?(): void;
  triggerNeonBloomFlashEffects?(intensity: number): void;
  triggerBackgroundResonance?(intensity: number, durationMs?: number): void;

  /** Premium / reactive hooks (WebGPU primary; optional on fallbacks). */
  onLineClearReactive?(
    linesCleared: number,
    combo: number,
    isTSpin: TSpinResult | boolean,
    isAllClear: boolean,
  ): void;
  onLevelUpReactive?(newLevel: number): void;
  onTSpinReactive?(type?: TSpinResult): void;
  onPerfectClearReactive?(): void;
  onGameOverReactive?(): void;

  /** GPU line-clear path (WebGPU only). */
  gpuLineClearReady?: boolean;
  detectLinesGpu?(playfield: Int8Array): Promise<number[]>;
  syncBoardToGPU?(playfield: Int8Array): void;
}
