#pragma once
/**
 * Host-test stand-in for <webgpu/webgpu.h> (the real one comes from the emdawnwebgpu
 * port and only exists under emcc). It declares exactly the subset block_sampler.h
 * touches, with the same names, so the descriptor logic compiles and runs natively.
 * The values are arbitrary: tests compare enum *names*, never numbers. The emcc build
 * is what proves these names exist upstream.
 */

#include <stdint.h>

typedef enum WGPUAddressMode { WGPUAddressMode_ClampToEdge = 1 } WGPUAddressMode;
typedef enum WGPUFilterMode {
  WGPUFilterMode_Nearest = 1,
  WGPUFilterMode_Linear = 2
} WGPUFilterMode;
typedef enum WGPUMipmapFilterMode {
  WGPUMipmapFilterMode_Nearest = 1,
  WGPUMipmapFilterMode_Linear = 2
} WGPUMipmapFilterMode;
typedef enum WGPUTextureFormat { WGPUTextureFormat_RGBA8Unorm = 1 } WGPUTextureFormat;
typedef enum WGPUTextureViewDimension { WGPUTextureViewDimension_2D = 1 } WGPUTextureViewDimension;

typedef struct WGPUSamplerDescriptor {
  WGPUAddressMode addressModeU;
  WGPUAddressMode addressModeV;
  WGPUAddressMode addressModeW;
  WGPUFilterMode magFilter;
  WGPUFilterMode minFilter;
  WGPUMipmapFilterMode mipmapFilter;
  float lodMinClamp;
  float lodMaxClamp;
  uint16_t maxAnisotropy;
} WGPUSamplerDescriptor;

typedef struct WGPUTextureViewDescriptor {
  WGPUTextureFormat format;
  WGPUTextureViewDimension dimension;
  uint32_t baseMipLevel;
  uint32_t mipLevelCount;
  uint32_t arrayLayerCount;
} WGPUTextureViewDescriptor;

/*
 * The real header's WGPU_*_INIT macros start from the spec defaults (maxAnisotropy = 1,
 * lodMaxClamp = 32, "undefined" enums). Same here, so a descriptor builder that forgets a field is
 * exercised the way it is in the wasm build.
 */
#define WGPU_SAMPLER_DESCRIPTOR_INIT                                                               \
  WGPUSamplerDescriptor {                                                                          \
    WGPUAddressMode_ClampToEdge, WGPUAddressMode_ClampToEdge, WGPUAddressMode_ClampToEdge,         \
        WGPUFilterMode_Nearest, WGPUFilterMode_Nearest, WGPUMipmapFilterMode_Nearest, 0.0f, 32.0f, \
        1                                                                                          \
  }
#define WGPU_TEXTURE_VIEW_DESCRIPTOR_INIT                              \
  WGPUTextureViewDescriptor {                                          \
    WGPUTextureFormat_RGBA8Unorm, WGPUTextureViewDimension_2D, 0, 1, 1 \
  }
