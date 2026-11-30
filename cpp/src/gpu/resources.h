#pragma once
/**
 * GPU resources that outlive a frame: mesh + uniform buffers, the authored block tile with its
 * views and samplers, the packed material map and the post-pass sampler.
 *
 * Descriptors are `wgpu::` structs (defaults: sampleCount = 1, mipLevelCount = 1, maxAnisotropy = 1)
 * or, for the two sampler/view builders in block_sampler.h, C descriptors started from their
 * `WGPU_*_INIT` macro — never `= {}`, which is what left the sample count and anisotropy at 0.
 */

#include <webgpu/webgpu_cpp.h>

#include <stdint.h>

#include "gpu/context.h"

namespace tetris::gpu {

struct Resources {
  wgpu::Buffer vertex_buffer;
  wgpu::Buffer index_buffer;
  wgpu::Buffer instance_buffer;
  wgpu::Buffer block_uniforms;
  wgpu::Buffer post_uniforms;

  wgpu::Texture block_texture;
  wgpu::TextureView block_color_view;  // full mip chain
  wgpu::TextureView block_mask_view;   // mip 0 of the same tile
  wgpu::Sampler block_color_sampler;
  wgpu::Sampler block_mask_sampler;
  uint32_t block_mips = 1;
  /** True once the authored tile (not the 1x1 white placeholder) is bound. */
  bool texture_ready = false;

  /** Packed normal.xy / roughness / metallic, @binding(13). Mip 0 only. */
  wgpu::Texture material_texture;
  wgpu::TextureView material_view;
  /** True for an authored bake, false for the flat 1x1 stand-in. */
  bool material_baked = false;

  wgpu::Sampler post_sampler;
};

/** Create buffers, the placeholder tile and the flat material map. False on any failed handle. */
bool resources_create(Resources* res, const GpuContext& ctx);

/**
 * Replace the block tile with RGBA8 pixels (mip 0 only). Returns false and leaves the placeholder
 * bound on failure. The caller rebuilds the bind group afterwards.
 */
bool resources_set_block_texture(Resources* res, const GpuContext& ctx, const uint8_t* data,
                                 int width, int height);

/** Replace the packed material map. On failure the flat stand-in is restored. */
bool resources_set_material_map(Resources* res, const GpuContext& ctx, const uint8_t* data,
                                int width, int height);

}  // namespace tetris::gpu
