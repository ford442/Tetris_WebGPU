// WebGPU-only translation unit: empty without TETRIS_ENABLE_WEBGPU (Canvas2D-only build).
#if defined(TETRIS_ENABLE_WEBGPU)

#include "gpu/resources.h"

#include "block_sampler.h"
#include "cube_mesh.h"
#include "generated/authored_block_material.h"
#include "instance_builder.h"
#include "uniform_packing.h"

namespace tetris::gpu {

namespace {

wgpu::Buffer make_buffer(const GpuContext& ctx, wgpu::BufferUsage usage, size_t size,
                         const void* data) {
  wgpu::BufferDescriptor desc;
  desc.usage = wgpu::BufferUsage::CopyDst | usage;
  desc.size = size;
  wgpu::Buffer buffer = ctx.device.CreateBuffer(&desc);
  if (buffer && data) ctx.queue.WriteBuffer(buffer, 0, data, size);
  return buffer;
}

/** RGBA8 texture, mip 0 only, filled from `data` (width * height * 4 bytes). */
wgpu::Texture make_rgba_texture(const GpuContext& ctx, const uint8_t* data, uint32_t width,
                                uint32_t height) {
  wgpu::TextureDescriptor desc;
  desc.size = {width, height, 1};
  desc.format = wgpu::TextureFormat::RGBA8Unorm;
  desc.usage = wgpu::TextureUsage::TextureBinding | wgpu::TextureUsage::CopyDst;
  wgpu::Texture texture = ctx.device.CreateTexture(&desc);
  if (!texture) return nullptr;

  wgpu::TexelCopyTextureInfo dest;
  dest.texture = texture;
  wgpu::TexelCopyBufferLayout layout;
  layout.bytesPerRow = width * 4u;
  layout.rowsPerImage = height;
  const wgpu::Extent3D extent = {width, height, 1};
  ctx.queue.WriteTexture(&dest, data, static_cast<size_t>(width) * height * 4u, &layout, &extent);
  return texture;
}

wgpu::Sampler make_sampler(const GpuContext& ctx, const WGPUSamplerDescriptor& desc) {
  return wgpu::Sampler::Acquire(wgpuDeviceCreateSampler(ctx.device.Get(), &desc));
}

wgpu::TextureView make_view(const wgpu::Texture& texture, const WGPUTextureViewDescriptor& desc) {
  return wgpu::TextureView::Acquire(wgpuTextureCreateView(texture.Get(), &desc));
}

bool bind_block_tile(Resources* res, const GpuContext& ctx, wgpu::Texture texture, uint32_t mips) {
  res->block_texture = std::move(texture);
  res->block_mips = mips;
  res->block_color_view = make_view(res->block_texture, blockColorViewDescriptor(mips));
  res->block_mask_view = make_view(res->block_texture, blockMaskViewDescriptor());
  res->block_color_sampler = make_sampler(ctx, blockColorSamplerDescriptor(mips));
  res->block_mask_sampler = make_sampler(ctx, blockMaskSamplerDescriptor());
  return res->block_color_view && res->block_mask_view && res->block_color_sampler &&
         res->block_mask_sampler;
}

bool bind_material_map(Resources* res, wgpu::Texture texture, bool baked) {
  res->material_texture = std::move(texture);
  res->material_baked = false;
  if (!res->material_texture) {
    res->material_view = nullptr;
    return false;
  }
  wgpu::TextureViewDescriptor view;
  view.format = wgpu::TextureFormat::RGBA8Unorm;
  view.dimension = wgpu::TextureViewDimension::e2D;
  res->material_view = res->material_texture.CreateView(&view);
  res->material_baked = baked && res->material_view;
  return res->material_view != nullptr;
}

/**
 * 1x1 flat stand-in so @binding(13) is never unbound before the bake arrives — the same trick
 * createFlatMaterialMapTexture() plays on the TS side. The shader reads u.mapParams.y (0 here) and
 * uses the contract roughness fallback instead.
 */
bool bind_flat_material_map(Resources* res, const GpuContext& ctx) {
  const uint8_t flat[4] = {
      128,
      128,
      static_cast<uint8_t>(kAuthoredMetalRoughness * 255.0f + 0.5f),
      255,
  };
  return bind_material_map(res, make_rgba_texture(ctx, flat, 1, 1), /*baked=*/false);
}

bool bind_placeholder_tile(Resources* res, const GpuContext& ctx) {
  static const uint8_t white[4] = {255, 255, 255, 255};
  res->texture_ready = false;
  return bind_block_tile(res, ctx, make_rgba_texture(ctx, white, 1, 1), 1);
}

}  // namespace

bool resources_create(Resources* res, const GpuContext& ctx) {
  *res = Resources{};
  res->vertex_buffer =
      make_buffer(ctx, wgpu::BufferUsage::Vertex, sizeof(kCubeVertices), kCubeVertices);
  res->index_buffer =
      make_buffer(ctx, wgpu::BufferUsage::Index, sizeof(kCubeIndices), kCubeIndices);
  res->instance_buffer =
      make_buffer(ctx, wgpu::BufferUsage::Vertex, sizeof(BlockInstance) * kMaxInstances, nullptr);
  res->block_uniforms = make_buffer(ctx, wgpu::BufferUsage::Uniform, sizeof(UniformData), nullptr);
  res->post_uniforms =
      make_buffer(ctx, wgpu::BufferUsage::Uniform, sizeof(PostProcessUniformData), nullptr);

  wgpu::SamplerDescriptor post_sampler;
  post_sampler.magFilter = wgpu::FilterMode::Linear;
  post_sampler.minFilter = wgpu::FilterMode::Linear;
  post_sampler.mipmapFilter = wgpu::MipmapFilterMode::Nearest;
  res->post_sampler = ctx.device.CreateSampler(&post_sampler);

  return res->vertex_buffer && res->index_buffer && res->instance_buffer && res->block_uniforms &&
         res->post_uniforms && res->post_sampler && bind_placeholder_tile(res, ctx) &&
         bind_flat_material_map(res, ctx);
}

bool resources_set_block_texture(Resources* res, const GpuContext& ctx, const uint8_t* data,
                                 int width, int height) {
  wgpu::Texture texture =
      make_rgba_texture(ctx, data, static_cast<uint32_t>(width), static_cast<uint32_t>(height));
  if (!texture || !bind_block_tile(res, ctx, std::move(texture), 1)) {
    bind_placeholder_tile(res, ctx);
    return false;
  }
  res->texture_ready = true;
  return true;
}

bool resources_set_material_map(Resources* res, const GpuContext& ctx, const uint8_t* data,
                                int width, int height) {
  if (bind_material_map(
          res,
          make_rgba_texture(ctx, data, static_cast<uint32_t>(width), static_cast<uint32_t>(height)),
          /*baked=*/true)) {
    return true;
  }
  bind_flat_material_map(res, ctx);
  return false;
}

}  // namespace tetris::gpu

#endif  // TETRIS_ENABLE_WEBGPU
