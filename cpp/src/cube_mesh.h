#pragma once
/** Unit cube: 24 vertices (unique UVs per face), pos(3) + normal(3) + uv(2), 36 indices. */

#include <stdint.h>

namespace tetris {

constexpr int kCubeVertexStrideFloats = 8;
constexpr int kCubeIndexCount = 36;

// clang-format off
inline constexpr float kCubeVertices[] = {
    // +Z
    -0.5f, -0.5f, 0.5f, 0, 0, 1, 0, 0,
    0.5f, -0.5f, 0.5f, 0, 0, 1, 1, 0,
    0.5f, 0.5f, 0.5f, 0, 0, 1, 1, 1,
    -0.5f, 0.5f, 0.5f, 0, 0, 1, 0, 1,
    // -Z
    0.5f, -0.5f, -0.5f, 0, 0, -1, 0, 0,
    -0.5f, -0.5f, -0.5f, 0, 0, -1, 1, 0,
    -0.5f, 0.5f, -0.5f, 0, 0, -1, 1, 1,
    0.5f, 0.5f, -0.5f, 0, 0, -1, 0, 1,
    // +X
    0.5f, -0.5f, 0.5f, 1, 0, 0, 0, 0,
    0.5f, -0.5f, -0.5f, 1, 0, 0, 1, 0,
    0.5f, 0.5f, -0.5f, 1, 0, 0, 1, 1,
    0.5f, 0.5f, 0.5f, 1, 0, 0, 0, 1,
    // -X
    -0.5f, -0.5f, -0.5f, -1, 0, 0, 0, 0,
    -0.5f, -0.5f, 0.5f, -1, 0, 0, 1, 0,
    -0.5f, 0.5f, 0.5f, -1, 0, 0, 1, 1,
    -0.5f, 0.5f, -0.5f, -1, 0, 0, 0, 1,
    // +Y
    -0.5f, 0.5f, 0.5f, 0, 1, 0, 0, 0,
    0.5f, 0.5f, 0.5f, 0, 1, 0, 1, 0,
    0.5f, 0.5f, -0.5f, 0, 1, 0, 1, 1,
    -0.5f, 0.5f, -0.5f, 0, 1, 0, 0, 1,
    // -Y
    -0.5f, -0.5f, -0.5f, 0, -1, 0, 0, 0,
    0.5f, -0.5f, -0.5f, 0, -1, 0, 1, 0,
    0.5f, -0.5f, 0.5f, 0, -1, 0, 1, 1,
    -0.5f, -0.5f, 0.5f, 0, -1, 0, 0, 1,
};

inline constexpr uint16_t kCubeIndices[kCubeIndexCount] = {
    0,  1,  2,  2,  3,  0,  4,  5,  6,  6,  7,  4,  8,  9,  10, 10, 11, 8,
    12, 13, 14, 14, 15, 12, 16, 17, 18, 18, 19, 16, 20, 21, 22, 22, 23, 20,
};
// clang-format on

}  // namespace tetris
