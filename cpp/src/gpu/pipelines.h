#pragma once
/**
 * The two render pipelines (instanced authored block, full-screen post) and their bind groups.
 * Shader composition order lives here and is checked by tests/cpp-block-parity.test.ts.
 */

#include <webgpu/webgpu_cpp.h>

#include <string>

#include "gpu/context.h"
#include "gpu/resources.h"

namespace tetris::gpu {

struct Pipelines {
  wgpu::BindGroupLayout block_layout;
  wgpu::BindGroupLayout post_layout;
  wgpu::RenderPipeline block;
  wgpu::RenderPipeline post;
};

/**
 * Compose the authored block shader from its generated pieces, in the order
 * cpp/src/shaders/block/authoredBlock.wgsl documents:
 *   uniforms (from shared/authoredBlockUniforms.json)
 *     + shared binding-free PBR core (src/webgpu/shaders/wgsl/block/pbrCore.wgsl)
 *     + shared material maps (src/webgpu/shaders/wgsl/block/authoredMaterial.wgsl)
 *     + shared authored material (src/webgpu/shaders/wgsl/block/authoredGlass.wgsl)
 *     + the C++-owned bindings / vertex / fragment plumbing.
 * Everything but the last piece is byte-identical to what the TS renderer compiles, so the two
 * paths cannot grade gold or curve glass differently.
 */
std::string compose_authored_block_wgsl();

/** Shared HDR helpers (byte-identical to the TS composite's) + the C++-owned post pass. */
std::string compose_post_wgsl();

bool pipelines_create(Pipelines* pipes, const GpuContext& ctx);

/** Bind groups reference views, so they are rebuilt whenever a texture or render target changes. */
wgpu::BindGroup make_block_bind_group(const GpuContext& ctx, const Pipelines& pipes,
                                      const Resources& res);
wgpu::BindGroup make_post_bind_group(const GpuContext& ctx, const Pipelines& pipes,
                                     const Resources& res, const wgpu::TextureView& offscreen);

}  // namespace tetris::gpu
