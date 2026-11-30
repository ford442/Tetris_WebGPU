// WebGPU-only translation unit: empty without TETRIS_ENABLE_WEBGPU (Canvas2D-only build).
#if defined(TETRIS_ENABLE_WEBGPU)

#include "gpu/frame.h"

#include <string.h>

namespace tetris::gpu {

namespace {

constexpr wgpu::Color kClearTransparent = {0.0, 0.0, 0.0, 0.0};
constexpr uint32_t kCopyRowAlignment = 256;  // bytesPerRow of a texture->buffer copy

wgpu::Texture make_target(const GpuContext& ctx, wgpu::TextureFormat format,
                          wgpu::TextureUsage usage) {
  wgpu::TextureDescriptor desc;
  desc.size = {static_cast<uint32_t>(ctx.width), static_cast<uint32_t>(ctx.height), 1};
  desc.format = format;
  desc.usage = usage;
  return ctx.device.CreateTexture(&desc);
}

void encode_block_pass(const wgpu::CommandEncoder& encoder, const RenderTargets& targets,
                       const Pipelines& pipes, const Resources& res, const FrameBindings& bindings,
                       int instance_count, bool draw_blocks) {
  wgpu::RenderPassColorAttachment color;
  color.view = targets.scene_view;
  color.loadOp = wgpu::LoadOp::Clear;
  color.storeOp = wgpu::StoreOp::Store;
  color.clearValue = kClearTransparent;

  wgpu::RenderPassDepthStencilAttachment depth;
  depth.view = targets.depth_view;
  depth.depthLoadOp = wgpu::LoadOp::Clear;
  depth.depthStoreOp = wgpu::StoreOp::Store;
  depth.depthClearValue = 1.0f;

  wgpu::RenderPassDescriptor desc;
  desc.colorAttachmentCount = 1;
  desc.colorAttachments = &color;
  desc.depthStencilAttachment = &depth;

  wgpu::RenderPassEncoder pass = encoder.BeginRenderPass(&desc);
  if (draw_blocks && instance_count > 0) {
    pass.SetPipeline(pipes.block);
    pass.SetBindGroup(0, bindings.block);
    pass.SetVertexBuffer(0, res.vertex_buffer);
    pass.SetVertexBuffer(1, res.instance_buffer);
    pass.SetIndexBuffer(res.index_buffer, wgpu::IndexFormat::Uint16);
    pass.DrawIndexed(36, static_cast<uint32_t>(instance_count));
  }
  pass.End();
}

void encode_post_pass(const wgpu::CommandEncoder& encoder, const wgpu::TextureView& target,
                      const Pipelines& pipes, const FrameBindings& bindings) {
  wgpu::RenderPassColorAttachment color;
  color.view = target;
  color.loadOp = wgpu::LoadOp::Clear;
  color.storeOp = wgpu::StoreOp::Store;
  color.clearValue = kClearTransparent;

  wgpu::RenderPassDescriptor desc;
  desc.colorAttachmentCount = 1;
  desc.colorAttachments = &color;

  wgpu::RenderPassEncoder pass = encoder.BeginRenderPass(&desc);
  pass.SetPipeline(pipes.post);
  pass.SetBindGroup(0, bindings.post);
  pass.Draw(3);
  pass.End();
}

}  // namespace

bool targets_create(RenderTargets* targets, const GpuContext& ctx) {
  *targets = RenderTargets{};
  targets->depth =
      make_target(ctx, wgpu::TextureFormat::Depth24Plus, wgpu::TextureUsage::RenderAttachment);
  targets->scene = make_target(
      ctx, ctx.format, wgpu::TextureUsage::RenderAttachment | wgpu::TextureUsage::TextureBinding);
  if (!targets->depth || !targets->scene) return false;
  targets->depth_view = targets->depth.CreateView();
  targets->scene_view = targets->scene.CreateView();

  if (ctx.offscreen) {
    targets->present = make_target(
        ctx, ctx.format, wgpu::TextureUsage::RenderAttachment | wgpu::TextureUsage::CopySrc);
    if (!targets->present) return false;
    targets->present_view = targets->present.CreateView();
  }
  return targets->depth_view && targets->scene_view;
}

bool frame_submit(const GpuContext& ctx, const RenderTargets& targets, const Pipelines& pipes,
                  const Resources& res, const FrameBindings& bindings, int instance_count,
                  bool draw_blocks) {
  wgpu::SurfaceTexture surface_texture;
  wgpu::TextureView post_target = targets.present_view;
  if (!ctx.offscreen) {
    ctx.surface.GetCurrentTexture(&surface_texture);
    if (surface_texture.status != wgpu::SurfaceGetCurrentTextureStatus::SuccessOptimal &&
        surface_texture.status != wgpu::SurfaceGetCurrentTextureStatus::SuccessSuboptimal) {
      return false;
    }
    post_target = surface_texture.texture.CreateView();
  }

  wgpu::CommandEncoder encoder = ctx.device.CreateCommandEncoder();
  encode_block_pass(encoder, targets, pipes, res, bindings, instance_count, draw_blocks);
  encode_post_pass(encoder, post_target, pipes, bindings);
  wgpu::CommandBuffer commands = encoder.Finish();
  ctx.queue.Submit(1, &commands);

  // No wgpuSurfacePresent: emdawnwebgpu aborts on it ("use requestAnimationFrame via html5.h"). A
  // browser canvas presents implicitly when the task that drew into it ends, and every
  // render_frame() call comes from the TS view's requestAnimationFrame loop.
  return true;
}

void capture_begin(const GpuContext& ctx, const RenderTargets& targets, Capture* capture) {
  capture->state = Capture::State::Failed;
  capture->rgba.clear();
  const bool eight_bit = ctx.format == wgpu::TextureFormat::BGRA8Unorm ||
                         ctx.format == wgpu::TextureFormat::RGBA8Unorm;
  if (!ctx.offscreen || !targets.present || !eight_bit) return;

  const uint32_t width = static_cast<uint32_t>(ctx.width);
  const uint32_t height = static_cast<uint32_t>(ctx.height);
  const uint32_t padded_row =
      (width * 4u + kCopyRowAlignment - 1u) / kCopyRowAlignment * kCopyRowAlignment;
  const uint64_t size = static_cast<uint64_t>(padded_row) * height;

  wgpu::BufferDescriptor buffer_desc;
  buffer_desc.usage = wgpu::BufferUsage::CopyDst | wgpu::BufferUsage::MapRead;
  buffer_desc.size = size;
  capture->staging = ctx.device.CreateBuffer(&buffer_desc);
  if (!capture->staging) return;

  wgpu::TexelCopyTextureInfo source;
  source.texture = targets.present;
  wgpu::TexelCopyBufferInfo destination;
  destination.buffer = capture->staging;
  destination.layout.bytesPerRow = padded_row;
  destination.layout.rowsPerImage = height;
  const wgpu::Extent3D extent = {width, height, 1};

  wgpu::CommandEncoder encoder = ctx.device.CreateCommandEncoder();
  encoder.CopyTextureToBuffer(&source, &destination, &extent);
  wgpu::CommandBuffer commands = encoder.Finish();
  ctx.queue.Submit(1, &commands);

  capture->width = ctx.width;
  capture->height = ctx.height;
  capture->state = Capture::State::Pending;
  const bool swap_rb = ctx.format == wgpu::TextureFormat::BGRA8Unorm;
  // `capture` outlives the callback: the renderer owns it and only destroys it with the context.
  capture->staging.MapAsync(
      wgpu::MapMode::Read, 0, size, wgpu::CallbackMode::AllowSpontaneous,
      [capture, width, height, padded_row, swap_rb](wgpu::MapAsyncStatus status, wgpu::StringView) {
        if (status != wgpu::MapAsyncStatus::Success) {
          capture->state = Capture::State::Failed;
          if (capture->on_done) capture->on_done(static_cast<int>(capture->state));
          return;
        }
        const uint8_t* mapped = static_cast<const uint8_t*>(
            capture->staging.GetConstMappedRange(0, static_cast<size_t>(padded_row) * height));
        capture->rgba.resize(static_cast<size_t>(width) * height * 4u);
        for (uint32_t y = 0; y < height; ++y) {
          const uint8_t* src = mapped + static_cast<size_t>(y) * padded_row;
          uint8_t* dst = capture->rgba.data() + static_cast<size_t>(y) * width * 4u;
          memcpy(dst, src, static_cast<size_t>(width) * 4u);
          if (swap_rb) {
            for (uint32_t x = 0; x < width; ++x) {
              const uint8_t b = dst[x * 4u];
              dst[x * 4u] = dst[x * 4u + 2u];
              dst[x * 4u + 2u] = b;
            }
          }
        }
        capture->staging.Unmap();
        capture->state = Capture::State::Ready;
        if (capture->on_done) capture->on_done(static_cast<int>(capture->state));
      });
}

}  // namespace tetris::gpu

#endif  // TETRIS_ENABLE_WEBGPU
