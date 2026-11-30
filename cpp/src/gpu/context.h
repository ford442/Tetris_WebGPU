#pragma once
/**
 * Device + surface ownership for the C++ renderer: the part that talks to the browser.
 *
 * Everything is a `wgpu::` RAII handle, so a context that is destroyed or reset releases exactly
 * what it owns — there is no manual Release bookkeeping and no global.
 */

#include <webgpu/webgpu_cpp.h>

#include <string>

namespace tetris::gpu {

/** HDR surface outcome, exported through get_surface_hdr_state(). */
enum class HdrState : int {
  Off = 0,       // not requested (the default): SDR surface
  Active = 1,    // rgba16float + display-p3 + extended tone mapping confirmed by the browser
  Rejected = 2,  // requested but the browser would not take it: SDR surface
};

struct GpuContext {
  wgpu::Instance instance;
  wgpu::Device device;
  wgpu::Queue queue;
  wgpu::Surface surface;

  wgpu::TextureFormat format = wgpu::TextureFormat::BGRA8Unorm;
  HdrState hdr = HdrState::Off;
  float hdr_peak = 1.4f;
  /** `Module.tetrisPresentOffscreen`: the last pass writes an owned texture, never the swap chain. */
  bool offscreen = false;
  std::string canvas_id;
  int width = 1;
  int height = 1;
};

/**
 * Acquire the pre-initialised device, create + configure the surface for `canvas_id` (the bare
 * element id, no '#'). Returns false (leaving `ctx` unusable) if there is no device or surface.
 */
bool context_init(GpuContext* ctx, const char* canvas_id, int width, int height);

/** Re-configure the surface for ctx->width/height. No-op in offscreen mode. */
void context_configure_surface(GpuContext* ctx);

}  // namespace tetris::gpu
