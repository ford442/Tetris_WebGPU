/**
 * Material and theme management for the View renderer.
 */

import type { Piece } from '../game/pieces.js';
import { themes, type ThemeColors } from './themes.js';
import { Materials } from './materials.js';
import { renderLogger } from '../utils/logger.js';
import { getGlassRefractionParams, writeGlassParams } from './blockTexture.js';
import {
  getAuthoredBlockMaterial,
  materialParamsToFloat32Array,
  MaterialDebugView,
  type MaterialDebugViewName,
} from './blockMaterial.js';
import type { BlockFragmentUniforms } from './shaders/block/uniforms.js';
import type { BackgroundUniforms } from './sceneUniforms.js';

export interface MaterialViewLike {
  device: GPUDevice;
  currentTheme: ThemeColors;
  usePremiumMaterials: boolean;
  /** Screen-space backdrop refraction on the glass path (quality/adaptive gated). */
  backdropRefractionEnabled?: boolean;
  currentMaterial: any;
  /** CPU copy of the block fragment uniforms; uploaded once per frame by viewUniforms.ts. */
  fragmentUniforms: BlockFragmentUniforms;
  /** CPU copy of the procedural-background uniforms (theme gradient stops live here). */
  backgroundUniforms: BackgroundUniforms;
  useWireframe: boolean;
  authoredBlockTextureLoaded?: boolean;
  /** AuthoredMaterialParams uniform buffer (@binding(14)). */
  materialParamsBuffer?: GPUBuffer;
  /** True when a baked packed material map is bound instead of the flat fallback. */
  authoredMaterialMapLoaded?: boolean;
  /** Active dev material inspector view (0 = off). */
  materialDebugView?: number;
}

export function setMaterialTheme(view: MaterialViewLike, _themeName?: string, _pieceType = 1) {
  if (!view.device) return;

  view.currentTheme = themes.imageSampled;
  view.usePremiumMaterials = true;
  view.currentMaterial = Materials.imageSampled;
  updateMaterialUniforms(view);

  const bgColors = view.currentTheme.backgroundColors;
  if (bgColors && view.backgroundUniforms) {
    const { color1, color2, color3 } = view.backgroundUniforms.views;
    color1.set(bgColors[0]!);
    color2.set(bgColors[1]!);
    color3.set(bgColors[2]!);
  }

  renderLogger.info('Using imageSampled material (block.png)');
}

function getMaterialTypeIndex(): number {
  return 0;
}

/**
 * Material members of the block fragment uniforms, written by name into the CPU block (no offsets, no
 * per-field uploads). Runs every frame, so it allocates nothing; the frame's single upload is
 * `uploadFrameUniforms` in viewUniforms.ts. `refractEnable` is NOT written here: it is per-frame
 * state (adaptive quality) owned by updateFrameUniforms.
 */
export function updateMaterialUniforms(view: MaterialViewLike) {
  if (!view.device || !view.currentMaterial) return;

  const m = view.currentMaterial;
  const f = view.fragmentUniforms.views;

  f.metallic[0] = m.metallic;
  f.roughness[0] = m.roughness;
  f.transmission[0] = m.transmission;
  f.ior[0] = m.ior;
  f.subsurface[0] = m.subsurface;
  f.clearcoat[0] = m.clearcoat;
  f.anisotropic[0] = m.anisotropic;
  f.dispersion[0] = m.dispersion;
  f.materialType[0] = getMaterialTypeIndex();

  // Authored block.png path: shader gates on textureMix > 0.8 (see fragmentMain.wgsl).
  f.textureMix[0] = view.authoredBlockTextureLoaded ? 0.94 : 0.55;
  f.enablePBR[0] = view.usePremiumMaterials ? 1.0 : 0.0;

  // Authored glass opacity curve (x = min, y = max, z = fresnel power).
  writeGlassParams(f.glassParams);

  // Authored crystal refraction: IOR and thickness. (Clamped to what the shader can use.)
  const refraction = getGlassRefractionParams();
  f.glassIor[0] = refraction.ior;
  f.glassThickness[0] = refraction.thickness;

  writeMaterialParams(view);
}

/**
 * Push the authored material contract (gold grade, roughness band, normal strength,
 * debug view) to @binding(14). One uniform block, written from one source of truth,
 * so a content pack can restyle the brick without a shader edit.
 */
export function writeMaterialParams(view: MaterialViewLike): void {
  if (!view.device || !view.materialParamsBuffer) return;
  view.device.queue.writeBuffer(
    view.materialParamsBuffer,
    0,
    materialParamsToFloat32Array(
      getAuthoredBlockMaterial(),
      {
        materialMapEnabled: view.authoredMaterialMapLoaded === true,
        debugView: view.materialDebugView ?? 0,
      },
      MATERIAL_PARAMS_SCRATCH,
    ),
  );
}

/** Reused by every call: the upload is synchronous, so one shared array is safe and allocation-free. */
const MATERIAL_PARAMS_SCRATCH = new Float32Array(12);

/** Dev material inspector: albedo / metal / glass / roughness / normals / final. */
export function setMaterialDebugView(
  view: MaterialViewLike,
  mode: number | MaterialDebugViewName,
): void {
  view.materialDebugView = typeof mode === 'number' ? mode : MaterialDebugView[mode];
  writeMaterialParams(view);
}

export function cycleTheme(view: MaterialViewLike) {
  setMaterialTheme(view);
}

export function setWireframe(view: MaterialViewLike, enabled: boolean) {
  // Only the flag: the shader has no wireframe member. This used to write the flag to byte 104 of
  // the fragment uniforms — `magnetWorldX` — which the next frame overwrote.
  view.useWireframe = !!enabled;
}

export function renderPiece(
  ctx: CanvasRenderingContext2D,
  piece: Piece | null,
  currentTheme: ThemeColors,
  blockSize: number = 20
) {
  renderMaterialBlock(ctx, piece, currentTheme, blockSize, 1);
}

function pieceColor(theme: ThemeColors, value: number): number[] | undefined {
  const color = theme[value] as number[] | undefined;
  return color && color.length >= 3 ? color : undefined;
}

/** Draw hold / next preview with beveled blocks matching board material colors. */
export function renderMaterialBlock(
  ctx: CanvasRenderingContext2D,
  piece: Piece | null,
  currentTheme: ThemeColors,
  blockSize: number,
  slotScale = 1,
): void {
  const w = ctx.canvas.width;
  const h = ctx.canvas.height;
  ctx.clearRect(0, 0, w, h);

  ctx.fillStyle = 'rgba(8, 12, 24, 0.55)';
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = 'rgba(120, 180, 255, 0.12)';
  ctx.lineWidth = 1;
  ctx.strokeRect(0.5, 0.5, w - 1, h - 1);

  if (!piece) return;

  const { blocks } = piece;
  const bs = blockSize * slotScale;
  const offsetX = (w - blocks[0]!.length * bs) / 2;
  const offsetY = (h - blocks.length * bs) / 2;

  blocks.forEach((row: number[], y: number) => {
    row.forEach((value: number, x: number) => {
      if (value <= 0) return;
      const color = pieceColor(currentTheme, value);
      if (!color) return;
      const px = offsetX + x * bs;
      const py = offsetY + y * bs;
      const r = Math.floor(color[0]! * 255);
      const g = Math.floor(color[1]! * 255);
      const b = Math.floor(color[2]! * 255);

      const grad = ctx.createLinearGradient(px, py, px + bs, py + bs);
      grad.addColorStop(0, `rgba(${Math.min(255, r + 40)}, ${Math.min(255, g + 40)}, ${Math.min(255, b + 40)}, 1)`);
      grad.addColorStop(0.45, `rgb(${r}, ${g}, ${b})`);
      grad.addColorStop(1, `rgb(${Math.floor(r * 0.55)}, ${Math.floor(g * 0.55)}, ${Math.floor(b * 0.55)})`);

      ctx.fillStyle = grad;
      ctx.fillRect(px + 1, py + 1, bs - 2, bs - 2);

      ctx.strokeStyle = `rgba(255, 255, 255, 0.35)`;
      ctx.lineWidth = 1;
      ctx.strokeRect(px + 1.5, py + 1.5, bs - 3, bs - 3);

      ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
      ctx.fillRect(px + 2, py + 2, bs * 0.45, bs * 0.18);
    });
  });
}

/** Stack multiple upcoming pieces in one side-panel canvas. */
export function renderNextQueue(
  ctx: CanvasRenderingContext2D,
  queue: Piece[],
  currentTheme: ThemeColors,
  blockSize = 18,
): void {
  const w = ctx.canvas.width;
  const h = ctx.canvas.height;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = 'rgba(8, 12, 24, 0.55)';
  ctx.fillRect(0, 0, w, h);

  if (!queue.length) return;

  const unitH = h / (queue.length + 0.4);
  let slotTop = 0;
  for (let i = 0; i < queue.length; i++) {
    const slotH = unitH * (i === 0 ? 1.4 : 1);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, slotTop, w, slotH);
    ctx.clip();
    const piece = queue[i]!;
    let minX = Infinity, minY = Infinity, maxX = -1, maxY = -1;
    piece.blocks.forEach((row, y) => row.forEach((value, x) => {
      if (value > 0) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
    }));
    if (maxX < 0) {
      minX = minY = maxX = maxY = 0;
    }
    const cols = maxX - minX + 1;
    const rows = maxY - minY + 1;
    const bs = Math.max(0, Math.floor(Math.min(blockSize * (i === 0 ? 1 : 0.8), (w - 8) / cols, (slotH - 6) / rows)));
    const offsetX = (w - cols * bs) / 2;
    const offsetY = slotTop + (slotH - rows * bs) / 2;

    piece.blocks.forEach((row, y) => {
      row.forEach((value, x) => {
        if (value <= 0 || bs < 3) return;
        const color = pieceColor(currentTheme, value);
        if (!color) return;
        const px = offsetX + (x - minX) * bs;
        const py = offsetY + (y - minY) * bs;
        const r = Math.floor(color[0]! * 255);
        const g = Math.floor(color[1]! * 255);
        const b = Math.floor(color[2]! * 255);
        const grad = ctx.createLinearGradient(px, py, px + bs, py + bs);
        grad.addColorStop(0, `rgba(${Math.min(255, r + 35)}, ${Math.min(255, g + 35)}, ${Math.min(255, b + 35)}, 1)`);
        grad.addColorStop(1, `rgb(${Math.floor(r * 0.6)}, ${Math.floor(g * 0.6)}, ${Math.floor(b * 0.6)})`);
        ctx.fillStyle = grad;
        ctx.fillRect(px + 1, py + 1, bs - 2, bs - 2);
      });
    });
    ctx.restore();

    slotTop += slotH;
    if (i < queue.length - 1) {
      ctx.strokeStyle = 'rgba(255,255,255,0.06)';
      ctx.beginPath();
      ctx.moveTo(4, slotTop);
      ctx.lineTo(w - 4, slotTop);
      ctx.stroke();
    }
  }
}
