// WebGPU-only translation unit: empty without TETRIS_ENABLE_WEBGPU (Canvas2D-only build).
#if defined(TETRIS_ENABLE_WEBGPU)

#include "gpu/pipelines.h"

#include "block_bindings.h"
#include "generated/authored_block_uniforms.h"
#include "generated/shader_sources.h"
#include "instance_builder.h"
#include "uniform_packing.h"

namespace tetris::gpu {

std::string compose_authored_block_wgsl() {
  std::string out;
  out += tetris::kAuthoredBlockUniformsWgsl;
  out += "\n";
  out += tetris::shaders::kSharedPbrCoreWgsl;
  out += "\n";
  out += tetris::shaders::kSharedAuthoredMaterialWgsl;
  out += "\n";
  out += tetris::shaders::kSharedAuthoredGlassWgsl;
  out += "\n";
  out += tetris::shaders::kAuthoredBlockWgsl;
  return out;
}

std::string compose_post_wgsl() {
  return std::string(tetris::shaders::kSharedHdrOutputWgsl) + "\n" +
         tetris::shaders::kPostprocessWgsl;
}

namespace {

wgpu::ShaderModule make_shader(const GpuContext& ctx, const std::string& code) {
  wgpu::ShaderSourceWGSL wgsl;
  wgsl.code = code.c_str();
  wgpu::ShaderModuleDescriptor desc;
  desc.nextInChain = &wgsl;
  return ctx.device.CreateShaderModule(&desc);
}

void set_attribute(wgpu::VertexAttribute* attr, wgpu::VertexFormat format, uint64_t offset,
                   uint32_t shader_location) {
  attr->format = format;
  attr->offset = offset;
  attr->shaderLocation = shader_location;
}

wgpu::BindGroupLayoutEntry layout_entry(uint32_t binding, wgpu::ShaderStage visibility) {
  wgpu::BindGroupLayoutEntry entry;
  entry.binding = binding;
  entry.visibility = visibility;
  return entry;
}

wgpu::BindGroupLayoutEntry texture_entry(uint32_t binding) {
  wgpu::BindGroupLayoutEntry entry = layout_entry(binding, wgpu::ShaderStage::Fragment);
  entry.texture.sampleType = wgpu::TextureSampleType::Float;
  entry.texture.viewDimension = wgpu::TextureViewDimension::e2D;
  return entry;
}

wgpu::BindGroupLayoutEntry sampler_entry(uint32_t binding, wgpu::SamplerBindingType type) {
  wgpu::BindGroupLayoutEntry entry = layout_entry(binding, wgpu::ShaderStage::Fragment);
  entry.sampler.type = type;
  return entry;
}

wgpu::BindGroupLayout make_block_layout(const GpuContext& ctx) {
  wgpu::BindGroupLayoutEntry entries[6];
  entries[0] =
      layout_entry(kBlockBindingUniforms, wgpu::ShaderStage::Vertex | wgpu::ShaderStage::Fragment);
  entries[0].buffer.type = wgpu::BufferBindingType::Uniform;
  entries[0].buffer.minBindingSize = sizeof(UniformData);
  entries[1] = texture_entry(kBlockBindingTextureColor);
  entries[2] = sampler_entry(kBlockBindingSamplerColor, wgpu::SamplerBindingType::Filtering);
  entries[3] = texture_entry(kBlockBindingTextureMask);
  // Nearest-only mask sampler: NonFiltering, so a filtering sampler can never be bound over the
  // baked alpha and reintroduce the halo TS avoids.
  entries[4] = sampler_entry(kBlockBindingSamplerMask, wgpu::SamplerBindingType::NonFiltering);
  entries[5] = texture_entry(kBlockBindingMaterialMap);

  wgpu::BindGroupLayoutDescriptor desc;
  desc.entryCount = 6;
  desc.entries = entries;
  return ctx.device.CreateBindGroupLayout(&desc);
}

wgpu::BindGroupLayout make_post_layout(const GpuContext& ctx) {
  wgpu::BindGroupLayoutEntry entries[3];
  entries[0] = layout_entry(0, wgpu::ShaderStage::Fragment);
  entries[0].buffer.type = wgpu::BufferBindingType::Uniform;
  entries[1] = sampler_entry(1, wgpu::SamplerBindingType::Filtering);
  entries[2] = texture_entry(2);

  wgpu::BindGroupLayoutDescriptor desc;
  desc.entryCount = 3;
  desc.entries = entries;
  return ctx.device.CreateBindGroupLayout(&desc);
}

wgpu::PipelineLayout make_pipeline_layout(const GpuContext& ctx, const wgpu::BindGroupLayout& bgl) {
  wgpu::PipelineLayoutDescriptor desc;
  desc.bindGroupLayoutCount = 1;
  desc.bindGroupLayouts = &bgl;
  return ctx.device.CreatePipelineLayout(&desc);
}

bool create_post_pipeline(Pipelines* pipes, const GpuContext& ctx) {
  const wgpu::ShaderModule shader = make_shader(ctx, compose_post_wgsl());
  if (!shader) return false;
  pipes->post_layout = make_post_layout(ctx);

  wgpu::ColorTargetState target;
  target.format = ctx.format;

  wgpu::FragmentState fragment;
  fragment.module = shader;
  fragment.entryPoint = "fs_main";
  fragment.targetCount = 1;
  fragment.targets = &target;

  wgpu::RenderPipelineDescriptor desc;
  desc.layout = make_pipeline_layout(ctx, pipes->post_layout);
  desc.vertex.module = shader;
  desc.vertex.entryPoint = "vs_main";
  desc.fragment = &fragment;
  pipes->post = ctx.device.CreateRenderPipeline(&desc);
  return pipes->post != nullptr;
}

bool create_block_pipeline(Pipelines* pipes, const GpuContext& ctx) {
  const wgpu::ShaderModule shader = make_shader(ctx, compose_authored_block_wgsl());
  if (!shader) return false;
  pipes->block_layout = make_block_layout(ctx);

  // Mesh buffer: pos(3) normal(3) uv(2). Instance buffer: pos(3) colour(4).
  wgpu::VertexAttribute mesh_attrs[3];
  set_attribute(&mesh_attrs[0], wgpu::VertexFormat::Float32x3, 0, 0);
  set_attribute(&mesh_attrs[1], wgpu::VertexFormat::Float32x3, 12, 1);
  set_attribute(&mesh_attrs[2], wgpu::VertexFormat::Float32x2, 24, 2);
  wgpu::VertexAttribute instance_attrs[2];
  set_attribute(&instance_attrs[0], wgpu::VertexFormat::Float32x3, 0, 3);
  set_attribute(&instance_attrs[1], wgpu::VertexFormat::Float32x4, 12, 4);

  wgpu::VertexBufferLayout buffers[2];
  buffers[0].stepMode = wgpu::VertexStepMode::Vertex;
  buffers[0].arrayStride = 8 * sizeof(float);
  buffers[0].attributeCount = 3;
  buffers[0].attributes = mesh_attrs;
  buffers[1].stepMode = wgpu::VertexStepMode::Instance;
  buffers[1].arrayStride = sizeof(BlockInstance);
  buffers[1].attributeCount = 2;
  buffers[1].attributes = instance_attrs;

  // Premultiplied-alpha blending, matching the canvas alphaMode.
  wgpu::BlendState blend;
  blend.color = {wgpu::BlendOperation::Add, wgpu::BlendFactor::One,
                 wgpu::BlendFactor::OneMinusSrcAlpha};
  blend.alpha = {wgpu::BlendOperation::Add, wgpu::BlendFactor::One,
                 wgpu::BlendFactor::OneMinusSrcAlpha};

  wgpu::DepthStencilState depth;
  depth.format = wgpu::TextureFormat::Depth24Plus;
  depth.depthWriteEnabled = wgpu::OptionalBool::True;
  depth.depthCompare = wgpu::CompareFunction::Less;

  wgpu::ColorTargetState target;
  target.format = ctx.format;
  target.blend = &blend;

  wgpu::FragmentState fragment;
  fragment.module = shader;
  fragment.entryPoint = "fs_main";
  fragment.targetCount = 1;
  fragment.targets = &target;

  wgpu::RenderPipelineDescriptor desc;
  desc.layout = make_pipeline_layout(ctx, pipes->block_layout);
  desc.vertex.module = shader;
  desc.vertex.entryPoint = "vs_main";
  desc.vertex.bufferCount = 2;
  desc.vertex.buffers = buffers;
  desc.primitive.cullMode = wgpu::CullMode::Back;
  desc.primitive.frontFace = wgpu::FrontFace::CCW;
  desc.depthStencil = &depth;
  desc.fragment = &fragment;
  pipes->block = ctx.device.CreateRenderPipeline(&desc);
  return pipes->block != nullptr;
}

}  // namespace

bool pipelines_create(Pipelines* pipes, const GpuContext& ctx) {
  *pipes = Pipelines{};
  return create_block_pipeline(pipes, ctx) && create_post_pipeline(pipes, ctx);
}

wgpu::BindGroup make_block_bind_group(const GpuContext& ctx, const Pipelines& pipes,
                                      const Resources& res) {
  // Binding indices come from block_bindings.h and match the TS renderer's numbering — resources
  // TS has and this path does not are left as holes.
  wgpu::BindGroupEntry entries[6];
  entries[0].binding = kBlockBindingUniforms;
  entries[0].buffer = res.block_uniforms;
  entries[0].size = sizeof(UniformData);
  entries[1].binding = kBlockBindingTextureColor;
  entries[1].textureView = res.block_color_view;
  entries[2].binding = kBlockBindingSamplerColor;
  entries[2].sampler = res.block_color_sampler;
  entries[3].binding = kBlockBindingTextureMask;
  entries[3].textureView = res.block_mask_view;
  entries[4].binding = kBlockBindingSamplerMask;
  entries[4].sampler = res.block_mask_sampler;
  entries[5].binding = kBlockBindingMaterialMap;
  entries[5].textureView = res.material_view;

  wgpu::BindGroupDescriptor desc;
  desc.layout = pipes.block_layout;
  desc.entryCount = 6;
  desc.entries = entries;
  return ctx.device.CreateBindGroup(&desc);
}

wgpu::BindGroup make_post_bind_group(const GpuContext& ctx, const Pipelines& pipes,
                                     const Resources& res, const wgpu::TextureView& offscreen) {
  wgpu::BindGroupEntry entries[3];
  entries[0].binding = 0;
  entries[0].buffer = res.post_uniforms;
  entries[0].size = sizeof(PostProcessUniformData);
  entries[1].binding = 1;
  entries[1].sampler = res.post_sampler;
  entries[2].binding = 2;
  entries[2].textureView = offscreen;

  wgpu::BindGroupDescriptor desc;
  desc.layout = pipes.post_layout;
  desc.entryCount = 3;
  desc.entries = entries;
  return ctx.device.CreateBindGroup(&desc);
}

}  // namespace tetris::gpu

#endif  // TETRIS_ENABLE_WEBGPU
