/**
 * C API of the WebGPU instanced block renderer (Emscripten C++ path).
 *
 * This file is only the facade: it owns the renderer's state objects and sequences them. The work
 * lives in gpu/context (device + surface), gpu/resources (buffers, textures, samplers),
 * gpu/pipelines (shaders, layouts, bind groups) and gpu/frame (passes, readback); the numbers and
 * layouts they consume live in pure headers (instance_builder.h, uniform_packing.h,
 * block_sampler.h) that the host doctest suite covers.
 *
 * Without TETRIS_ENABLE_WEBGPU every entry point is a stub, so the Canvas2D-only build links.
 */

#include "gpu_renderer.h"

#include "board_metrics.h"
#include "instance_builder.h"
#include "uniform_packing.h"

#if defined(TETRIS_ENABLE_WEBGPU)

#include <emscripten/console.h>
#include <emscripten/emscripten.h>
#include <webgpu/webgpu_cpp.h>

#include <memory>
#include <vector>

#include "gpu/context.h"
#include "gpu/frame.h"
#include "gpu/pipelines.h"
#include "gpu/resources.h"

namespace {

using namespace tetris;

/** Everything one initialised renderer owns. Destroying it releases every GPU handle. */
struct GpuRenderer {
  gpu::GpuContext ctx;
  gpu::Resources res;
  gpu::Pipelines pipes;
  gpu::RenderTargets targets;
  gpu::FrameBindings bindings;
  gpu::Capture capture;

  std::vector<BlockInstance> instances;
  float time = 0.0f;
  float lock_flash = 0.0f;
};

/**
 * Tell TS a capture finished. Polling from JS would need timers, and a test that fakes the page
 * clock (page.clock) freezes every timer; a callback from the GPU map completion does not.
 */
// clang-format off
EM_JS(void, js_notify_capture, (int state), {
  if (typeof Module !== 'undefined' && typeof Module['onTetrisCapture'] === 'function') {
    Module['onTetrisCapture'](state);
  }
});
// clang-format on

// The single owning handle at the C boundary: the exported functions take no context argument.
std::unique_ptr<GpuRenderer> g_renderer;

/** Rebuild the bind groups that reference views; call after any texture / target change. */
bool rebuild_bindings(GpuRenderer* r) {
  r->bindings.block = gpu::make_block_bind_group(r->ctx, r->pipes, r->res);
  r->bindings.post = gpu::make_post_bind_group(r->ctx, r->pipes, r->res, r->targets.scene_view);
  return r->bindings.block && r->bindings.post;
}

bool build(GpuRenderer* r, const char* canvas_id, int width, int height) {
  r->instances.reserve(kMaxInstances);
  return gpu::context_init(&r->ctx, canvas_id, width, height) &&
         gpu::resources_create(&r->res, r->ctx) && gpu::pipelines_create(&r->pipes, r->ctx) &&
         gpu::targets_create(&r->targets, r->ctx) && rebuild_bindings(r);
}

FrameInputs frame_inputs(const GpuRenderer& r) {
  FrameInputs in;
  in.width = r.ctx.width;
  in.height = r.ctx.height;
  in.time = r.time;
  in.texture_ready = r.res.texture_ready;
  in.material_map_bound = r.res.material_baked;
  in.lock_flash = r.lock_flash;
  in.hdr_peak = r.ctx.hdr == gpu::HdrState::Active ? r.ctx.hdr_peak : 0.0f;
  return in;
}

}  // namespace

extern "C" {

int gpu_renderer_is_active(void) {
  return g_renderer ? 1 : 0;
}

int gpu_renderer_hdr_state(void) {
  return g_renderer ? static_cast<int>(g_renderer->ctx.hdr) : 0;
}

int gpu_renderer_is_offscreen(void) {
  return g_renderer && g_renderer->ctx.offscreen ? 1 : 0;
}

int gpu_renderer_init(const char* canvas_id, int width, int height) {
  gpu_renderer_shutdown();
  auto renderer = std::make_unique<GpuRenderer>();
  if (!build(renderer.get(), canvas_id, width, height)) {
    emscripten_console_warn(
        "[cpp renderer] WebGPU init failed (device, surface, resources or pipelines)");
    return 0;  // `renderer` goes out of scope and releases whatever was created
  }
  g_renderer = std::move(renderer);
  g_renderer->capture.on_done = js_notify_capture;
  emscripten_console_log(g_renderer->ctx.offscreen
                             ? "[cpp renderer] WebGPU ready (offscreen present)"
                             : "[cpp renderer] WebGPU ready (canvas surface)");
  return 1;
}

void gpu_renderer_resize(int width, int height) {
  if (!g_renderer) return;
  GpuRenderer* r = g_renderer.get();
  r->ctx.width = width > 0 ? width : 1;
  r->ctx.height = height > 0 ? height : 1;
  gpu::context_configure_surface(&r->ctx);
  gpu::targets_create(&r->targets, r->ctx);
  rebuild_bindings(r);
}

void gpu_renderer_shutdown(void) {
  g_renderer.reset();
}

void gpu_renderer_begin_frame(float dt) {
  if (!g_renderer) return;
  g_renderer->instances.clear();
  g_renderer->lock_flash = 0.0f;
  g_renderer->time += dt;
}

void gpu_renderer_render(const int8_t* playfield, int cols, int rows, const PieceState* piece_state,
                         float dt, float offset_x, float offset_y) {
  (void)dt;
  if (!g_renderer || !playfield) return;
  GpuRenderer* r = g_renderer.get();

  const int used = static_cast<int>(r->instances.size());
  const int remaining = kMaxInstances - used;
  if (remaining > 0) {
    r->instances.resize(kMaxInstances);
    const int count = build_instances(playfield, cols, rows, piece_state,
                                      r->instances.data() + used, remaining, offset_x, offset_y);
    r->instances.resize(static_cast<size_t>(used + count));
  }
  if (piece_state && piece_state->lock_flash > r->lock_flash) {
    r->lock_flash = piece_state->lock_flash;  // the board with the strongest flash wins
  }
}

void gpu_renderer_end_frame(void) {
  if (!g_renderer) return;
  GpuRenderer* r = g_renderer.get();
  const gpu::GpuContext& ctx = r->ctx;

  const FrameInputs in = frame_inputs(*r);
  UniformData block_uniforms;
  pack_block_uniforms(in, &block_uniforms);
  PostProcessUniformData post_uniforms;
  pack_post_uniforms(in, &post_uniforms);
  ctx.queue.WriteBuffer(r->res.block_uniforms, 0, &block_uniforms, sizeof(block_uniforms));
  ctx.queue.WriteBuffer(r->res.post_uniforms, 0, &post_uniforms, sizeof(post_uniforms));

  const int count = static_cast<int>(r->instances.size());
  if (count > 0) {
    ctx.queue.WriteBuffer(r->res.instance_buffer, 0, r->instances.data(),
                          static_cast<size_t>(count) * sizeof(BlockInstance));
  }
  gpu::frame_submit(ctx, r->targets, r->pipes, r->res, r->bindings, count, /*draw_blocks=*/true);
}

int gpu_renderer_capture_begin(void) {
  if (!g_renderer || !g_renderer->ctx.offscreen) return 0;
  gpu::capture_begin(g_renderer->ctx, g_renderer->targets, &g_renderer->capture);
  return g_renderer->capture.state == gpu::Capture::State::Pending ? 1 : 0;
}

int gpu_renderer_capture_state(void) {
  return g_renderer ? static_cast<int>(g_renderer->capture.state) : 0;
}

int gpu_renderer_capture_width(void) {
  return g_renderer ? g_renderer->capture.width : 0;
}

int gpu_renderer_capture_height(void) {
  return g_renderer ? g_renderer->capture.height : 0;
}

const uint8_t* gpu_renderer_capture_pixels(void) {
  return g_renderer && g_renderer->capture.state == gpu::Capture::State::Ready
             ? g_renderer->capture.rgba.data()
             : nullptr;
}

int gpu_renderer_set_block_material_map(const uint8_t* data, int width, int height, int byte_len) {
  if (!g_renderer || !data || width <= 0 || height <= 0) return 0;
  const size_t expected = static_cast<size_t>(width) * static_cast<size_t>(height) * 4u;
  if (byte_len < 0 || static_cast<size_t>(byte_len) < expected) return 0;

  GpuRenderer* r = g_renderer.get();
  const bool uploaded = gpu::resources_set_material_map(&r->res, r->ctx, data, width, height);
  const bool bound = rebuild_bindings(r);
  return uploaded && bound ? 1 : 0;
}

int gpu_renderer_set_block_texture(const uint8_t* data, int width, int height, int byte_len) {
  if (!g_renderer || !data || width <= 0 || height <= 0) return 0;
  const size_t expected = static_cast<size_t>(width) * static_cast<size_t>(height) * 4u;
  if (byte_len < 0 || static_cast<size_t>(byte_len) < expected) return 0;

  GpuRenderer* r = g_renderer.get();
  const bool uploaded = gpu::resources_set_block_texture(&r->res, r->ctx, data, width, height);
  const bool bound = rebuild_bindings(r);
  if (uploaded && bound)
    emscripten_console_log("[cpp renderer] authored block tile uploaded to GPU texture");
  return uploaded && bound ? 1 : 0;
}

}  // extern "C"

#else  // !TETRIS_ENABLE_WEBGPU

extern "C" {

int gpu_renderer_is_active(void) {
  return 0;
}

int gpu_renderer_hdr_state(void) {
  return 0;
}

int gpu_renderer_is_offscreen(void) {
  return 0;
}

int gpu_renderer_init(const char* canvas_id, int width, int height) {
  (void)canvas_id;
  (void)width;
  (void)height;
  return 0;
}

void gpu_renderer_resize(int width, int height) {
  (void)width;
  (void)height;
}

void gpu_renderer_shutdown(void) {}

void gpu_renderer_begin_frame(float dt) {
  (void)dt;
}

void gpu_renderer_render(const int8_t* playfield, int cols, int rows, const PieceState* piece_state,
                         float dt, float offset_x, float offset_y) {
  (void)playfield;
  (void)cols;
  (void)rows;
  (void)piece_state;
  (void)dt;
  (void)offset_x;
  (void)offset_y;
}

void gpu_renderer_end_frame(void) {}

int gpu_renderer_capture_begin(void) {
  return 0;
}

int gpu_renderer_capture_state(void) {
  return 0;
}

int gpu_renderer_capture_width(void) {
  return 0;
}

int gpu_renderer_capture_height(void) {
  return 0;
}

const uint8_t* gpu_renderer_capture_pixels(void) {
  return nullptr;
}

int gpu_renderer_set_block_texture(const uint8_t* data, int width, int height, int byte_len) {
  (void)data;
  (void)width;
  (void)height;
  (void)byte_len;
  return 0;
}

int gpu_renderer_set_block_material_map(const uint8_t* data, int width, int height, int byte_len) {
  (void)data;
  (void)width;
  (void)height;
  (void)byte_len;
  return 0;
}

}  // extern "C"

#endif  // TETRIS_ENABLE_WEBGPU
