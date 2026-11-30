#include <doctest.h>

#include <vector>

#include "instance_builder.h"

using namespace tetris;

namespace {

std::vector<int8_t> empty_board() {
  return std::vector<int8_t>(kPlayfieldBytes, 0);
}

}  // namespace

TEST_CASE("an empty board builds no instances") {
  auto board = empty_board();
  std::vector<BlockInstance> out(kMaxInstances);
  CHECK(build_instances(board.data(), kBoardCols, kBoardRows, nullptr, out.data(), kMaxInstances,
                        0.0f, 0.0f) == 0);
}

TEST_CASE("a cell lands at its world-space block centre, plus the board offset") {
  auto board = empty_board();
  board[3 * kBoardCols + 4] = 2;  // row 3, col 4
  std::vector<BlockInstance> out(kMaxInstances);
  const int n = build_instances(board.data(), kBoardCols, kBoardRows, nullptr, out.data(),
                                kMaxInstances, 10.0f, -5.0f);
  REQUIRE(n == 1);
  CHECK(out[0].pos[0] == doctest::Approx(blockCenterX(4) + 10.0f));
  CHECK(out[0].pos[1] == doctest::Approx(blockCenterY(3) - 5.0f));
  CHECK(out[0].pos[2] == doctest::Approx(0.0f));
  CHECK(out[0].color[3] == doctest::Approx(1.0f));
}

TEST_CASE("ghost cells keep their colour and turn translucent") {
  auto board = empty_board();
  board[0] = -3;
  std::vector<BlockInstance> out(kMaxInstances);
  REQUIRE(build_instances(board.data(), kBoardCols, kBoardRows, nullptr, out.data(), kMaxInstances,
                          0.0f, 0.0f) == 1);
  float locked[4];
  piece_color(3, locked);
  CHECK(out[0].color[0] == doctest::Approx(locked[0]));
  CHECK(out[0].color[3] == doctest::Approx(kGhostAlpha));
}

TEST_CASE("palette indices outside 0..7 fall back to the garbage grey, never read out of bounds") {
  float grey[4], wild[4];
  piece_color(0, grey);
  piece_color(99, wild);
  piece_color(-99, grey);
  CHECK(wild[0] == doctest::Approx(grey[0]));
  piece_color(-4, wild);  // ghost magnitude
  float o[4];
  piece_color(4, o);
  CHECK(wild[1] == doctest::Approx(o[1]));
}

TEST_CASE("lock flash brightens only the active piece's box and never above 1") {
  auto board = empty_board();
  board[1 * kBoardCols + 1] = 1;   // inside the piece box (x=0,y=0, 4x4)
  board[10 * kBoardCols + 8] = 1;  // far away: a locked block
  PieceState ps = {};
  ps.piece_type = 1;
  ps.x = 0;
  ps.y = 0;
  ps.lock_flash = 1.0f;
  std::vector<BlockInstance> out(kMaxInstances);
  REQUIRE(build_instances(board.data(), kBoardCols, kBoardRows, &ps, out.data(), kMaxInstances,
                          0.0f, 0.0f) == 2);
  float base[4];
  piece_color(1, base);
  CHECK(out[0].color[0] >= base[0]);
  CHECK(out[0].color[0] <= 1.0f);
  CHECK(out[0].color[2] == doctest::Approx(1.0f));  // 1.0 * 1.65 clamps
  CHECK(out[1].color[0] == doctest::Approx(base[0]));
}

TEST_CASE("the instance cap is honoured and the count never exceeds it") {
  std::vector<int8_t> full(kPlayfieldBytes, 1);
  std::vector<BlockInstance> out(10);
  CHECK(build_instances(full.data(), kBoardCols, kBoardRows, nullptr, out.data(), 10, 0.0f, 0.0f) ==
        10);
  CHECK(build_instances(full.data(), kBoardCols, kBoardRows, nullptr, out.data(), 0, 0.0f, 0.0f) ==
        0);
}

TEST_CASE("two full boards fit the instance buffer exactly") {
  CHECK(kMaxInstances == 2 * kBoardCols * kBoardRows);
}
