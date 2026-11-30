#pragma once

#include <stdint.h>

#include "piece_state.h"

#ifdef __cplusplus
extern "C" {
#endif

/** Returns 1 when the WebGPU instanced draw path initialized successfully. */
int gpu_renderer_is_active(void);

/**
 * HDR surface outcome: 0 = off (not requested), 1 = active (rgba16float / display-p3 / extended),
 * 2 = requested but rejected by the browser (SDR surface). TS requests it through the module
 * options `tetrisHdrOutput` / `tetrisHdrPeak`.
 */
int gpu_renderer_hdr_state(void);

/**
 * Initialize the WebGPU device, surface, resources and pipelines. `canvas_id` is the bare HTML
 * element id (no '#'); the CSS selector the surface needs is derived from it. Returns 1 only when
 * every resource and pipeline handle was created — there is no clear-only half-success.
 */
int gpu_renderer_init(const char* canvas_id, int width, int height);

void gpu_renderer_resize(int width, int height);
void gpu_renderer_shutdown(void);

/** Begin frame (clear buffers). */
void gpu_renderer_begin_frame(float dt);

/** Draw locked + active + ghost blocks from playfield + optional piece state into offscreen target. */
void gpu_renderer_render(const int8_t* playfield, int cols, int rows, const PieceState* piece_state,
                         float dt, float offset_x, float offset_y);

/** End frame (post-process and present). */
void gpu_renderer_end_frame(void);

/** Upload RGBA8 block atlas pixels (e.g. block.png). Returns 1 on success. */
int gpu_renderer_set_block_texture(const uint8_t* data, int width, int height, int byte_len);

/**
 * Upload the packed authored material map (R=normal.x, G=normal.y, B=roughness,
 * A=metallic) baked from the same extracted tile. Returns 1 on success; on failure
 * the renderer keeps a flat 1x1 stand-in and the shader uses the contract fallback.
 */
int gpu_renderer_set_block_material_map(const uint8_t* data, int width, int height, int byte_len);

/**
 * Offscreen present (`?present=offscreen`, module option `tetrisPresentOffscreen`): the post pass
 * writes an owned texture instead of the swap chain, which a software adapter cannot back. Returns 1
 * in that mode.
 */
int gpu_renderer_is_offscreen(void);

/**
 * Start copying the last presented frame out (offscreen mode, 8-bit format only). Asynchronous:
 * poll gpu_renderer_capture_state(). Returns 1 if a capture was started.
 */
int gpu_renderer_capture_begin(void);

/** 0 = none, 1 = pending, 2 = ready, 3 = failed. */
int gpu_renderer_capture_state(void);
int gpu_renderer_capture_width(void);
int gpu_renderer_capture_height(void);
/** Tightly packed RGBA8, valid while state == 2 and until the next capture_begin / shutdown. */
const uint8_t* gpu_renderer_capture_pixels(void);

#ifdef __cplusplus
}
#endif
