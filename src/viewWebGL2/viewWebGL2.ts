import * as Matrix from 'gl-matrix';
import type { GameState } from '../game/gameState.js';
import { createEmptyGameState } from '../game/gameState.js';
import type { Piece } from '../game/pieces.js';
import type { IView } from '../view/IView.js';
import type { ViewEventHost } from '../view/viewTypes.js';
import { buildPlayfieldInstances } from '../view/playfieldInstances.js';
import { GLBlockRenderer } from './glBlockRenderer.js';
import { GLBloom, computeBloomParams } from './glBloom.js';
import { CanvasSizer, type CanvasSize } from '../view/canvasSizing.js';
import { themes, type ThemeColors, type Themes } from '../webgpu/themes.js';
import {
  BOARD_WORLD_CENTER_X,
  BOARD_WORLD_CENTER_Y,
} from '../webgpu/renderMetrics.js';
import { VisualEffects } from '../webgpu/effects.js';
import { ReactiveVideoBackground, applyReactiveVideoSources } from '../webgpu/reactiveVideo.js';
import {
  renderEndScreen as handleRenderEndScreen,
  renderMainScreen as handleRenderMainScreen,
  renderPauseScreen as handleRenderPauseScreen,
  showFloatingText as handleShowFloatingText,
  onHardDrop as handleHardDrop,
  onHold as handleHold,
  onLineClear as handleLineClear,
  onLock as handleLock,
  onMove as handleMove,
  onRotate as handleRotate,
} from '../webgpu/viewGameEvents.js';
import { renderPiece as renderPieceImpl } from '../webgpu/viewMaterials.js';
import { renderLogger } from '../utils/logger.js';
import { resolveBackingSize } from '../webgpu/renderResolution.js';
import { loadGameSettings } from '../config/gameSettings.js';
import { grantedDesynchronized, webgl2ContextAttributes } from './contextAttributes.js';
import { watchContextLoss } from './contextLoss.js';
import { removeDeviceLostOverlay, showDeviceLostOverlay } from '../view/lostOverlay.js';
import {
  RENDER_CONTEXT_LOST_EVENT,
  RENDER_CONTEXT_RESTORED_EVENT,
  dispatchRenderContextEvent,
} from '../view/renderContext.js';
import type { TSpinResult } from '../game/tSpin.js';

const glMatrix = Matrix;

const noopParticleSystem = {
  emitParticles: () => {},
  emitParticlesRadial: () => {},
  emitLineClearShards: () => {},
  maxParticles: 0,
};

interface GlResources {
  blockRenderer: GLBlockRenderer;
  /** Null when bloom couldn't be set up (blocks still render, just without glow). */
  bloom: GLBloom | null;
  authoredLoaded: boolean;
}

export default class ViewWebGL2 implements IView, ViewEventHost {
  readonly rendererName = 'webgl2' as const;
  fallbackReason?: string;

  element: HTMLElement;
  width: number;
  height: number;
  nextPieceContext: CanvasRenderingContext2D;
  holdPieceContext: CanvasRenderingContext2D;
  canvasWebGPU: HTMLCanvasElement;
  currentTheme: ThemeColors = themes.imageSampled;
  state: GameState = createEmptyGameState();
  /**
   * Versus split-screen state. VersusController writes it on whatever view it was given; this
   * renderer draws board A only, but must carry the field so starting a versus match cannot throw.
   */
  splitScreen: { active: boolean; stateB: GameState | null; previousActivePieceB: Piece | null } = {
    active: false,
    stateB: null,
    previousActivePieceB: null,
  };
  visualEffects: VisualEffects;
  reactiveVideoBackground: ReactiveVideoBackground;
  particleSystem = noopParticleSystem;

  useGlitch = false;
  useReactiveVideo = true;
  useReactiveMusic = false;
  /** On by default, like the WebGPU renderer; the settings UI can turn it off. */
  bloomEnabled = true;
  useWireframe = false;
  authoredBlockTextureLoaded = false;
  lastEffectCounter = -1;
  lastScoreEffectCounter = -1;
  lastScore = -1;

  private gl!: WebGL2RenderingContext;
  private blockRenderer!: GLBlockRenderer;
  /** Null when bloom couldn't be set up (blocks still render, just without glow). */
  private bloom: GLBloom | null = null;
  private sizer: CanvasSizer | null = null;
  private disposed = false;
  private ready = false;
  /** Listeners (context loss) live exactly as long as the view; aborted first thing in dispose(). */
  private readonly lifetime = new AbortController();
  private contextLost = false;
  /** Bumped on every loss, so a rebuild that a later loss overtook knows to throw its result away. */
  private contextEpoch = 0;
  private startTime = performance.now();

  private visualX = 0;
  private visualY = 0;
  private _previousActivePiece: Piece | null = null;
  private _shakeOffsetSmoothed = { x: 0, y: 0 };

  private VIEWMATRIX = glMatrix.mat4.create();
  private PROJMATRIX = glMatrix.mat4.create();
  private vpMatrix = glMatrix.mat4.create();
  private _camEye = glMatrix.vec3.fromValues(0, BOARD_WORLD_CENTER_Y + 2, 75);
  private _camTarget = glMatrix.vec3.fromValues(BOARD_WORLD_CENTER_X, BOARD_WORLD_CENTER_Y, 0);
  private _camUp = glMatrix.vec3.fromValues(0, 1, 0);
  private _lightPos = glMatrix.vec3.fromValues(12, 18, 28);

  private themes = themes;

  constructor(
    element: HTMLElement,
    width: number,
    height: number,
    _rows: number,
    _cols: number,
    nextPieceContext: CanvasRenderingContext2D,
    holdPieceContext: CanvasRenderingContext2D,
  ) {
    this.element = element;
    this.width = width;
    this.height = height;
    this.nextPieceContext = nextPieceContext;
    this.holdPieceContext = holdPieceContext;

    this.visualEffects = new VisualEffects(element, width, height);
    this.reactiveVideoBackground = new ReactiveVideoBackground(element, width, height);

    this.canvasWebGPU = document.createElement('canvas');
    this.canvasWebGPU.id = 'canvaswebgpu';
    this.canvasWebGPU.style.position = 'absolute';
    this.canvasWebGPU.style.top = '0';
    this.canvasWebGPU.style.left = '0';
    this.canvasWebGPU.style.zIndex = '2';
    this.canvasWebGPU.style.pointerEvents = 'none';
    this.canvasWebGPU.width = width;
    this.canvasWebGPU.height = height;

    this.state = createEmptyGameState();

    this.element.appendChild(this.canvasWebGPU);
    this.sizer = new CanvasSizer(this.canvasWebGPU, (size) => this.resize(size));
  }

  /** True from `webglcontextlost` until the rebuild after `webglcontextrestored` has finished. */
  get renderContextLost(): boolean {
    return this.contextLost;
  }

  /**
   * Tear the view down: stop observing the canvas, free the GL objects (losing the context frees
   * everything the block renderer allocated too) and remove the canvas. Idempotent.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.ready = false;
    // First: the deliberate loseContext() below must not look like a real loss (overlay, pause).
    this.lifetime.abort();
    if (this.contextLost) removeDeviceLostOverlay();
    this.sizer?.dispose();
    this.sizer = null;
    this.reactiveVideoBackground?.dispose();
    this.bloom?.dispose();
    this.bloom = null;
    this.gl?.getExtension('WEBGL_lose_context')?.loseContext();
    this.canvasWebGPU.remove();
  }

  static async create(
    element: HTMLElement,
    width: number,
    height: number,
    rows: number,
    cols: number,
    nextPieceContext: CanvasRenderingContext2D,
    holdPieceContext: CanvasRenderingContext2D,
  ): Promise<ViewWebGL2> {
    const view = new ViewWebGL2(element, width, height, rows, cols, nextPieceContext, holdPieceContext);
    await view.init();
    return view;
  }

  private async init(): Promise<void> {
    const attributes = webgl2ContextAttributes();
    const gl = this.canvasWebGPU.getContext('webgl2', attributes);
    if (!gl) {
      throw new Error('WebGL2 is not available in this browser.');
    }
    this.gl = gl;
    renderLogger.info(
      `WebGL2 context: powerPreference=${attributes.powerPreference}, ` +
        `desynchronized=${grantedDesynchronized(gl)}, antialias=${gl.getContextAttributes()?.antialias}`,
    );
    // Before the first await: a loss during the (asynchronous) texture load must still be seen.
    watchContextLoss(
      this.canvasWebGPU,
      { onLost: () => this.handleContextLost(), onRestored: () => void this.handleContextRestored() },
      this.lifetime.signal,
    );
    this.adoptGlResources(await this.createGlResources(gl));
    this.updateProjection();
    // A loss while loading leaves `ready` false: the restore handler rebuilds and flips it.
    this.ready = !this.contextLost;
    renderLogger.info('WebGL2 fallback renderer initialized');
  }

  /** Everything built from the GL context: all of it is invalid after a context loss. */
  private async createGlResources(gl: WebGL2RenderingContext): Promise<GlResources> {
    const blockRenderer = new GLBlockRenderer(gl);
    const authoredLoaded = await blockRenderer.init(import.meta.url);
    let bloom: GLBloom | null = null;
    try {
      const candidate = new GLBloom(gl);
      candidate.init();
      bloom = candidate;
    } catch (err) {
      renderLogger.warn('[WebGL2] bloom unavailable; rendering without it:', err);
    }
    return { blockRenderer, bloom, authoredLoaded };
  }

  /** Replaces the resources without deleting the old ones: after a loss their handles are already gone. */
  private adoptGlResources(resources: GlResources): void {
    this.blockRenderer = resources.blockRenderer;
    this.bloom = resources.bloom;
    this.authoredBlockTextureLoaded = resources.authoredLoaded;
  }

  private handleContextLost(): void {
    if (this.disposed) return;
    this.contextLost = true;
    this.ready = false;
    this.contextEpoch++;
    renderLogger.warn('[WebGL2] context lost; waiting for the browser to restore it');
    showDeviceLostOverlay(this.element, 'Graphics context lost — waiting for the browser to restore it…');
    dispatchRenderContextEvent(RENDER_CONTEXT_LOST_EVENT);
  }

  private async handleContextRestored(): Promise<void> {
    if (this.disposed || !this.contextLost) return;
    const epoch = this.contextEpoch;
    showDeviceLostOverlay(this.element, 'Restoring graphics…');
    try {
      const resources = await this.createGlResources(this.gl);
      // Lost again (or disposed) while rebuilding: that event owns the state now, and these
      // resources belong to a context that is gone.
      if (this.disposed || epoch !== this.contextEpoch) return;
      this.adoptGlResources(resources);
      this.updateProjection();
      this.contextLost = false;
      this.ready = true;
      removeDeviceLostOverlay();
      renderLogger.info('[WebGL2] context restored; renderer rebuilt');
      dispatchRenderContextEvent(RENDER_CONTEXT_RESTORED_EVENT);
    } catch (err) {
      if (this.disposed || epoch !== this.contextEpoch) return;
      renderLogger.error('[WebGL2] could not rebuild after context restore:', err);
      showDeviceLostOverlay(this.element, 'Graphics could not be restored — reload the page to continue.');
    }
  }

  resize(size: CanvasSize | undefined = this.sizer?.current()): void {
    this.width = size?.cssWidth ?? window.innerWidth;
    this.height = size?.cssHeight ?? window.innerHeight;
    // Same render-resolution policy as the WebGPU path (DPR ceiling, pixel budget, texture limit).
    const backing = resolveBackingSize({
      cssWidth: this.width,
      cssHeight: this.height,
      devicePixelRatio: size?.devicePixelRatio ?? (window.devicePixelRatio || 1),
      renderScale: 1,
      quality: loadGameSettings().quality,
      maxTextureDimension: this.gl?.getParameter(this.gl.MAX_TEXTURE_SIZE) as number | undefined,
      devicePixelSize: size?.devicePixelSize,
    });
    this.canvasWebGPU.width = backing.width;
    this.canvasWebGPU.height = backing.height;
    this.canvasWebGPU.style.width = `${this.width}px`;
    this.canvasWebGPU.style.height = `${this.height}px`;
    this.visualEffects.updateVideoPosition(this.width, this.height);
    this.updateProjection();
  }

  private updateProjection(): void {
    if (!this.gl) return;
    this.gl.viewport(0, 0, this.canvasWebGPU.width, this.canvasWebGPU.height);
    glMatrix.mat4.perspective(
      this.PROJMATRIX,
      (42 * Math.PI) / 180,
      this.canvasWebGPU.width / this.canvasWebGPU.height,
      1,
      150,
    );
  }

  setTheme(themeName: keyof Themes): void {
    this.currentTheme = this.themes[themeName];
    this.visualEffects.currentLevel = 0;
    if (this.useReactiveVideo && this.currentTheme.levelVideos) {
      applyReactiveVideoSources(this.reactiveVideoBackground, this.currentTheme.levelVideos, 0, true);
    }
    this.setMaterialTheme(themeName);
  }

  setMaterialTheme(_themeName?: string, _pieceType = 1): void {
    this.currentTheme = themes.imageSampled;
    renderLogger.info('[WebGL2] imageSampled material (block.png)');
  }

  setPremiumVisualsPreset(options: Record<string, unknown> = {}): void {
    if (typeof options.reactiveVideo === 'boolean') {
      this.useReactiveVideo = options.reactiveVideo;
      if (this.useReactiveVideo && this.currentTheme?.levelVideos) {
        applyReactiveVideoSources(
          this.reactiveVideoBackground,
          this.currentTheme.levelVideos,
          this.state?.level ?? 0,
          true,
        );
      }
    }
  }

  initReactiveMusic(): void {
    this.useReactiveMusic = false;
  }

  toggleGlitch(): void {
    this.useGlitch = !this.useGlitch;
  }

  toggleBloom(enabled?: boolean): void {
    this.bloomEnabled = enabled ?? !this.bloomEnabled;
  }

  setWireframe(_enabled: boolean): void {}

  renderPiece(ctx: CanvasRenderingContext2D, piece: Piece | null, blockSize = 20): void {
    renderPieceImpl(ctx, piece, this.currentTheme, blockSize);
  }

  showFloatingText(text: string, subText = ''): void {
    handleShowFloatingText(this, text, subText);
  }

  renderMainScreen(state: GameState): void {
    handleRenderMainScreen(this, state);
  }

  /** No-op for WebGL2 — playfield instances are built during render(). */

  renderEndScreen(state: GameState): void {
    handleRenderEndScreen(this, state);
  }

  renderPauseScreen(): void {
    handleRenderPauseScreen(this);
  }

  onLineClear(lines: number[], tSpin: 'none' | 'mini' | 'normal' = 'none', combo = 0, backToBack = false, isAllClear = false): void {
    handleLineClear(this, lines, tSpin, combo, backToBack, isAllClear);
  }

  onLock(isTSpin: TSpinResult = 'none'): void {
    handleLock(this, isTSpin);
  }

  onHardDrop(x: number, ghostY: number, dropDist: number, colorIdx: number): void {
    handleHardDrop(this, x, ghostY, dropDist, colorIdx);
  }

  onMove(x: number, y: number): void {
    handleMove(this, x, y);
  }

  onRotate(): void {
    handleRotate(this);
  }

  onHold(): void {
    handleHold(this);
  }

  triggerNeonBloomFlashEffects(intensity: number): void {
    this.visualEffects.triggerNeonBloomFlash(intensity);
  }

  render(dt: number): void {
    if (!this.ready || !this.gl) return;

    const clampedDt = Math.min(dt, 0.1);
    this.updatePieceInterpolation(clampedDt);
    this.visualEffects.updateEffects(clampedDt);

    const time = (performance.now() - this.startTime) / 1000;
    this.updateCamera(clampedDt, time);

    const gl = this.gl;
    const useBloom = this.bloomEnabled && this.bloom !== null;
    if (useBloom) {
      try {
        this.bloom!.beginScene(this.canvasWebGPU.width, this.canvasWebGPU.height);
      } catch (err) {
        // Target allocation failed (e.g. out of memory): drop bloom, keep playing.
        renderLogger.warn('[WebGL2] bloom targets failed; disabling bloom:', err);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        this.bloom = null;
        return;
      }
    }
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    const instances = buildPlayfieldInstances(
      this.state,
      this.currentTheme,
      this.visualX,
      this.visualY,
    );

    const textureMix = this.authoredBlockTextureLoaded ? 0.94 : 0.55;

    this.blockRenderer.draw(
      this.vpMatrix as unknown as Float32Array,
      [this._camEye[0], this._camEye[1], this._camEye[2]],
      [this._lightPos[0], this._lightPos[1], this._lightPos[2]],
      textureMix,
      0,
      instances,
    );

    if (useBloom) {
      this.bloom!.endSceneAndComposite(
        computeBloomParams(this.visualEffects.neonBloomIntensity),
        this.canvasWebGPU.width,
        this.canvasWebGPU.height,
      );
    }
  }

  private updatePieceInterpolation(clampedDt: number): void {
    if (this.state?.activePiece) {
      const targetX = this.state.activePiece.x;
      const targetY = this.state.activePiece.y;
      if (this._previousActivePiece !== this.state.activePiece) {
        this.visualX = targetX;
        this.visualY = targetY;
        this._previousActivePiece = this.state.activePiece;
      } else {
        const expDecay = 1.0 / (1.0 + clampedDt * 25.0);
        this.visualX = targetX + (this.visualX - targetX) * expDecay;
        this.visualY = targetY + (this.visualY - targetY) * expDecay;
      }
    } else {
      this._previousActivePiece = null;
    }
  }

  private updateCamera(clampedDt: number, time: number): void {
    let camX = Math.sin(time * 0.2) * 0.5;
    let camY = BOARD_WORLD_CENTER_Y + Math.cos(time * 0.3) * 0.25 + 2.0;
    const shake = this.visualEffects.getShakeOffset();
    const shakeDecay = 1.0 / (1.0 + clampedDt * 10.0);
    this._shakeOffsetSmoothed.x = shake.x + (this._shakeOffsetSmoothed.x - shake.x) * shakeDecay;
    this._shakeOffsetSmoothed.y = shake.y + (this._shakeOffsetSmoothed.y - shake.y) * shakeDecay;
    camX += this._shakeOffsetSmoothed.x;
    camY += this._shakeOffsetSmoothed.y;

    this._camEye[0] = camX;
    this._camEye[1] = camY;
    this._camEye[2] = 75;

    glMatrix.mat4.lookAt(this.VIEWMATRIX, this._camEye, this._camTarget, this._camUp);
    glMatrix.mat4.multiply(this.vpMatrix, this.PROJMATRIX, this.VIEWMATRIX);
  }
}
