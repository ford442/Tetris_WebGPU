// WebGPU-only translation unit: empty without TETRIS_ENABLE_WEBGPU (Canvas2D-only build).
#if defined(TETRIS_ENABLE_WEBGPU)

#include "gpu/context.h"

#include <emscripten/console.h>
#include <emscripten/emscripten.h>

#include "surface_selector.h"

namespace tetris::gpu {

namespace {

// The EM_JS bodies are JavaScript, not C++ — clang-format would turn `===` into `== =`.
// clang-format off
EM_JS(int, js_preferred_surface_is_rgba, (), {
  if (typeof navigator === 'undefined' || !navigator.gpu ||
      typeof navigator.gpu.getPreferredCanvasFormat !== 'function') {
    return 0;
  }
  return navigator.gpu.getPreferredCanvasFormat() === 'rgba8unorm' ? 1 : 0;
});

/**
 * HDR output is requested by TS through module options (`tetrisHdrOutput`, `tetrisHdrPeak`):
 * TS owns the policy (?hdr, Settings, display capability), C++ only honours the outcome.
 */
EM_JS(int, js_hdr_requested, (), {
  return (typeof Module !== 'undefined' && Module['tetrisHdrOutput']) ? 1 : 0;
});

EM_JS(double, js_hdr_peak, (), {
  const peak = (typeof Module !== 'undefined') ? Module['tetrisHdrPeak'] : 0;
  return (typeof peak === 'number' && peak > 1) ? peak : 1.4;
});

/** `?present=offscreen` (tests/diagnostics): TS sets `tetrisPresentOffscreen` on the module options. */
EM_JS(int, js_present_offscreen, (), {
  return (typeof Module !== 'undefined' && Module['tetrisPresentOffscreen']) ? 1 : 0;
});

/**
 * Try the extended-range configuration on the canvas context first, entirely inside JS where a
 * thrown TypeError is caught — an exception escaping into wasm would hard-fail the boot. Returns
 * 1 only when getConfiguration() reads back toneMapping 'extended' on rgba16float: WebIDL drops a
 * dictionary member a browser doesn't know, so the read-back is the only proof it was accepted.
 * The real surface is configured right after by context_configure_surface(), which overrides this.
 */
EM_JS(int, js_probe_hdr_surface, (const char* canvas_id), {
  try {
    const canvas = document.getElementById(UTF8ToString(canvas_id));
    const context = canvas && canvas.getContext('webgpu');
    const device = Module['preinitializedWebGPUDevice'];
    if (!context || !device || typeof context.getConfiguration !== 'function') return 0;
    context.configure({
      device: device,
      format: 'rgba16float',
      alphaMode: 'premultiplied',
      colorSpace: 'display-p3',
      toneMapping: { mode: 'extended' },
    });
    const applied = context.getConfiguration();
    return (applied && applied.format === 'rgba16float' && applied.toneMapping &&
            applied.toneMapping.mode === 'extended') ? 1 : 0;
  } catch (e) {
    return 0;
  }
});
// clang-format on

bool create_surface(GpuContext* ctx) {
  const std::string selector = css_selector_for_canvas_id(ctx->canvas_id);
  wgpu::EmscriptenSurfaceSourceCanvasHTMLSelector from_canvas;
  from_canvas.selector = selector.c_str();

  wgpu::SurfaceDescriptor desc;
  desc.nextInChain = &from_canvas;
  ctx->surface = ctx->instance.CreateSurface(&desc);
  return ctx->surface != nullptr;
}

}  // namespace

void context_configure_surface(GpuContext* ctx) {
  if (ctx->offscreen || !ctx->surface || !ctx->device) return;

  wgpu::SurfaceConfiguration cfg;
  cfg.device = ctx->device;
  cfg.format = ctx->format;
  cfg.usage = wgpu::TextureUsage::RenderAttachment;
  cfg.width = static_cast<uint32_t>(ctx->width);
  cfg.height = static_cast<uint32_t>(ctx->height);
  cfg.presentMode = wgpu::PresentMode::Fifo;
  cfg.alphaMode = wgpu::CompositeAlphaMode::Premultiplied;

  // Extended-range output: Display P3 + extended tone mapping (SDR chains nothing).
  wgpu::SurfaceColorManagement color_management;
  if (ctx->hdr == HdrState::Active) {
    color_management.colorSpace = wgpu::PredefinedColorSpace::DisplayP3;
    color_management.toneMappingMode = wgpu::ToneMappingMode::Extended;
    cfg.nextInChain = &color_management;
  }
  ctx->surface.Configure(&cfg);
}

bool context_init(GpuContext* ctx, const char* canvas_id, int width, int height) {
  *ctx = GpuContext{};
  ctx->canvas_id = canvas_id ? canvas_id : "";
  ctx->width = width > 0 ? width : 1;
  ctx->height = height > 0 ? height : 1;
  ctx->offscreen = js_present_offscreen() != 0;
  ctx->format = js_preferred_surface_is_rgba() ? wgpu::TextureFormat::RGBA8Unorm
                                               : wgpu::TextureFormat::BGRA8Unorm;
  ctx->hdr_peak = static_cast<float>(js_hdr_peak());

  if (js_hdr_requested()) {
    // Format and colour management must be settled before any pipeline or render target is built,
    // because they all follow ctx->format.
    if (js_probe_hdr_surface(ctx->canvas_id.c_str())) {
      ctx->hdr = HdrState::Active;
      ctx->format = wgpu::TextureFormat::RGBA16Float;
      emscripten_console_log("[cpp renderer] HDR output: rgba16float / display-p3 / extended");
    } else {
      ctx->hdr = HdrState::Rejected;
      emscripten_console_warn("[cpp renderer] HDR output requested but not accepted; using SDR");
    }
  }

  ctx->instance = wgpu::CreateInstance(nullptr);
  // The module option `preinitializedWebGPUDevice` is what TS passes; Acquire adopts the reference
  // emscripten_webgpu_get_device() hands over, so the RAII handle releases it exactly once.
  ctx->device = wgpu::Device::Acquire(emscripten_webgpu_get_device());
  if (!ctx->device) {
    emscripten_console_warn(
        "[cpp renderer] emscripten_webgpu_get_device() null - set preinitializedWebGPUDevice in "
        "TS");
    return false;
  }
  ctx->queue = ctx->device.GetQueue();

  if (!create_surface(ctx)) return false;
  context_configure_surface(ctx);
  return true;
}

}  // namespace tetris::gpu

#endif  // TETRIS_ENABLE_WEBGPU
