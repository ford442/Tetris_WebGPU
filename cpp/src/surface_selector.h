#pragma once
/**
 * The two spellings of "the canvas" that must not be confused:
 *   - JS lookups (`document.getElementById`) want the bare id:   canvaswebgpu
 *   - the Emscripten surface source wants a CSS selector:        #canvaswebgpu
 * Passing the bare id as a selector matches nothing (`querySelector('canvaswebgpu')` looks for a
 * <canvaswebgpu> element) and the surface creation dies inside the glue with
 * "Cannot read properties of null (reading 'getContext')".
 */

#include <string>

namespace tetris {

inline std::string css_selector_for_canvas_id(const std::string& id) {
  return std::string("#") + id;
}

}  // namespace tetris
