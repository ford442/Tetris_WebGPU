/**
 * Tetris C++ renderer (Emscripten + WebGPU instanced blocks).
 *
 * WebGPU path: instanced colored cubes aligned to TS renderMetrics.
 * Fallback: minimal Canvas2D draw when WebGPU device/surface unavailable.
 */

#include <emscripten/console.h>
#include <emscripten/emscripten.h>
#include <stdint.h>
#include <string.h>

#include "board_metrics.h"
#include "gpu_renderer.h"
#include "piece_state.h"
#include "playfield_draw.h"
#include "renderer_backend.h"

using namespace tetris;

static int g_width = 0;
static int g_height = 0;
static int8_t g_playfield[kPlayfieldBytes];
static PieceState g_piece_state = {};
static int g_backend = RENDERER_BACKEND_NONE;

extern "C" {

EMSCRIPTEN_KEEPALIVE
int init_renderer(int width, int height) {
  g_width = width > 0 ? width : 1;
  g_height = height > 0 ? height : 1;
  memset(g_playfield, 0, sizeof(g_playfield));
  memset(&g_piece_state, 0, sizeof(g_piece_state));

  // The bare element id: EmscriptenView creates `<canvas id="canvaswebgpu">`. The renderer derives
  // the CSS selector the surface needs ("#canvaswebgpu") from it.
  const int gpu_ok = gpu_renderer_init("canvaswebgpu", g_width, g_height);
  g_backend = gpu_ok ? RENDERER_BACKEND_WEBGPU : RENDERER_BACKEND_CANVAS2D;

  if (gpu_ok) {
    emscripten_console_log(
        "[cpp renderer] init_renderer — WebGPU (textured instanced blocks when pipeline ready)");
  } else {
    emscripten_console_warn(
        "[cpp renderer] init_renderer — Canvas2D fallback (WebGPU unavailable)");
  }

  return 1;
}

EMSCRIPTEN_KEEPALIVE
void resize_renderer(int width, int height) {
  g_width = width > 0 ? width : 1;
  g_height = height > 0 ? height : 1;
  if (gpu_renderer_is_active()) {
    gpu_renderer_resize(g_width, g_height);
  }
}

EMSCRIPTEN_KEEPALIVE
void render_frame(float dt) {
  if (gpu_renderer_is_active()) {
    gpu_renderer_begin_frame(dt);
    gpu_renderer_render(g_playfield, kBoardCols, kBoardRows, &g_piece_state, dt, 0.0f, 0.0f);
    gpu_renderer_end_frame();
    return;
  }
  canvas_draw_playfield(g_playfield, kBoardCols, kBoardRows, g_width, g_height, 1, 0.0f, 0.0f);
}

EMSCRIPTEN_KEEPALIVE
void render_dual_frame(float dt, const int8_t* pf1, const PieceState* ps1, float off_x1,
                       float off_y1, const int8_t* pf2, const PieceState* ps2, float off_x2,
                       float off_y2) {
  if (gpu_renderer_is_active()) {
    gpu_renderer_begin_frame(dt);
    gpu_renderer_render(pf1, kBoardCols, kBoardRows, ps1, dt, off_x1, off_y1);
    gpu_renderer_render(pf2, kBoardCols, kBoardRows, ps2, dt, off_x2, off_y2);
    gpu_renderer_end_frame();
    return;
  }

  // Canvas2D clearing is handled in js_draw_playfield. If we draw twice, it clears twice.
  // We need to disable the clear on the second pass.
  // We'll update the playfield draw to clear if offset_x == 0 or just add a flag.
  // For now, let's just make it clear the first time and not the second.
  // Actually, wait, let's fix canvas_draw_playfield to support a clear parameter.
  canvas_draw_playfield(pf1, kBoardCols, kBoardRows, g_width, g_height, 1, off_x1, off_y1);
  canvas_draw_playfield(pf2, kBoardCols, kBoardRows, g_width, g_height, 0, off_x2, off_y2);
}

EMSCRIPTEN_KEEPALIVE
void update_playfield(const uint8_t* data, int len) {
  if (!data || len <= 0) return;
  if (len > kPlayfieldBytes) len = kPlayfieldBytes;
  memcpy(g_playfield, data, static_cast<size_t>(len));
}

EMSCRIPTEN_KEEPALIVE
int8_t* get_playfield_ptr() {
  return g_playfield;
}

EMSCRIPTEN_KEEPALIVE
int get_playfield_len() {
  return kPlayfieldBytes;
}

EMSCRIPTEN_KEEPALIVE
PieceState* get_piece_state_ptr() {
  return &g_piece_state;
}

EMSCRIPTEN_KEEPALIVE
void update_piece_state(int8_t piece_type, int8_t rotation, int8_t x, int8_t y, int8_t ghost_y,
                        float lock_flash) {
  g_piece_state.piece_type = piece_type;
  g_piece_state.rotation = rotation;
  g_piece_state.x = x;
  g_piece_state.y = y;
  g_piece_state.ghost_y = ghost_y;
  g_piece_state.lock_flash = lock_flash;
}

EMSCRIPTEN_KEEPALIVE
int set_block_texture_rgba(const uint8_t* data, int width, int height, int byte_len) {
  return gpu_renderer_set_block_texture(data, width, height, byte_len);
}

EMSCRIPTEN_KEEPALIVE
int set_block_material_map_rgba(const uint8_t* data, int width, int height, int byte_len) {
  return gpu_renderer_set_block_material_map(data, width, height, byte_len);
}

EMSCRIPTEN_KEEPALIVE
int get_renderer_backend() {
  return g_backend;
}

EMSCRIPTEN_KEEPALIVE
int get_surface_hdr_state() {
  return gpu_renderer_hdr_state();
}

EMSCRIPTEN_KEEPALIVE
int is_gpu_renderer_active() {
  return g_backend == RENDERER_BACKEND_WEBGPU ? 1 : 0;
}

EMSCRIPTEN_KEEPALIVE
int is_canvas_fallback_active() {
  return g_backend == RENDERER_BACKEND_CANVAS2D ? 1 : 0;
}

// --- Offscreen capture (?present=offscreen): the C++ twin of view.captureFrame() --------------

EMSCRIPTEN_KEEPALIVE
int begin_frame_capture() {
  return gpu_renderer_capture_begin();
}

/** 0 = none, 1 = pending, 2 = ready, 3 = failed. */
EMSCRIPTEN_KEEPALIVE
int get_capture_state() {
  return gpu_renderer_capture_state();
}

EMSCRIPTEN_KEEPALIVE
int get_capture_width() {
  return gpu_renderer_capture_width();
}

EMSCRIPTEN_KEEPALIVE
int get_capture_height() {
  return gpu_renderer_capture_height();
}

EMSCRIPTEN_KEEPALIVE
const uint8_t* get_capture_ptr() {
  return gpu_renderer_capture_pixels();
}

}  // extern "C"
