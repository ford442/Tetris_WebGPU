#pragma once
/**
 * Per-frame passes: blocks into an offscreen target, then the post pass into the presented target
 * (the canvas surface, or — with `?present=offscreen` — an owned texture a test can read back).
 */

#include <webgpu/webgpu_cpp.h>

#include <stdint.h>

#include <vector>

#include "gpu/context.h"
#include "gpu/pipelines.h"
#include "gpu/resources.h"

namespace tetris::gpu {

struct RenderTargets {
  wgpu::Texture depth;
  wgpu::TextureView depth_view;
  /** Block pass colour output, sampled by the post pass. */
  wgpu::Texture scene;
  wgpu::TextureView scene_view;
  /** Offscreen-present mode only: what the post pass writes instead of the swap chain. */
  wgpu::Texture present;
  wgpu::TextureView present_view;
};

/** (Re)create depth, scene and — in offscreen mode — present targets for ctx.width x ctx.height. */
bool targets_create(RenderTargets* targets, const GpuContext& ctx);

struct FrameBindings {
  wgpu::BindGroup block;
  wgpu::BindGroup post;
};

/**
 * Encode and submit one frame. `instance_count` blocks are drawn when `draw_blocks` is set; the
 * post pass always runs so the clear colour (alpha 0, DOM video shows through) is presented.
 * Returns false when no target could be acquired (surface lost / outdated), true otherwise.
 */
bool frame_submit(const GpuContext& ctx, const RenderTargets& targets, const Pipelines& pipes,
                  const Resources& res, const FrameBindings& bindings, int instance_count,
                  bool draw_blocks);

/** Readback of the offscreen present target. Pixels are tightly packed RGBA8. */
struct Capture {
  enum class State : int { None = 0, Pending = 1, Ready = 2, Failed = 3 };
  State state = State::None;
  int width = 0;
  int height = 0;
  std::vector<uint8_t> rgba;
  wgpu::Buffer staging;  // kept alive until the map callback has run
  /** Called once with the final state (Ready or Failed) from the map callback. May be null. */
  void (*on_done)(int state) = nullptr;
};

/**
 * Copy the last presented frame out. Only valid in offscreen mode on an 8-bit format; otherwise the
 * capture is marked Failed. The result lands asynchronously: poll `capture->state`.
 */
void capture_begin(const GpuContext& ctx, const RenderTargets& targets, Capture* capture);

}  // namespace tetris::gpu
