/**
 * Render Loop Core Logic
 * Extracted from viewWebGPU.ts for modularity
 * Handles: frame updates, uniform management, particle updates, and render pass execution
 */

import { uploadPendingParticles } from './particles/upload.js';
import { isExtremeCamera } from '../dev/extremeCamera.js';
import * as Matrix from "gl-matrix";
import { updateFrameUniforms, uploadFrameUniforms } from './viewUniforms.js';
import { postProcessUniforms } from './postProcessUniforms.js';
import { lineClearAnimator } from '../effects/lineClearAnimation.js';
import { BOARD_WORLD_CENTER_Y } from './renderMetrics.js';
import { SPLIT_BOARD_OFFSETS } from '../versus/splitScreen.js';
import type { WebGPUViewHost } from '../view/viewTypes.js';
import type { FrameUniforms } from './viewUniforms.js';
import type { Piece } from '../game/pieces.js';
import {
  tickAdaptiveQuality,
} from './adaptiveQuality.js';
import { baselineBloomThreshold } from './gpuChores/autoBloom.js';
import { governorFactor, tickResolutionGovernor } from './renderResolution.js';

const glMatrix = Matrix;

/**
 * Execute the main render pass for a single frame
 * @param view - The View instance containing all GPU state
 * @param dt - Delta time in seconds
 */
export function executeRenderLoop(view: WebGPUViewHost, dt: number) {
  if (!view.device) return;

  const wallStart = performance.now();

  // Safety cap dt to prevent massive jumps on lag spikes
  const clampedDt = Math.min(dt, 0.1);

  // Neon Bricklayer explicitly routed hardDropBoost via effectFlag
  const state = view.state;
  if (state && state.effectFlag && state.effectCounter !== view.lastEffectCounter) {
    view.lastEffectCounter = state.effectCounter; // consume boost pulse here only

    if (state.effectEvent === 'hardDrop') {
      view._hardDropBoostTimer = 1.0;

      if (typeof view.setFresnelBoost === 'function') {
        view.setFresnelBoost(1.0);
      }
    }

    // NEW: Trigger Neon Burst on hard drops
    if (view.neonBurstUniform && (state.neonBurstFlag || state.effectEvent === 'hardDrop')) {
      view.neonBurstUniform[0] = 1.0;
    }
  }

  if (view.state && view.state.neonHyperInversionFlag) {
    view.state.neonHyperInversionFlag = false;
    view._neonHyperInversionTimer = 1.0;
  }

  if (view._neonHyperInversionTimer && view._neonHyperInversionTimer > 0) {
    view._neonHyperInversionTimer *= Math.exp(-dt * 5.0);
    if (view._neonHyperInversionTimer < 0.01) {
      view._neonHyperInversionTimer = 0.0;
    }
  }

  // Decay the neon burst (3x speed decay)
  const neonBurst = view.neonBurstUniform;
  if (neonBurst && neonBurst[0]! > 0) {
    neonBurst[0] = neonBurst[0]! * Math.exp(-dt * 10.0);
    if (neonBurst[0] < 0.01) {
      neonBurst[0] = 0.0;
    }
  }

  if (view._hardDropBoostTimer > 0) {
    view._hardDropBoostTimer *= Math.exp(-dt * 10.0);
    if (view._hardDropBoostTimer < 0.01) {
      view._hardDropBoostTimer = 0.0;
    }
  }

  // Smooth Piece Interpolation (Exponential Decay Lerp)
  updatePieceInterpolation(view, clampedDt);

  view.visualEffects.updateEffects(clampedDt);
  lineClearAnimator.update(clampedDt);
  const time = (performance.now() - view.startTime) / 1000.0;

  // Update camera and uniforms
  updateCameraAndUniforms(view, dt, time, clampedDt);

  // Block instances for this frame (all boards). Built before the uniform upload because the
  // builder also places the magnet centre the block fragment uniforms carry.
  buildBoardInstances(view);

  // Particle upload
  uploadParticles(view);

  // CPU-side uniform values for the frame (compute, scene, background, block fragment). Nothing is
  // uploaded until uploadFrameUniforms() below, after every writer has run.
  const result = updateFrameUniforms(view, dt, time);
  const commandEncoder = result.commandEncoder;
  const passTimers = view.passTimers;
  
  // Execute compute pass if particles are active
  const ps = view.particleSystem;
  if (ps.metrics) ps.metrics.beginDispatch();
  if (result.hasActiveParticles) {
    const computePass = commandEncoder.beginComputePass({
      label: 'particle compute',
      timestampWrites: passTimers?.passWrites('particleCompute'),
    });
    computePass.setPipeline(view.particleComputePipeline);
    computePass.setBindGroup(0, view.particleComputeBindGroup);
    computePass.dispatchWorkgroups(Math.ceil(ps.maxParticles / 64));
    computePass.end();
    if (ps.metrics) ps.metrics.endDispatch(true, ps.pendingUploadCount);
  } else if (ps.metrics) {
    ps.metrics.endDispatch(false, ps.pendingUploadCount);
  }

  // GPU line-clear + dissolve: compute writes the per-cell fade buffer the block
  // fragment shader samples. Self-gated; only runs during the ~300ms post-clear window.
  view.dispatchLineClearAndDissolve?.(commandEncoder, clampedDt, passTimers ?? undefined);

  // Game-state-driven members (column heights, audio bands) and the post-process block.
  updateRenderUniforms(view, time, result);

  // Refresh the material members (metallic .. dispersion, textureMix, glass params).
  view.updateMaterialUniforms?.();

  // ONE upload per uniform block, now that every CPU writer has run. Members are written by name,
  // so no writer can clobber another's bytes and the order above no longer matters for correctness.
  uploadFrameUniforms(view);

  // Execute render passes
  executeRenderPasses(view, commandEncoder, result, passTimers ?? undefined);

  passTimers?.encodeResolve(commandEncoder);
  view.device.queue.submit([commandEncoder.finish()]);
  void passTimers?.afterSubmit();

  // Kick the luma chore's non-blocking readback for the scan encoded above.
  // Returns immediately; the stats land a frame or two later and are consumed
  // by the auto-bloom controller in updatePostProcessUniforms.
  view.gpuChores?.afterSubmit();
  view.frameCapture?.afterSubmit();

  const wallMs = performance.now() - wallStart;
  const timerSnap = passTimers?.snapshot();
  const gpuFrameMs = timerSnap && timerSnap.frameMs > 0 ? timerSnap.frameMs : wallMs;

  updateAdaptiveQuality(view, gpuFrameMs);
  updatePerfOverlay(view, gpuFrameMs, timerSnap ?? null);
}

/** Fill the board pass's instance list: one board, or both in local versus. */
function buildBoardInstances(view: WebGPUViewHost) {
  const pass = view.boardPass;
  if (!pass) return;
  pass.beginFrame();
  const state = view.state;
  if (!state) return;
  const stateB = view.splitScreen?.active ? view.splitScreen.stateB : null;
  if (!stateB) {
    pass.addBoard(state, view.currentTheme, view.visualEffects, view.visualX, view.visualY);
    return;
  }
  pass.addBoard(state, view.currentTheme, view.visualEffects, view.visualX, view.visualY, SPLIT_BOARD_OFFSETS.left);
  pass.addBoard(stateB, view.currentTheme, view.visualEffects, view.visualX2 ?? 0, view.visualY2 ?? 0, SPLIT_BOARD_OFFSETS.right);
}

/**
 * Update piece visual interpolation for smooth movement
 */
function updatePieceInterpolation(view: WebGPUViewHost, clampedDt: number) {
  const smooth = (
    targetX: number,
    targetY: number,
    currentX: number,
    currentY: number,
    prevPiece: Piece | null,
    activePiece: Piece | null,
  ): { x: number; y: number; prev: Piece | null } => {
    if (!activePiece) return { x: currentX, y: currentY, prev: null };
    if (prevPiece !== activePiece) {
      return { x: targetX, y: targetY, prev: activePiece };
    }
    const smoothingFactor = 25.0;
    const expDecayPiece = 1.0 / (1.0 + clampedDt * smoothingFactor);
    return {
      x: targetX + (currentX - targetX) * expDecayPiece,
      y: targetY + (currentY - targetY) * expDecayPiece,
      prev: activePiece,
    };
  };

  if (view.state?.activePiece) {
    const r = smooth(
      view.state.activePiece.x,
      view.state.activePiece.y,
      view.visualX,
      view.visualY,
      view._previousActivePiece,
      view.state.activePiece,
    );

    view.visualX = r.x;
    view.visualY = r.y;
    view._previousActivePiece = r.prev;

    // Trigger Neon Echo Trails
    if (view.visualEffects && view.state.activePiece) {
      if (view._lastEchoTrailX === undefined) view._lastEchoTrailX = view.state.activePiece.x;
      if (view._lastEchoTrailY === undefined) view._lastEchoTrailY = view.state.activePiece.y;
      if (view._lastEchoTrailTime === undefined) view._lastEchoTrailTime = 0;

      const dx = Math.abs(view.state.activePiece.x - view._lastEchoTrailX);
      const dy = Math.abs(view.state.activePiece.y - view._lastEchoTrailY);
      const isSoftDropping = view.visualEffects.softDropActive;
      const moved = dx >= 0.5 || dy >= 0.5;

      if (moved && (isSoftDropping || dx > 0.1)) {
        view._lastEchoTrailTime += clampedDt;
        if (view._lastEchoTrailTime > 0.05) { // Limit trail emission rate
          const combo = view.state.runStats?.peakCombo || 0;
          const distanceBoost = Math.min(dy * 0.1, 1.0);
          const intensity = 0.5 + (isSoftDropping ? 0.3 : 0.0) + (combo * 0.05) + distanceBoost;

          let colorIdx = 4;
          if (view.state.activePiece.blocks && view.state.activePiece.blocks.length > 0) {
              const row = view.state.activePiece.blocks.find(r => r.some(c => c > 0));
              if (row) {
                  const val = row.find(c => c > 0);
                  if (val) colorIdx = val;
              }
          }

          view.visualEffects.addEchoTrail(
            view._lastEchoTrailX,
            view._lastEchoTrailY,
            view.state.activePiece.blocks.map(row => [...row]),
            colorIdx,
            intensity
          );

          view._lastEchoTrailX = view.state.activePiece.x;
          view._lastEchoTrailY = view.state.activePiece.y;
          view._lastEchoTrailTime = 0;
        }
      } else if (!moved) {
        view._lastEchoTrailX = view.state.activePiece.x;
        view._lastEchoTrailY = view.state.activePiece.y;
      }
    }  } else {
    view._previousActivePiece = null;
  }

  const stateB = view.splitScreen?.active ? view.splitScreen.stateB : null;
  if (stateB?.activePiece) {
    const r2 = smooth(
      stateB.activePiece.x,
      stateB.activePiece.y,
      view.visualX2 ?? 0,
      view.visualY2 ?? 0,
      view.splitScreen.previousActivePieceB,
      stateB.activePiece,
    );
    view.visualX2 = r2.x;
    view.visualY2 = r2.y;
    view.splitScreen.previousActivePieceB = r2.prev;
  } else if (view.splitScreen) {
    view.splitScreen.previousActivePieceB = null;
  }
}

/**
 * Update camera position and view matrix with shake
 */
function updateCameraAndUniforms(view: WebGPUViewHost, _dt: number, time: number, clampedDt: number) {
  // Camera updates - Ethereal Floating Panel View
  let camX = 0.0 + Math.sin(time * 0.2) * 0.5;
  let camY = BOARD_WORLD_CENTER_Y + Math.cos(time * 0.3) * 0.25 + 2.0; // Slight downward tilt (+2.0 Y offset)

  // Dev/QA: force extreme oblique camera for transparency + mask debugging.
  // Toggle: 'M' (cached; see src/dev/extremeCamera.ts — no storage read per frame).
  if (isExtremeCamera()) {
    camX = 7.0 + Math.sin(time * 0.15) * 0.25; // shift camera to the side
    camY = BOARD_WORLD_CENTER_Y + 0.7 + Math.cos(time * 0.12) * 0.15; // flatter angle
  }
  const shake = view.visualEffects.getShakeOffset();

  // Smooth Camera Shake Interpolation using exponential decay
  const shakeDecay = 1.0 / (1.0 + clampedDt * 10.0);
  view._shakeOffsetSmoothed.x = shake.x + (view._shakeOffsetSmoothed.x - shake.x) * shakeDecay;
  view._shakeOffsetSmoothed.y = shake.y + (view._shakeOffsetSmoothed.y - shake.y) * shakeDecay;

  camX += view._shakeOffsetSmoothed.x;
  camY += view._shakeOffsetSmoothed.y;

  // Add subtle wobble from soft drop pressure
  if (view.visualEffects.softDropPressure > 0) {
    const pressure = view.visualEffects.softDropPressure;
    camX += Math.cos(time * 25.0) * pressure * 0.15;
    camY += Math.sin(time * 30.0) * pressure * 0.15;
  }

  view._camEye[0] = camX; 
  view._camEye[1] = camY; 

  // NEON BRICKLAYER: Dynamic Camera Zoom on Hard Drop Impact
  const zoomBoost = (view._hardDropBoostTimer || 0.0) * 3.0;
  view._camEye[2] = (view.splitScreen?.active ? 98.0 : 75.0) - zoomBoost;
  
  const angle = (Math.random() - 0.5) * 0.05 * view.visualEffects.shakeIntensity;
  view._camUp[0] = Math.sin(angle);
  view._camUp[1] = Math.cos(angle);
  view._camUp[2] = 0.0;

  glMatrix.mat4.lookAt(view.VIEWMATRIX, view._camEye, view._camTarget, view._camUp);
  glMatrix.mat4.multiply(view.vpMatrix, view.PROJMATRIX, view.VIEWMATRIX);
  view.fragmentUniforms.views.eyePosition.set(view._camEye);
}

/**
 * Upload pending particle data to GPU
 */
function uploadParticles(view: WebGPUViewHost) {
  if (view.particleSystem.pendingUploadCount > 0) {
    uploadPendingParticles(view.device.queue, view.particleStorageBuffer, view.particleSystem);
    view.particleSystem.clearPending();
  }
}

/**
 * Update per-frame GPU uniforms for rendering
 */
function updateRenderUniforms(view: WebGPUViewHost, time: number, result: FrameUniforms) {
  // The particle/scene, background and fragment blocks are written once, by name, in
  // viewUniforms.updateFrameUniforms (they used to be written here too, last write winning).

  if (view.reactiveVideoBackground?.isSeaCreatureLevel) {
    view.jellyfishSystem.update(result.dt, result.time);
  }

  // Post-process uniforms (+ the game-state members of the block fragment uniforms)
  updatePostProcessUniforms(view, time);
}

/**
 * Update post-process shader uniforms
 */
function updatePostProcessUniforms(view: WebGPUViewHost, time: number) {
  view._postProcessParams.time = time;
  view._postProcessParams.useGlitch = Math.max(view.useGlitch ? 1.0 : 0.0, view.visualEffects.glitchIntensity);
  const shockwaveActive = view.useShockwave !== false;
  view._postProcessParams.shockwaveCenter[0] = view.visualEffects.shockwaveCenter[0]!;
  view._postProcessParams.shockwaveCenter[1] = view.visualEffects.shockwaveCenter[1]!;
  view._postProcessParams.shockwaveTime = shockwaveActive ? view.visualEffects.shockwaveTimer : 0;
  view._postProcessParams.holdWarp = view.visualEffects.holdWarpTimer;
  view._postProcessParams.blackHoleTime = view.visualEffects.blackHoleTime;
  if (view._postProcessParams.blackHoleCenter) {
    if (view.visualEffects.blackHoleCenter && view.visualEffects.blackHoleCenter.length >= 2) {
      view._postProcessParams.blackHoleCenter[0] = view.visualEffects.blackHoleCenter[0]!;
      view._postProcessParams.blackHoleCenter[1] = view.visualEffects.blackHoleCenter[1]!;
    } else {
      view._postProcessParams.blackHoleCenter[0] = 0.5;
      view._postProcessParams.blackHoleCenter[1] = 0.5;
    }
  }
  
  const currentShockwaveParams = view.visualEffects.getShockwaveParams();
  view._postProcessParams.shockwaveParams[0] = currentShockwaveParams[0]!;
  view._postProcessParams.shockwaveParams[1] = currentShockwaveParams[1]!;
  view._postProcessParams.shockwaveParams[2] = currentShockwaveParams[2]!;
  view._postProcessParams.shockwaveParams[3] = currentShockwaveParams[3]!;
  
  view._postProcessParams.level = view.visualEffects.currentLevel;
  view._postProcessParams.warpSurge = view.visualEffects.warpSurge;
  view._postProcessParams.enableFXAA = view.useFXAA !== false ? 1.0 : 0.0;
  
  // Update Bloom System: dynamic neon flash intensity, plus the measured
  // threshold when the luma chore has numbers. With no chore, no stats yet, or
  // the kill switch on, `AutoBloomController` returns the static tuning and the
  // additive flash unscaled — byte for byte the old behavior.
  if (view.bloomSystem) {
    const flash = Math.max(view.visualEffects.neonBloomIntensity || 0, 0);
    if (view.autoBloom) {
      const auto = view.autoBloom.update(
        view.gpuChores?.stats,
        { baselineThreshold: baselineBloomThreshold(view.hdrPlayfield), baselineKnee: 0.1 },
        view.bloomIntensity,
        flash,
      );
      view.bloomSystem.setParameters({
        intensity: auto.intensity,
        threshold: auto.threshold,
        knee: auto.knee,
      });
    } else {
      view.bloomSystem.setParameters({ intensity: view.bloomIntensity + flash });
    }
  }

  const inShaderBloom = view.bloomEnabled && !view.useMultiPassBloom;
  view._postProcessParams.enableBloom = inShaderBloom ? 1.0 : 0.0;
  view._postProcessParams.enableFilmGrain = view.useFilmGrain !== false ? 1.0 : 0.0;
  view._postProcessParams.enableCRT = view.useCRT ? 1.0 : 0.0;
  view._postProcessParams.bloomIntensity = view.bloomIntensity + view.visualEffects.neonBloomIntensity;
  view._postProcessParams.bloomThreshold = 0.35;
  view._postProcessParams.materialAwareBloom = 1.0;
  view._postProcessParams.screenResolution[0] = view.canvasWebGPU.width;
  view._postProcessParams.screenResolution[1] = view.canvasWebGPU.height;
  view._postProcessParams.aberrationPulse = view.visualEffects.hardDropAberrationPulse || 0;

  // NEW: explicitly driven shockwave boost uniform mapping for Neon Bricklayer implementation
  view._postProcessParams.hardDropBoost = view._hardDropBoostTimer || 0.0;

  view._postProcessParams.neonBurst = view.neonBurstUniform ? view.neonBurstUniform[0] : 0.0;
  view._postProcessParams.neonHyperInversionTime = view._neonHyperInversionTimer || 0.0;
  view._postProcessParams.saturationBoost = view.visualEffects.saturationBoost || 0.0;
  view._postProcessParams.chromaticIntensity = view.visualEffects.baseChromaticIntensity || 0.0;

  // Add continuous soft drop pressure to chromatic intensity
  if (view.visualEffects.softDropActive || view.visualEffects.softDropPressure > 0) {
    view._postProcessParams.chromaticIntensity += view.visualEffects.softDropPressure * 0.4;
  }

  // Compute board height fill ratio (0-1) for contracting danger vignette.
  // Uses highest occupied row (top = low index). No allocations in hot path.
  let dangerLevel = 0.0;
  const pf = view.state && view.state.playfield;
  if (pf && pf.length === 20) {
    let minRow = 20;
    for (let r = 0; r < 20; r++) {
      const row = pf[r]!;
      for (let c = 0; c < 10; c++) {
        if (row[c] !== 0) {
          if (r < minRow) minRow = r;
          break;
        }
      }
    }
    dangerLevel = (minRow < 20) ? (20 - minRow) / 20.0 : 0.0;
  }
  view._postProcessParams.dangerLevel = dangerLevel;

  // Game over kaleidoscope time (2s spin on final board in post-process kaleido UV)
  view._postProcessParams.gameOverKaleidoTime = view.visualEffects.gameOverKaleidoTimer || 0;

  // Line clear laser uniforms
  const laserY = view._postProcessParams.lineClearLaserY ?? [0, 0, 0, 0];
  laserY[0] = view.visualEffects.lineClearLaserY[0]!;
  laserY[1] = view.visualEffects.lineClearLaserY[1]!;
  laserY[2] = view.visualEffects.lineClearLaserY[2]!;
  laserY[3] = view.visualEffects.lineClearLaserY[3]!;
  view._postProcessParams.lineClearLaserY = laserY as [number, number, number, number];
  view._postProcessParams.lineClearLaserIntensity = view.visualEffects.lineClearLaserIntensity || 0;

  // Column heights (topmost row index per column, 0=top of board) for the depth-based soft shadows
  // in the block shader. `columnHeights` is an array<vec4f, 3>: its 12 floats are indexed by column,
  // so the view is indexed the same way (the layout detail lives in the WGSL, not here).
  // Reuses the pf already scanned above for dangerLevel.
  if (pf && pf.length === 20) {
    const columnHeights = view.fragmentUniforms.views.columnHeights;
    for (let c = 0; c < 10; c++) {
      let top = 20.0;
      for (let r = 0; r < 20; r++) {
        if (pf[r]![c] !== 0) {
          top = r;
          break;
        }
      }
      columnHeights[c] = top;
    }
  }

  // Audio frequency bands (from reactiveMusic analyser) for border glow pulsing.
  // bass -> left/right, mid -> bottom, treble -> top.
  if (view.reactiveMusicSystem && typeof view.reactiveMusicSystem.getFrequencyBands === 'function') {
    const bands = view.reactiveMusicSystem.getFrequencyBands();
    const frag = view.fragmentUniforms.views;
    frag.bassLevel[0] = bands.bass || 0;
    frag.midLevel[0] = bands.mid || 0;
    frag.trebleLevel[0] = bands.treble || 0;

    // NEON BRICKLAYER: Add music reactivity to chromatic aberration
    view._postProcessParams.chromaticIntensity += (bands.bass || 0.0) * 0.8 + (bands.mid || 0.0) * 0.3;
  }

  const ppUniforms = postProcessUniforms.pack(view._postProcessParams);
  view.device.queue.writeBuffer(view.postProcessUniformBuffer, 0, ppUniforms);
}

/**
 * Execute all render passes (background, main, post-process)
 */
function executeRenderPasses(
  view: WebGPUViewHost,
  commandEncoder: GPUCommandEncoder,
  result: FrameUniforms,
  passTimers?: WebGPUViewHost['passTimers'],
) {
  // 1. Background (Video or Shader)
  renderBackgroundPass(view, commandEncoder);

  // 2. Frosted Glass Backboard
  renderFrostedGlassPass(view, commandEncoder);

  // 3. Capture the backdrop so the glass path can refract it. Must sit between the
  //    background passes and the main pass: blocks cannot sample the scene texture
  //    they are rendering into.
  renderBackdropCapturePass(view, commandEncoder);

  // 4. Main scene (Blocks, Grid, Particles)
  renderMainPass(view, commandEncoder, result, passTimers);

  // 5. Post-process
  renderPostProcessPass(view, commandEncoder, passTimers);
}

/**
 * Render background pass (procedural or video)
 */
function renderBackgroundPass(view: WebGPUViewHost, commandEncoder: GPUCommandEncoder) {
  const renderVideo = view.reactiveVideoBackground?.isVideoPlaying ?? false;
  const videoTex = renderVideo ? (view.reactiveVideoBackground?.getExternalVideoTexture() ?? null) : null;
  const clearColors = view.visualEffects.getClearColors();
  const colorAttachment0 = (view._backgroundPassDescriptor.colorAttachments as GPURenderPassColorAttachment[])[0]!;
  const clearValue = colorAttachment0.clearValue as GPUColorDict;
  clearValue.r = clearColors.r;
  clearValue.g = clearColors.g;
  clearValue.b = clearColors.b;
  clearValue.a = 0.0;

  const bgPassEncoder = commandEncoder.beginRenderPass(view._backgroundPassDescriptor);
  view.backgroundRenderer.draw(bgPassEncoder, renderVideo, videoTex);
  bgPassEncoder.end();
}

/**
 * Render frosted glass backboard pass
 */
function renderFrostedGlassPass(view: WebGPUViewHost, commandEncoder: GPUCommandEncoder) {
  if (!view.useFrostedGlass || !view.frostedGlassPipeline) return;

  view.updateFrostedGlassUniforms();
  if (!view.frostedGlassBindGroup) return;
  const glassPassEncoder = commandEncoder.beginRenderPass(frostedGlassPassDescriptor(view));
  glassPassEncoder.setPipeline(view.frostedGlassPipeline);
  glassPassEncoder.setVertexBuffer(0, view.frostedGlassVertexBuffer);
  glassPassEncoder.setBindGroup(0, view.frostedGlassBindGroup);
  glassPassEncoder.draw(6);
  glassPassEncoder.end();
}

/** Reused descriptor: built once, then only its two views are patched (they change on resize). */
let frostedGlass: { color: GPURenderPassColorAttachment; depth: GPURenderPassDepthStencilAttachment; descriptor: GPURenderPassDescriptor } | null = null;

function frostedGlassPassDescriptor(view: WebGPUViewHost): GPURenderPassDescriptor {
  if (!frostedGlass) {
    const color: GPURenderPassColorAttachment = { view: view._offscreenTextureView, loadOp: 'load', storeOp: 'store' };
    const depth: GPURenderPassDepthStencilAttachment = { view: view._depthTextureView, depthLoadOp: 'load', depthStoreOp: 'store' };
    frostedGlass = { color, depth, descriptor: { label: 'frosted glass pass', colorAttachments: [color], depthStencilAttachment: depth } };
  }
  frostedGlass.color.view = view._offscreenTextureView;
  frostedGlass.depth.view = view._depthTextureView;
  return frostedGlass.descriptor;
}

/**
 * Blit the current scene colour into the fixed-size backdrop texture sampled by
 * the glass path. Skipped entirely when refraction is off, so the disabled cost
 * is zero rather than a wasted pass.
 */
function renderBackdropCapturePass(view: WebGPUViewHost, commandEncoder: GPUCommandEncoder) {
  if (view.backdropRefractionEnabled === false || !view.backdropCapture) return;
  view.backdropCapture.capture(
    commandEncoder,
    view._offscreenTextureView,
    view.canvasWebGPU.width,
    view.canvasWebGPU.height,
  );
}

/**
 * Render main scene pass (blocks, grid, particles)
 */
function renderMainPass(
  view: WebGPUViewHost,
  commandEncoder: GPUCommandEncoder,
  result: FrameUniforms,
  passTimers?: WebGPUViewHost['passTimers'],
) {
  // One render pass holds the board and the particle draw, so one 'mainPass' region times both.
  view._mainPassDescriptor.timestampWrites = passTimers?.passWrites('mainPass');
  const passEncoder = commandEncoder.beginRenderPass(view._mainPassDescriptor);

  const split = view.splitScreen?.active && view.splitScreen.stateB;
  if (!split) {
    passEncoder.setPipeline(view.gridPipeline);
    passEncoder.setBindGroup(0, view.gridBindGroup);
    passEncoder.setVertexBuffer(0, view.gridVertexBuffer);
    passEncoder.draw(view.gridVertexCount);
  }

  // Border + every board: two instanced draws, whatever the block count.
  view.boardPass?.encode(passEncoder, view.vpMatrix as Float32Array);

  // Particles (only if active and enabled)
  if (view.useParticles !== false && result.hasActiveParticles) {
    passEncoder.setPipeline(view.particlePipeline);
    passEncoder.setBindGroup(0, view.particleRenderBindGroup);
    passEncoder.setVertexBuffer(0, view.particleStorageBuffer);
    passEncoder.draw(6, view.particleSystem.maxParticles, 0, 0);
  }

  passEncoder.end();
}

/**
 * Render post-process pass
 */
function renderPostProcessPass(
  view: WebGPUViewHost,
  commandEncoder: GPUCommandEncoder,
  passTimers?: WebGPUViewHost['passTimers'],
) {
  view.postProcessor.render(commandEncoder, view.vpMatrix as Float32Array, passTimers ?? undefined);
}

function updateAdaptiveQuality(view: WebGPUViewHost, frameMs: number): void {
  const adaptive = view.adaptiveState;
  const baseline = view.userGameSettings;
  if (!adaptive || !baseline) return;

  const tick = tickAdaptiveQuality(adaptive, {
    frameMs,
    lockQuality: baseline.lockQuality,
    adaptiveEnabled: baseline.adaptiveQuality,
    baseline,
    splitScreenActive: view.splitScreen?.active ?? false,
    config: { budgetMs: view.frameBudgetMs },
  });

  updateResolutionGovernor(view, adaptive.emaMs, baseline.adaptiveQuality && !baseline.lockQuality);

  if (tick.changed && view.applyAdaptiveSettings) {
    view.applyAdaptiveSettings(tick.settings, tick.particleCap);
  } else if (view.adaptiveParticleCap !== tick.particleCap) {
    view.particleSystem.maxParticles = tick.particleCap;
    view.adaptiveParticleCap = tick.particleCap;
  }
}

/**
 * Frame-time driven resolution factor (`renderResolution.ts`). Slower than the adaptive steps
 * above, so those react first; a change recreates the full-screen targets via `resize()`.
 */
function updateResolutionGovernor(view: WebGPUViewHost, emaMs: number, enabled: boolean): void {
  const governor = view.resolutionGovernor;
  if (!governor || !view.resize) return;
  const changed = tickResolutionGovernor(governor, {
    emaMs,
    budgetMs: view.frameBudgetMs,
    enabled,
    backingPixels: view.canvasWebGPU.width * view.canvasWebGPU.height,
  });
  if (!changed) return;
  view.resolutionFactor = governorFactor(governor);
  view.resize();
}

function updatePerfOverlay(
  view: WebGPUViewHost,
  frameEmaMs: number,
  timerSnap: ReturnType<NonNullable<WebGPUViewHost['passTimers']>['snapshot']> | null,
): void {
  const overlay = view.perfOverlay;
  if (!overlay?.isVisible()) return;

  const metrics = view.particleSystem.metrics?.snapshot?.() ?? null;
  overlay.update({
    frameEmaMs: view.adaptiveState?.emaMs ?? frameEmaMs,
    budgetMs: view.frameBudgetMs,
    adaptiveStep: view.adaptiveState?.stepIndex ?? 0,
    adaptiveLocked: view.userGameSettings?.lockQuality ?? false,
    passTimers: timerSnap ?? {
      enabled: false,
      frameMs: frameEmaMs,
      regions: {
        particleCompute: 0,
        dissolveCompute: 0,
        mainPass: 0,
        postProcess: 0,
        bloom: 0,
      },
    },
    particles: metrics,
    particleCap: view.adaptiveParticleCap ?? view.particleSystem.maxParticles,
    aliveParticles: metrics?.aliveEstimate ?? 0,
    adapter: view.gpuAdapterInfo ?? null,
    renderScale: view.renderScale,
    splitScreen: view.splitScreen?.active ?? false,
  });
}
