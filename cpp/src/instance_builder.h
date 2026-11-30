#pragma once
/**
 * Pure instance building for the block pass: playfield cells -> per-instance position + colour.
 * No GPU types, so the host doctest suite covers it (cpp/tests/instance_builder_test.cpp).
 */

#include <stdint.h>

#include "board_metrics.h"
#include "piece_state.h"

namespace tetris {

/** One instanced cube. Layout is the vertex-buffer layout: pos at 0, colour at 12, stride 28. */
struct BlockInstance {
  float pos[3];
  float color[4];
};
static_assert(sizeof(BlockInstance) == 28, "BlockInstance is the instance vertex stride");

/** Two full boards: the dual-board layout draws both playfields in one instanced call. */
constexpr int kMaxInstances = kPlayfieldBytes * 2;

constexpr float kGhostAlpha = 0.35f;
constexpr float kLockFlashGain = 0.65f;

/** Palette index -> colour. Negative values (ghost cells) use the magnitude; out of range is garbage grey. */
inline void piece_color(int index, float* rgba) {
  static const float palette[8][3] = {
      {0.30f, 0.30f, 0.30f},  // 0 garbage / unknown
      {0.95f, 0.98f, 1.00f},  // 1 I
      {0.92f, 0.95f, 1.00f},  // 2 J
      {1.00f, 0.96f, 0.92f},  // 3 L
      {1.00f, 1.00f, 0.95f},  // 4 O
      {0.92f, 1.00f, 0.95f},  // 5 S
      {0.96f, 0.92f, 1.00f},  // 6 T
      {1.00f, 0.94f, 0.96f},  // 7 Z
  };
  int i = index < 0 ? -index : index;
  if (i > 7) i = 0;
  rgba[0] = palette[i][0];
  rgba[1] = palette[i][1];
  rgba[2] = palette[i][2];
  rgba[3] = 1.0f;
}

/** True for cells inside the active piece's 4x4 box. */
inline bool cell_in_active_piece(int col, int row, const PieceState* ps) {
  if (!ps || ps->piece_type <= 0) return false;
  return col >= ps->x && col < ps->x + 4 && row >= ps->y && row < ps->y + 4;
}

inline float clamp01(float v) {
  return v > 1.0f ? 1.0f : v;
}

/**
 * Append the instances for one board; returns how many were written (never more than `max_out`).
 * Cell values: 0 empty, >0 locked/active piece colour, <0 ghost (same colour, translucent). The
 * active piece's cells get a brightness boost while `lock_flash` > 0, same as the TS renderer.
 */
inline int build_instances(const int8_t* playfield, int cols, int rows,
                           const PieceState* piece_state, BlockInstance* out, int max_out,
                           float offset_x, float offset_y) {
  int count = 0;
  for (int row = 0; row < rows; ++row) {
    for (int col = 0; col < cols; ++col) {
      const int8_t value = playfield[row * cols + col];
      if (value == 0) continue;
      if (count >= max_out) return count;

      BlockInstance inst = {};
      inst.pos[0] = blockCenterX(col) + offset_x;
      inst.pos[1] = blockCenterY(row) + offset_y;
      inst.pos[2] = 0.0f;
      piece_color(value, inst.color);

      if (value < 0) {
        inst.color[3] = kGhostAlpha;
      } else if (piece_state && piece_state->lock_flash > 0.0f &&
                 cell_in_active_piece(col, row, piece_state)) {
        const float boost = 1.0f + piece_state->lock_flash * kLockFlashGain;
        inst.color[0] = clamp01(inst.color[0] * boost);
        inst.color[1] = clamp01(inst.color[1] * boost);
        inst.color[2] = clamp01(inst.color[2] * boost);
      }
      out[count++] = inst;
    }
  }
  return count;
}

}  // namespace tetris
