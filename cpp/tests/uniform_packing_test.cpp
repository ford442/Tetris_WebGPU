#include <doctest.h>

#include <cmath>

#include "surface_selector.h"
#include "uniform_packing.h"

using namespace tetris;

TEST_CASE("the canvas id and its CSS selector are different strings") {
  // `querySelector("canvaswebgpu")` matches a <canvaswebgpu> element, i.e. nothing: that is the
  // exact bug that made the C++ renderer unable to create its surface.
  CHECK(css_selector_for_canvas_id("canvaswebgpu") == "#canvaswebgpu");
  CHECK(css_selector_for_canvas_id("a") != "a");
}

TEST_CASE("block uniforms carry the camera, the contract material and the texture flags") {
  FrameInputs in;
  in.width = 1280;
  in.height = 720;
  in.time = 2.5f;
  in.texture_ready = true;
  in.material_map_bound = true;
  in.lock_flash = 0.5f;

  UniformData u;
  pack_block_uniforms(in, &u);

  CHECK(u.time == doctest::Approx(2.5f));
  CHECK(u.textureMix == doctest::Approx(1.0f));
  CHECK(u.mapParams[1] == doctest::Approx(1.0f));  // material map bound
  CHECK(u.lockFlash == doctest::Approx(0.5f));
  CHECK(u.blockHalfSize == doctest::Approx(kBlockHalfWorldSize));
  CHECK(u.glassParams[0] == doctest::Approx(kAuthoredGlassMin));
  CHECK(u.glassParams[1] == doctest::Approx(kAuthoredGlassMax));
  CHECK(u.iblEnable == 0.0f);
  CHECK(u.refractEnable == 0.0f);
  CHECK(u.eyePosition[2] == doctest::Approx(kCameraZ));
  CHECK(u.lightPosition[3] == doctest::Approx(1.0f));  // a point, not a direction
}

TEST_CASE("an unbound texture and material map read as zero flags") {
  FrameInputs in;
  UniformData u;
  pack_block_uniforms(in, &u);
  CHECK(u.textureMix == 0.0f);
  CHECK(u.mapParams[1] == 0.0f);
}

TEST_CASE("the view-projection is finite and projects the board centre inside the clip volume") {
  FrameInputs in;
  in.width = 1280;
  in.height = 720;
  UniformData u;
  pack_block_uniforms(in, &u);
  for (float v : u.viewProjection) CHECK(std::isfinite(v));

  const float x = kBoardWorldCenterX, y = kBoardWorldCenterY;
  const float* m = u.viewProjection;  // column-major
  const float cx = m[0] * x + m[4] * y + m[12];
  const float cy = m[1] * x + m[5] * y + m[13];
  const float cw = m[3] * x + m[7] * y + m[15];
  REQUIRE(cw > 0.0f);
  CHECK(std::fabs(cx / cw) < 1.0f);
  CHECK(std::fabs(cy / cw) < 1.0f);
}

TEST_CASE("a zero-height canvas does not divide by zero") {
  CHECK(aspect_ratio(100, 0) == doctest::Approx(1.0f));
  CHECK(aspect_ratio(200, 100) == doctest::Approx(2.0f));
}

TEST_CASE("post uniforms: no resting aberration, HDR peak only when asked") {
  // TS's resting aberration is 0 (edge vignette inside the shader + event pulses); a constant here is
  // a 12 px R/B split on every block.
  FrameInputs in;
  in.time = 1.0f;
  PostProcessUniformData p;
  pack_post_uniforms(in, &p);
  CHECK(p.aberration == 0.0f);
  CHECK(p.intensity == doctest::Approx(1.0f));
  CHECK(p.hdr_peak == 0.0f);
  in.hdr_peak = 1.4f;
  pack_post_uniforms(in, &p);
  CHECK(p.hdr_peak == doctest::Approx(1.4f));
}
