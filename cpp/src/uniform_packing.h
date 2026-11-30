#pragma once
/**
 * Pure uniform packing: camera + material contract -> the two uniform blocks the passes read.
 * No GPU types; the host doctest suite checks the numbers (cpp/tests/uniform_packing_test.cpp).
 * Offsets come from generated/authored_block_uniforms.h (shared/authoredBlockUniforms.json).
 */

#include <string.h>

#include "board_metrics.h"
#include "generated/authored_block_material.h"
#include "generated/authored_block_uniforms.h"
#include "math_utils.h"

namespace tetris {

constexpr float kPi = 3.14159265358979323846f;

// Generic-PBR state the authored contract does not describe and this path has no producer for yet.
constexpr float kAuthoredMetallic = 0.9f;
constexpr float kAuthoredRoughness = 0.18f;
constexpr float kAuthoredClearcoat = 0.35f;
constexpr float kAuthoredAnisotropic = 0.4f;
constexpr float kAuthoredDispersion = 0.015f;

using UniformData = AuthoredBlockUniforms;

/** Post pass uniforms (cpp/src/shaders/postprocess). 16 bytes, uniform-buffer friendly. */
struct PostProcessUniformData {
  float time;
  float intensity;
  float aberration;
  /** 0 = SDR surface; > 0 = HDR output peak (see hdrOutput.wgsl). Mirrors `hdrPeak` in the shader. */
  float hdr_peak;
};
static_assert(sizeof(PostProcessUniformData) == 16, "PostProcessUniformData must stay 16 bytes");

struct FrameInputs {
  int width = 1;
  int height = 1;
  float time = 0.0f;
  bool texture_ready = false;
  bool material_map_bound = false;
  float lock_flash = 0.0f;
  /** 0 when the surface is SDR. */
  float hdr_peak = 0.0f;
};

inline float aspect_ratio(int width, int height) {
  return height > 0 ? static_cast<float>(width) / static_cast<float>(height) : 1.0f;
}

inline void pack_block_uniforms(const FrameInputs& in, UniformData* out) {
  *out = UniformData{};

  const float fov = kCameraFovDeg * kPi / 180.0f;
  Mat4 proj, view, vp;
  mat4_perspective(&proj, fov, aspect_ratio(in.width, in.height), kCameraNear, kCameraFar);
  const float cam_y = kBoardWorldCenterY + 2.0f;
  mat4_look_at(&view, 0.0f, cam_y, kCameraZ, kBoardWorldCenterX, kBoardWorldCenterY, 0.0f, 0.0f,
               1.0f, 0.0f);
  mat4_multiply(&vp, &proj, &view);
  memcpy(out->viewProjection, vp.m, sizeof(vp.m));

  // Point light, not a direction: the shared authored path normalizes (lightPosition - worldPos),
  // same as the TS fragment shader.
  out->lightPosition[0] = kBoardWorldCenterX + 6.0f;
  out->lightPosition[1] = kBoardWorldCenterY + 18.0f;
  out->lightPosition[2] = kCameraZ + 10.0f;
  out->lightPosition[3] = 1.0f;

  out->eyePosition[0] = 0.0f;
  out->eyePosition[1] = cam_y;
  out->eyePosition[2] = kCameraZ;
  out->eyePosition[3] = 1.0f;

  // Glass curve, gold grade, roughness band and normal strength all come from the authored
  // contract (public/block-material.json -> authored_block_material.h).
  fill_authored_material_uniforms(*out, in.material_map_bound ? 1.0f : 0.0f);

  out->blockHalfSize = kBlockHalfWorldSize;
  out->time = in.time;
  out->textureMix = in.texture_ready ? 1.0f : 0.0f;
  out->metallic = kAuthoredMetallic;
  out->roughness = kAuthoredRoughness;
  out->clearcoat = kAuthoredClearcoat;
  out->anisotropic = kAuthoredAnisotropic;
  out->glassIor = kAuthoredGlassIor;
  out->glassThickness = kAuthoredGlassThickness;
  out->dispersion = kAuthoredDispersion;
  // No IBL prefilter and no backdrop capture on this path yet: take the exact fallback branches the
  // shared TS shader already has for both.
  out->iblEnable = 0.0f;
  out->refractEnable = 0.0f;
  // Reserved: the lock flash is applied per instance (build_instances), same as TS.
  out->lockFlash = in.lock_flash;
}

/**
 * Resting chromatic aberration. Zero, like the TS post pass at level 0: its aberration is the edge
 * vignette term (inside the shader) plus event-driven pulses. A constant 0.01 here is a 12 px R/B
 * split at 1280 px — on 30 px blocks that is rainbow stripes, not "a little lens".
 */
constexpr float kRestingAberration = 0.0f;

inline void pack_post_uniforms(const FrameInputs& in, PostProcessUniformData* out) {
  out->time = in.time;
  out->intensity = 1.0f;
  out->aberration = kRestingAberration;
  out->hdr_peak = in.hdr_peak;
}

}  // namespace tetris
