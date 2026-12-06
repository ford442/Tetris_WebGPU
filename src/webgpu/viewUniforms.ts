/**
 * Per-frame GPU uniform update logic.
 * Extracted from viewWebGPU.ts to keep file sizes manageable.
 *
 * One frame = CPU writes by NAME into typed-array views of each uniform block
 * (`UniformBlock`, layout derived from the block's WGSL), then ONE `queue.writeBuffer` per block
 * ({@link uploadFrameUniforms}). There are no byte offsets in this file, no per-field uploads, and
 * nothing is allocated per frame. A member has one writer; where a value used to be written in two
 * places (here and in viewRenderLoop.ts, last-write-wins) it now has exactly one.
 *
 * Who writes what:
 *   this file           compute, scene (grid + particle), background, and the per-frame members of
 *                       the block fragment uniforms
 *   viewRenderLoop.ts   eyePosition (camera), columnHeights and audio bands (from game state),
 *                       and the post-process block
 *   viewMaterials.ts    the material members (metallic .. dispersion, glassParams, textureMix, ...)
 */

import {
  BLOCK_WORLD_SIZE,
  BOARD_WORLD_CENTER_X,
} from './renderMetrics.js';
import type { WebGPUViewHost } from '../view/viewTypes.js';

export interface FrameUniforms {
  lockPercent: number;
  ghostUVX: number;
  ghostUVW: number;
  hasActiveParticles: boolean;
  commandEncoder: GPUCommandEncoder;
  dt: number;
  time: number;
}

/** Shared "no shockwave" parameters (never mutated): keeps the disabled path allocation-free. */
const NO_SHOCKWAVE: readonly number[] = [0, 0, 0, 0];

/** Camera constants the ghost-column UVs are derived from (the background shader works in UV space). */
const GHOST_CAMERA_Z = 75.0;
const GHOST_CAMERA_FOV = (35 * Math.PI) / 180;

/**
 * Write every per-frame uniform value into the CPU blocks and open the frame's command encoder.
 * Nothing reaches the GPU until {@link uploadFrameUniforms}.
 * `view` uses WebGPUViewHost to type shared GPU scratch buffers without a circular import.
 */
export function updateFrameUniforms(view: WebGPUViewHost, dt: number, time: number): FrameUniforms {
  const device: GPUDevice = view.device;
  const fx = view.visualEffects;

  // ---- Particle compute ---------------------------------------------------------------------
  const shockwaveActive = view.useShockwave !== false;
  const swParams = shockwaveActive ? fx.getShockwaveParams() : NO_SHOCKWAVE;
  const swCenter = fx.shockwaveCenter;
  const swTimer = shockwaveActive ? fx.shockwaveTimer : 0;
  const compute = view.computeUniforms.views;
  compute.deltaTime[0] = dt;
  compute.time[0] = time;
  compute.shockwaveTimer[0] = swTimer;
  compute.shockwaveCenter[0] = swCenter[0]!;
  compute.shockwaveCenter[1] = swCenter[1]!;
  compute.shockwaveParams[0] = swParams[0]!;
  compute.shockwaveParams[1] = swParams[1]!;
  compute.shockwaveParams[2] = swParams[2]!;
  compute.shockwaveParams[3] = swParams[3]!;

  const commandEncoder = device.createCommandEncoder();

  // Dispatch compute only when particles are active
  const timeSinceLastEmit = time - (view.particleSystem.lastEmitTime || 0);
  const particlesEnabled = view.useParticles !== false;
  const hasActiveParticles = particlesEnabled && (
    view.particleSystem.pendingUploadCount > 0 || swTimer > 0.0 || timeSinceLastEmit < 3.0
  );

  // ---- Ghost piece column, in world space and in background UV space ---------------------------
  let ghostX = -100.0, ghostWidth = 0.0, ghostUVX = -1.0, ghostUVW = 0.0;
  if (view.state?.activePiece) {
    const widthInBlocks = view.state.activePiece.blocks[0]!.length;
    const gridCenterX   = view.state.activePiece.x + widthInBlocks / 2.0;
    ghostX     = gridCenterX * BLOCK_WORLD_SIZE;
    ghostWidth = widthInBlocks * BLOCK_WORLD_SIZE;
    const visibleHeight = 2.0 * Math.tan(GHOST_CAMERA_FOV / 2.0) * GHOST_CAMERA_Z;
    const visibleWidth  = visibleHeight * (view.canvasWebGPU.width / view.canvasWebGPU.height);
    ghostUVX = 0.5 + (ghostX - BOARD_WORLD_CENTER_X) / visibleWidth;
    ghostUVW = ghostWidth / visibleWidth;
  }

  // Lock percent
  let lockPercent = 0.0;
  if (view.state?.lockTimer !== undefined && view.state?.lockDelayTime) {
    lockPercent = Math.min(view.state.lockTimer / view.state.lockDelayTime, 1.0);
  }

  // ---- Scene: grid + particle render ---------------------------------------------------------------
  const scene = view.sceneUniforms.views;
  scene.viewProjectionMatrix.set(view.vpMatrix as Float32Array);
  scene.time[0] = time;
  scene.ghostX[0] = ghostX;
  scene.ghostWidth[0] = ghostWidth;
  scene.warpSurge[0] = fx.warpSurge;
  scene.lockPercent[0] = lockPercent;
  // Grid radial ripple (epicenter + wave age for the 500 ms lock ripple)
  scene.rippleCenter[0] = fx.gridRippleCenter[0] || 0.0;
  scene.rippleCenter[1] = fx.gridRippleCenter[1] || 0.0;
  scene.rippleTime[0] = fx.gridRippleTime || 0.0;

  // ---- Procedural background -----------------------------------------------------------------------
  // (The three gradient stops are theme state, set by setThemeColors; they persist in the block.)
  const bg = view.backgroundUniforms.views;
  bg.time[0] = time;
  bg.level[0] = fx.currentLevel;
  bg.resolution[0] = view.canvasWebGPU.width;
  bg.resolution[1] = view.canvasWebGPU.height;
  bg.lockPercent[0] = lockPercent;
  bg.warpSurge[0] = fx.warpSurge;
  bg.ghostX[0] = ghostUVX;
  bg.ghostWidth[0] = ghostUVW;
  bg.resonance[0] = fx.backgroundResonance || 0.0;
  bg.comboEnergy[0] = fx.comboEnergy || 0.0;

  // ---- Block fragment uniforms (per-frame members) ---------------------------------------------------
  const frag = view.fragmentUniforms.views;
  frag.time[0] = time;
  frag.useGlitch[0] = view.useGlitch ? 1.0 : 0.0;
  frag.lockPercent[0] = lockPercent;
  frag.level[0] = fx.currentLevel;
  frag.particleIntensity[0] = fx.particleHitTimer || 0.0;
  frag.movementFlash[0] = fx.movementFlashTimer;
  frag.lineClearFlash[0] = fx.lineClearFlashTimer;
  // Magnetic UV wobble near the active piece (blockInstances.ts stashes the centre + strength)
  frag.magnetWorldX[0] = fx.magnetWorldX || 0;
  frag.magnetWorldY[0] = fx.magnetWorldY || 0;
  frag.magnetStrength[0] = fx.magnetStrength || 0;
  frag.comboEnergy[0] = fx.comboEnergy;
  frag.iblEnable[0] = view.iblEnabled === false ? 0.0 : 1.0;
  // Re-sent every frame so adaptive quality steps take effect without a material/theme reset.
  frag.refractEnable[0] = view.backdropRefractionEnabled === false ? 0.0 : 1.0;

  // Underwater / bioluminescent levels. These used to ALSO write seven values over the flash and
  // magnet members (and, by running past them, the glass opacity curve) in a layout the shader no
  // longer has; the shader reads none of them, so only the side effects remain.
  const isUnderwaterLevel = view.reactiveVideoBackground?.isSeaCreatureLevel ?? false;
  if (isUnderwaterLevel && view.reactiveVideoBackground) {
    view.chaosMode.setUnderwaterMode(true);
    view.jellyfishSystem.update(dt, time);
  } else {
    view.chaosMode.setUnderwaterMode(false);
  }

  return { lockPercent, ghostUVX, ghostUVW, hasActiveParticles, commandEncoder, dt, time };
}

/**
 * The frame's uniform uploads: ONE `writeBuffer` per block, after every CPU writer has run (the
 * materials, the camera and the game-state members are written outside updateFrameUniforms).
 * The post-process block is packed and uploaded by viewRenderLoop.ts.
 */
export function uploadFrameUniforms(view: WebGPUViewHost): void {
  const queue = view.device.queue;
  view.computeUniforms.upload(queue, view.particleComputeUniformBuffer);
  view.sceneUniforms.upload(queue, view.particleUniformBuffer);
  view.backgroundUniforms.upload(queue, view.backgroundUniformBuffer);
  view.fragmentUniforms.upload(queue, view.fragmentUniformBuffer);
}
