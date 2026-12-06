/**
 * Enhanced Reactive Video Background System
 * 6 new premium backgrounds with extended speed control, glitch overlay, and dynamic tinting
 */

import { videoLogger } from '../utils/logger.js';
import { frameDecay, frameLerp, frameScale } from '../utils/frameRate.js';
import { resolveVideoUrl } from '../config/videoConfig.js';
import { probeVideoAvailability, resolveLevelVideoSrc } from './videoManifest.js';

// Video background library - maps bg1.mp4–bg15.mp4 across 15 level tiers
export const VIDEO_BACKGROUNDS = {
  // Level 0-1: Cyber Liquid Metal
  cyberLiquidMetal: {
    id: 'cyber_liquid_metal',
    name: 'Cyber Liquid Metal',
    src: './assets/video/bg1.mp4',
    fallbackSrc: '',
    style: 'flowing-mercury',
    baseParams: { brightness: 1.1, contrast: 1.2, saturation: 0.8 },
    hasSeaCreature: false
  },

  // Level 2-3: Abstract Data Stream
  abstractDataStream: {
    id: 'abstract_data_stream',
    name: 'Abstract Data Stream',
    src: './assets/video/bg2.mp4',
    fallbackSrc: './assets/video/bg1.mp4',
    style: 'matrix-data',
    baseParams: { brightness: 0.9, contrast: 1.1, saturation: 1.3 },
    hasSeaCreature: false
  },

  // Level 4-5: Neon Grid
  neonGrid: {
    id: 'neon_grid',
    name: 'Neon Grid',
    src: './assets/video/bg3.mp4',
    fallbackSrc: './assets/video/bg1.mp4',
    style: 'retro-grid',
    baseParams: { brightness: 1.0, contrast: 1.3, saturation: 1.5 },
    hasSeaCreature: false
  },

  // Level 6: Volumetric Fog
  volumetricFog: {
    id: 'volumetric_fog',
    name: 'Volumetric Fog',
    src: './assets/video/bg4.mp4',
    fallbackSrc: './assets/video/bg1.mp4',
    style: 'atmospheric-fog',
    baseParams: { brightness: 0.85, contrast: 1.0, saturation: 0.9 },
    hasSeaCreature: false
  },

  // Level 7: Plasma Storm
  plasmaStorm: {
    id: 'plasma_storm',
    name: 'Plasma Storm',
    src: './assets/video/bg5.mp4',
    fallbackSrc: './assets/video/bg1.mp4',
    style: 'plasma-energy',
    baseParams: { brightness: 1.1, contrast: 1.3, saturation: 1.4 },
    hasSeaCreature: false
  },

  // Level 8: Crystal Void
  crystalVoid: {
    id: 'crystal_void',
    name: 'Crystal Void',
    src: './assets/video/bg6.mp4',
    fallbackSrc: './assets/video/bg1.mp4',
    style: 'crystal-space',
    baseParams: { brightness: 1.0, contrast: 1.2, saturation: 1.1 },
    hasSeaCreature: false
  },

  // Level 9: Glitch Field
  glitchField: {
    id: 'glitch_field',
    name: 'Glitch Field',
    src: './assets/video/bg7.mp4',
    fallbackSrc: './assets/video/bg1.mp4',
    style: 'digital-corruption',
    baseParams: { brightness: 1.0, contrast: 1.4, saturation: 1.2 },
    hasSeaCreature: false
  },

  // Level 10: Solar Flare
  solarFlare: {
    id: 'solar_flare',
    name: 'Solar Flare',
    src: './assets/video/bg8.mp4',
    fallbackSrc: './assets/video/bg1.mp4',
    style: 'solar-energy',
    baseParams: { brightness: 1.2, contrast: 1.3, saturation: 1.4 },
    hasSeaCreature: false
  },

  // Level 11: Nebula Drift
  nebulaDrift: {
    id: 'nebula_drift',
    name: 'Nebula Drift',
    src: './assets/video/bg9.mp4',
    fallbackSrc: './assets/video/bg1.mp4',
    style: 'cosmic-nebula',
    baseParams: { brightness: 1.0, contrast: 1.1, saturation: 1.5 },
    hasSeaCreature: false
  },

  // Level 12: Quantum Foam
  quantumFoam: {
    id: 'quantum_foam',
    name: 'Quantum Foam',
    src: './assets/video/bg10.mp4',
    fallbackSrc: './assets/video/bg1.mp4',
    style: 'quantum-field',
    baseParams: { brightness: 0.95, contrast: 1.2, saturation: 1.3 },
    hasSeaCreature: false
  },

  // Level 13: Void Fracture
  voidFracture: {
    id: 'void_fracture',
    name: 'Void Fracture',
    src: './assets/video/bg11.mp4',
    fallbackSrc: './assets/video/bg1.mp4',
    style: 'void-rift',
    baseParams: { brightness: 0.9, contrast: 1.4, saturation: 1.1 },
    hasSeaCreature: false
  },

  // Level 14: Aurora Surge
  auroraSurge: {
    id: 'aurora_surge',
    name: 'Aurora Surge',
    src: './assets/video/bg12.mp4',
    fallbackSrc: './assets/video/bg1.mp4',
    style: 'aurora-borealis',
    baseParams: { brightness: 1.1, contrast: 1.2, saturation: 1.6 },
    hasSeaCreature: false
  },

  // Level 15: Holographic Particles
  holographicParticles: {
    id: 'holographic_particles',
    name: 'Holographic Particles',
    src: './assets/video/bg13.mp4',
    fallbackSrc: './assets/video/bg1.mp4',
    style: 'holographic-depth',
    baseParams: { brightness: 1.2, contrast: 1.1, saturation: 1.4 },
    hasSeaCreature: false
  },

  // Level 16: Cosmic Rift
  cosmicRift: {
    id: 'cosmic_rift',
    name: 'Cosmic Rift',
    src: './assets/video/bg14.mp4',
    fallbackSrc: './assets/video/bg1.mp4',
    style: 'cosmic-rift',
    baseParams: { brightness: 1.0, contrast: 1.3, saturation: 1.2 },
    hasSeaCreature: false
  },

  // Level 17+: Bioluminescent Cave
  bioluminescentCave: {
    id: 'bioluminescent_cave',
    name: 'Bioluminescent Cave',
    src: './assets/video/bg15.mp4',
    fallbackSrc: './assets/video/bg1.mp4',
    style: 'underwater-bioluminescent',
    baseParams: {
      brightness: 0.95,
      contrast: 1.15,
      saturation: 1.4,
      creaturePulse: 1.0,
      causticIntensity: 0.6,
      godRayStrength: 0.8
    },
    hasSeaCreature: true,
    creatureParams: {
      swimSpeed: 1.0,
      pulseFrequency: 0.5,
      reactionRadius: 0.3
    }
  }
};

export type VideoBackgroundKey = keyof typeof VIDEO_BACKGROUNDS;

export interface VideoEffect {
  name: string;
  apply(video: HTMLVideoElement, intensity: number): void;
}

export class ReactiveVideoBackground {
  /** Every listener below and the rAF loop live exactly as long as this background; see {@link dispose}. */
  private readonly lifetime = new AbortController();
  private rafId = 0;
  private disposed = false;

  videoElement: HTMLVideoElement;
  secondaryVideo: HTMLVideoElement;
  glitchOverlay: HTMLDivElement; // NEW: Glitch overlay element
  parentElement: HTMLElement;
  
  // Playback state - ENHANCED: Extended range 0.3x - 2.5x
  basePlaybackRate: number = 1.0;
  targetPlaybackRate: number = 1.0;
  currentPlaybackRate: number = 1.0;
  minPlaybackRate: number = 0.3;  // NEW: Slower slow-mo
  maxPlaybackRate: number = 2.5;  // NEW: Faster speed ramp
  
  // Effects state
  brightness: number = 1.0;
  saturation: number = 1.0;
  contrast: number = 1.0;
  hue: number = 0;
  sepia: number = 0;           // NEW: Sepia tint
  invert: number = 0;          // NEW: Invert effect
  glitchIntensity: number = 0;
  
  // NEW: Dynamic tinting based on gameplay
  comboTint: number = 0;       // 0-1 intensity based on combo
  tSpinTint: boolean = false;  // Cyan flash for T-spins
  
  // Crossfade state
  isCrossfading: boolean = false;
  crossfadeProgress: number = 0;
  crossfadeDuration: number = 1.0;
  
  // Event triggers
  private isSlowMotion: boolean = false;
  private slowMotionTimer: number = 0;
  private reversePlayback: boolean = false;
  
  // Video sources for different levels/themes
  videoSources: string[] = [];
  currentLevel: number = 0;
  currentTheme: string = 'imageSampled';
  
  // NEW: Track current background config
  currentBackground: VideoBackgroundKey | null = null;

  // Aurora procedural background mode (new shader category)
  // Registered here and activates automatically for the 'future' theme.
  // Wave parameters are advanced using game time passed via uniform from the render loop.
  auroraActive: boolean = false;
  auroraParams: { time: number; speed: number; intensity: number } = {
    time: 0,
    speed: 0.42,
    intensity: 1.0
  };

  // Register/activate aurora background mode for the future theme
  setAuroraForTheme(theme: string): void {
    this.auroraActive = (theme === 'future');
    if (this.auroraActive) {
      this.auroraParams.time = 0;
      // Future theme gets the beautiful moving aurora curtains instead of video
    }
  }

  // Advance aurora wave parameters using game time (called each frame with uniform time)
  advanceAurora(time: number): void {
    if (this.auroraActive) {
      this.auroraParams.time = time;
      // Speed and intensity can be modulated here if needed based on game state
    }
  }

  // WebGPU video support
  private useWebGPUVideo: boolean = false;
  private videoTexture: GPUExternalTexture | null = null;
  private device: GPUDevice | null = null;

  // Video playback state
  isVideoPlaying: boolean = false;
  /** When false, skip MP4 loads and rely on procedural GPU background. */
  videosEnabled: boolean = true;
  private availableFiles: Set<string> = new Set();
  private assetsReady: boolean = false;
  private preloadVideo: HTMLVideoElement | null = null;
  private preloadedSrc: string | null = null;
  private preloadedLevel: number = -1;
  /** Procedural shader always drawn under video to avoid black flashes. */
  readonly proceduralUnderlay: boolean = true;
  
  // NEW: Sea creature state for bioluminescent level
  seaCreatureIntensity: number = 0;     // Current creature reactivity (0-1)
  seaCreaturePulse: number = 0;         // Gentle pulse accumulator
  isSeaCreatureLevel: boolean = false;  // Whether current level has creature
  creatureSwimOffset: number = 0;       // Simulated creature position offset

  constructor(parentElement: HTMLElement, width: number, height: number) {
    this.parentElement = parentElement;
    
    // Primary video element
    this.videoElement = this.createVideoElement();
    this.secondaryVideo = this.createVideoElement();
    this.glitchOverlay = this.createGlitchOverlay(); // NEW
    
    parentElement.appendChild(this.videoElement);
    parentElement.appendChild(this.secondaryVideo);
    parentElement.appendChild(this.glitchOverlay);
    
    this.updatePosition(width, height);
    
    // Probe manifest / HEAD — fresh clones without MP4s use procedural only
    void this.initializeAssets();

    // Setup animation loop for smooth effects
    this.animate(performance.now());
  }

  /** Probe which MP4s exist; disables video path when none are reachable. */
  async initializeAssets(): Promise<void> {
    if (this.assetsReady) return;
    this.availableFiles = await probeVideoAvailability();
    this.videosEnabled = this.availableFiles.size > 0;
    this.assetsReady = true;
    if (!this.videosEnabled) {
      this.isVideoPlaying = false;
      this.videoElement.style.display = 'none';
      this.secondaryVideo.style.display = 'none';
      videoLogger.info('No level videos found — procedural background active');
    }
  }

  whenAssetsReady(): Promise<void> {
    return this.initializeAssets();
  }

  private resolveSrcForLevel(level: number): string | null {
    if (!this.videosEnabled) return null;
    return resolveLevelVideoSrc(level, this.availableFiles);
  }

  /** Warm the next level clip during play to avoid transition hitches. */
  preloadForLevel(level: number): void {
    if (!this.videosEnabled) return;
    const nextLevel = Math.min(level + 1, 14);
    const src = this.resolveSrcForLevel(nextLevel);
    if (!src || src === this.preloadedSrc) return;

    if (!this.preloadVideo) {
      this.preloadVideo = document.createElement('video');
      this.preloadVideo.muted = true;
      this.preloadVideo.playsInline = true;
      this.preloadVideo.preload = 'auto';
      this.preloadVideo.crossOrigin = 'anonymous';
      this.preloadVideo.style.display = 'none';
      this.parentElement.appendChild(this.preloadVideo);
    }
    this.preloadedLevel = nextLevel;
    this.preloadedSrc = src;
    this.preloadVideo.src = src;
    this.preloadVideo.load();
  }

  private createVideoElement(): HTMLVideoElement {
    const { signal } = this.lifetime;
    const video = document.createElement('video');
    video.autoplay = true;
    video.loop = true;
    video.muted = true;
    video.playsInline = true;
    video.crossOrigin = 'anonymous';
    video.style.position = 'absolute';
    video.style.zIndex = '1';
    video.style.objectFit = 'cover';
    video.style.transition = 'filter 0.1s ease-out';
    video.style.opacity = '0';
    
    // Attempt play on canplaythrough to satisfy autoplay policies
    video.addEventListener('canplaythrough', () => {
      video.play().catch(() => {
        // If autoplay is still blocked, retry on first user gesture
        const playOnInteraction = () => {
          video.play().catch(() => {});
        };
        document.addEventListener('click', playOnInteraction, { once: true, signal });
        document.addEventListener('keydown', playOnInteraction, { once: true, signal });
      });
    }, { signal });

    video.addEventListener('error', () => {
      videoLogger.warn('Failed to load video, using procedural fallback');
      const currentSrc = video.src;
      const bgKey = this.getBackgroundForLevel(this.currentLevel);
      const bgConfig = VIDEO_BACKGROUNDS[bgKey];
      const fallbackRel = bgConfig?.fallbackSrc;
      if (bgConfig && fallbackRel && currentSrc !== resolveVideoUrl(fallbackRel)) {
        videoLogger.info('Attempting fallback...');
        video.style.display = '';
        video.src = resolveVideoUrl(fallbackRel);
        video.load();
      } else {
        video.style.display = 'none';
        this.isVideoPlaying = false;
      }
    }, { signal });
    
    video.addEventListener('playing', () => {
      video.style.opacity = '1';
      this.isVideoPlaying = true;
    }, { signal });
    
    video.addEventListener('pause', () => {
      if (this.videoElement.paused && this.secondaryVideo.paused) {
        this.isVideoPlaying = false;
      }
    }, { signal });
    
    video.addEventListener('ended', () => {
      if (this.videoElement.paused && this.secondaryVideo.paused) {
        this.isVideoPlaying = false;
      }
    }, { signal });
    
    return video;
  }

  // NEW: Create glitch overlay element
  private createGlitchOverlay(): HTMLDivElement {
    const overlay = document.createElement('div');
    overlay.style.position = 'absolute';
    overlay.style.zIndex = '1';
    overlay.style.pointerEvents = 'none';
    overlay.style.opacity = '0';
    overlay.style.background = `
      repeating-linear-gradient(
        0deg,
        transparent,
        transparent 2px,
        rgba(255, 0, 0, 0.1) 2px,
        rgba(255, 0, 0, 0.1) 4px
      )
    `;
    overlay.style.mixBlendMode = 'overlay';
    return overlay;
  }

  updatePosition(width: number, height: number): void {
    const portalHeight = height * 0.9;
    const portalWidth = portalHeight * 0.5;
    const centerX = (width - portalWidth) / 2;
    const centerY = (height - portalHeight) / 2;

    [this.videoElement, this.secondaryVideo].forEach(video => {
      video.style.left = `${centerX}px`;
      video.style.top = `${centerY}px`;
      video.style.width = `${portalWidth}px`;
      video.style.height = `${portalHeight}px`;
      video.style.boxShadow = '0 0 50px rgba(0, 200, 255, 0.3)';
      video.style.borderRadius = '8px';
    });
    
    // NEW: Update glitch overlay position
    this.glitchOverlay.style.left = `${centerX}px`;
    this.glitchOverlay.style.top = `${centerY}px`;
    this.glitchOverlay.style.width = `${portalWidth}px`;
    this.glitchOverlay.style.height = `${portalHeight}px`;
    this.glitchOverlay.style.borderRadius = '8px';
  }

  // NEW: Get background key for level - maps all 15 bg videos across level tiers
  private getBackgroundForLevel(level: number): VideoBackgroundKey {
    // Map levels to individual video files
    // Using a clamp to ensure we don't exceed bg15
    const videoIndex = Math.min(level + 1, 15);
    const dynamicKey = `level${videoIndex}` as VideoBackgroundKey;

    // Fallback to library defaults if specific level key isn't in VIDEO_BACKGROUNDS
    if (VIDEO_BACKGROUNDS[dynamicKey]) return dynamicKey;

    // Original tier logic fallback
    if (level >= 7) return 'plasmaStorm';
    if (level >= 6) return 'volumetricFog';
    if (level >= 4) return 'neonGrid';
    if (level >= 2) return 'abstractDataStream';
    return 'cyberLiquidMetal';
  }

  // ENHANCED: Set video sources using new background library
  setVideoSources(sources: string[]): void {
    // If sources provided, use them; otherwise use library
    if (sources && sources.length > 0) {
      this.videoSources = sources.filter(src => src);
    } else {
      // Use library defaults
      this.videoSources = Object.values(VIDEO_BACKGROUNDS).map(bg => bg.src);
    }
  }

  setWebGPUDevice(device: GPUDevice | null) {
    this.device = device;
    this.externalTextureProbe = 'unknown';
    this.useWebGPUVideo = !!device && typeof device.importExternalTexture === 'function';

    // If WebGPU video is available, we keep the DOM elements hidden and use GPU compositing.
    const displayMode = this.useWebGPUVideo ? 'none' : 'block';
    this.videoElement.style.display = displayMode;
    this.secondaryVideo.style.display = displayMode;
  }

  /**
   * importExternalTexture reports most failures (e.g. a decoder frame that cannot back a texture)
   * as asynchronous validation errors, not exceptions, so a try/catch alone never falls back and the
   * invalid texture poisons every bind group and command buffer that uses it. The first import is
   * therefore probed inside a validation error scope; no external texture is handed to the renderer
   * until that probe passes, and a failed probe switches to the DOM <video> for good.
   */
  private externalTextureProbe: 'unknown' | 'pending' | 'ok' | 'failed' = 'unknown';

  private fallBackToDomVideo(reason: unknown): void {
    videoLogger.warn('WebGPU external video texture unavailable, falling back to DOM video', reason);
    this.externalTextureProbe = 'failed';
    this.useWebGPUVideo = false;
    this.videoTexture = null;
    this.videoElement.style.display = 'block';
    this.secondaryVideo.style.display = 'block';
  }

  private probeExternalTexture(device: GPUDevice): void {
    this.externalTextureProbe = 'pending';
    try {
      device.pushErrorScope('validation');
      device.importExternalTexture({ source: this.videoElement });
      void device.popErrorScope().then(
        (error) => {
          if (error) this.fallBackToDomVideo(error.message);
          else this.externalTextureProbe = 'ok';
        },
        (e: unknown) => this.fallBackToDomVideo(e),
      );
    } catch (e) {
      void device.popErrorScope().catch(() => null);
      this.fallBackToDomVideo(e);
    }
  }

  getExternalVideoTexture(): GPUExternalTexture | null {
    if (!this.useWebGPUVideo || !this.device || !this.videoElement || this.videoElement.paused) {
      return null;
    }

    if (this.videoElement.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
      return null;
    }

    if (this.externalTextureProbe === 'unknown') this.probeExternalTexture(this.device);
    if (this.externalTextureProbe !== 'ok') return null;

    try {
      this.videoTexture = this.device.importExternalTexture({ source: this.videoElement });
      return this.videoTexture;
    } catch (e) {
      this.fallBackToDomVideo(e);
      return null;
    }
  }

  isUsingWebGPUVideo(): boolean {
    return this.useWebGPUVideo && !!this.videoTexture;
  }

  isVideoReadyForWebGPU(): boolean {
    return !!this.device && this.useWebGPUVideo && !this.videoElement.paused && this.videoElement.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA;
  }

  // ENHANCED: Update for level with smooth crossfade and background selection
  updateForLevel(level: number, instant: boolean = false): void {
    this.currentLevel = level;
    this.preloadForLevel(level);

    if (this.currentTheme === 'future') {
      this.setAuroraForTheme('future');
    }

    const bgKey = this.getBackgroundForLevel(level);
    const bgConfig = VIDEO_BACKGROUNDS[bgKey];
    if (!bgConfig) return;

    this.brightness = bgConfig.baseParams?.brightness ?? 1.0;
    this.contrast = bgConfig.baseParams?.contrast ?? 1.0;
    this.saturation = bgConfig.baseParams?.saturation ?? 1.0;

    const newSrc = this.resolveSrcForLevel(level) ?? resolveVideoUrl(bgConfig.src);
    if (!this.videosEnabled) return;

    const resolvedNew = new URL(newSrc, location.href).href;
    const currentSrc = this.videoElement.src || '';
    if (currentSrc === resolvedNew) return;

    this.currentBackground = bgKey;
    this.isSeaCreatureLevel = bgConfig.hasSeaCreature ?? false;
    if (this.isSeaCreatureLevel) {
      this.seaCreaturePulse = (bgConfig.baseParams as { creaturePulse?: number }).creaturePulse ?? 1.0;
    }

    // Use preloaded element when available for hitch-free swaps
    if (
      this.preloadVideo &&
      this.preloadedLevel === level &&
      this.preloadedSrc === newSrc &&
      this.preloadVideo.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
    ) {
      this.swapToPreloaded(instant);
      return;
    }

    if (instant) {
      this.videoElement.style.display = '';
      this.videoElement.src = newSrc;
      this.videoElement.load();
    } else {
      this.startCrossfade(newSrc);
    }
  }

  private swapToPreloaded(instant: boolean): void {
    if (!this.preloadVideo || !this.preloadedSrc) return;
    const pre = this.preloadVideo;
    this.videoElement.style.display = '';
    this.videoElement.src = this.preloadedSrc;
    this.videoElement.load();
    void this.videoElement.play().catch(() => {});
    if (!instant) {
      this.videoElement.style.opacity = '1';
    }
    pre.src = '';
    this.preloadedSrc = null;
    this.preloadedLevel = -1;
  }

  private startCrossfade(newSrc: string): void {
    if (this.isCrossfading) return;

    this.isCrossfading = true;
    this.crossfadeProgress = 0;

    this.secondaryVideo.style.display = '';
    this.secondaryVideo.src = newSrc;
    this.secondaryVideo.load();

    const maxWaitMs = 2000;
    const started = performance.now();

    const beginFade = () => {
      const fadeInterval = setInterval(() => {
        this.crossfadeProgress += 0.08;

        if (this.crossfadeProgress >= 1) {
          clearInterval(fadeInterval);
          this.videoElement.style.display = '';
          this.videoElement.src = newSrc;
          this.videoElement.load();
          void this.videoElement.play().catch(() => {});
          this.secondaryVideo.style.opacity = '0';
          this.videoElement.style.opacity = '1';
          this.isCrossfading = false;
          this.crossfadeProgress = 0;
        } else {
          this.videoElement.style.opacity = String(Math.max(0.15, 1 - this.crossfadeProgress));
          this.secondaryVideo.style.opacity = String(this.crossfadeProgress);
        }
      }, 40);
    };

    const onReady = () => {
      if (this.secondaryVideo.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
        void this.secondaryVideo.play().catch(() => {});
        beginFade();
      }
    };

    this.secondaryVideo.onplaying = onReady;
    this.secondaryVideo.oncanplay = onReady;

    const waitTimer = setInterval(() => {
      if (this.secondaryVideo.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
        clearInterval(waitTimer);
        onReady();
      } else if (performance.now() - started > maxWaitMs) {
        clearInterval(waitTimer);
        this.isCrossfading = false;
        videoLogger.warn('Crossfade timed out — keeping current clip');
      }
    }, 50);
  }

  // ENHANCED GAMEPLAY REACTIVITY

  onLineClear(lines: number, combo: number, isTSpin: boolean, isAllClear: boolean): void {
    // ENHANCED: Speed ramp 0.3x - 2.5x based on line count and combo
    const speedBoost = 1.0 + (lines * 0.4) + (combo * 0.15);
    this.targetPlaybackRate = Math.min(speedBoost, this.maxPlaybackRate);
    
    // Visual effects
    this.saturation = 1.0 + (lines * 0.25);
    this.brightness = 1.0 + (lines * 0.12);
    
    // NEW: Combo tint intensifies with higher combos
    this.comboTint = Math.min(1.0, combo * 0.15);
    
    // NEW: Sea creature reactions for bioluminescent level
    if (this.isSeaCreatureLevel) {
      // Speed ramp - creature swims faster on clears
      this.seaCreatureIntensity = Math.min(1.0, lines * 0.3 + combo * 0.1);
      // Creature pulse on combo
      this.seaCreaturePulse += combo * 0.2;
    }
    
    if (isTSpin || isAllClear) {
      // ENHANCED: Slower slow-motion (0.3x)
      this.triggerSlowMotion(0.3, 0.4);
    }
    
    if (isAllClear) {
      this.glitchIntensity = 1.0;
      this.invert = 0.5; // NEW: Flash invert
    }
    
    // Decay effects over time
    setTimeout(() => {
      this.saturation = VIDEO_BACKGROUNDS[this.currentBackground || 'cyberLiquidMetal']?.baseParams.saturation || 1.0;
      this.brightness = VIDEO_BACKGROUNDS[this.currentBackground || 'cyberLiquidMetal']?.baseParams.brightness || 1.0;
      this.comboTint = 0;
      this.invert = 0;
    }, 600);
  }

  onTSpin(): void {
    // ENHANCED: Extreme slow-motion (0.25x)
    this.triggerSlowMotion(0.25, 0.5);
    this.hue = 180; // Cyan shift
    this.tSpinTint = true; // NEW: Enable T-spin tint
    this.glitchIntensity = 0.6;
    
    // NEW: Sea creature slow-motion + gentle reverse for bioluminescent level
    if (this.isSeaCreatureLevel) {
      this.triggerSlowMotion(0.15, 0.8); // Even slower for dreamy effect
      // Gentle reverse after slow-mo
      setTimeout(() => {
        this.triggerReverse(0.4);
      }, 400);
    }
    
    setTimeout(() => { 
      this.hue = 0; 
      this.tSpinTint = false;
    }, 800);
  }

  onPerfectClear(): void {
    // ENHANCED: Longer reverse playback
    this.triggerReverse(0.8);
    this.glitchIntensity = 1.0;
    this.saturation = 2.2;
    this.invert = 0.3;
    this.sepia = 0.2;
    
    setTimeout(() => { 
      this.saturation = VIDEO_BACKGROUNDS[this.currentBackground || 'cyberLiquidMetal']?.baseParams.saturation || 1.0;
      this.invert = 0;
      this.sepia = 0;
    }, 1000);
  }

  onLevelUp(): void {
    // ENHANCED: Faster speed burst
    this.targetPlaybackRate = this.maxPlaybackRate; // 2.5x
    this.brightness = 1.6;
    this.contrast = 1.4;
    this.saturation = 1.6;
    this.comboTint = 0.5;
    
    // Trigger crossfade to new background if level changed tiers
    this.updateForLevel(this.currentLevel);
    
    setTimeout(() => {
      this.targetPlaybackRate = 1.0;
      this.brightness = VIDEO_BACKGROUNDS[this.currentBackground || 'cyberLiquidMetal']?.baseParams.brightness || 1.0;
      this.contrast = VIDEO_BACKGROUNDS[this.currentBackground || 'cyberLiquidMetal']?.baseParams.contrast || 1.0;
      this.saturation = VIDEO_BACKGROUNDS[this.currentBackground || 'cyberLiquidMetal']?.baseParams.saturation || 1.0;
      this.comboTint = 0;
    }, 2000);
  }

  onGameOver(): void {
    this.targetPlaybackRate = 0.15;
    this.saturation = 0.0;
    this.contrast = 0.4;
    this.sepia = 0.5;
    this.invert = 0.2;
  }

  // ENHANCED: Trigger slow motion with configurable rate
  triggerSlowMotion(rate: number, duration: number): void {
    this.isSlowMotion = true;
    this.slowMotionTimer = duration;
    this.basePlaybackRate = Math.max(this.minPlaybackRate, rate);
  }

  // ENHANCED: Trigger reverse with configurable duration
  triggerReverse(duration: number): void {
    this.reversePlayback = true;
    setTimeout(() => {
      this.reversePlayback = false; 
    }, duration * 1000);
  }

  // ENHANCED: Apply CSS filters with glitch overlay and dynamic tinting
  private applyFilters(): void {
    // Build dynamic color tint based on combo/T-spin
    let tintFilter = '';
    if (this.comboTint > 0) {
      // Orange/red tint for high combos
      const r = Math.floor(255 * this.comboTint);
      tintFilter += ` drop-shadow(0 0 ${10 * this.comboTint}px rgb(${r}, 100, 0))`;
    }
    if (this.tSpinTint) {
      // Cyan tint for T-spins
      tintFilter += ` drop-shadow(0 0 15px rgb(0, 255, 255))`;
    }
    
    const filterString = `
      brightness(${this.brightness}) 
      saturate(${this.saturation}) 
      contrast(${this.contrast})
      hue-rotate(${this.hue}deg)
      sepia(${this.sepia})
      invert(${this.invert})
      ${tintFilter}
    `;
    
    this.videoElement.style.filter = filterString;
    if (this.isCrossfading) {
      this.secondaryVideo.style.filter = filterString;
    }
    
    // NEW: Update glitch overlay
    if (this.glitchIntensity > 0) {
      this.glitchOverlay.style.opacity = String(this.glitchIntensity * 0.3);
      this.glitchOverlay.style.transform = `translateX(${Math.random() * 4 - 2}px)`;
    } else {
      this.glitchOverlay.style.opacity = '0';
    }
  }

  /**
   * Stop the animation loop, drop every listener (video events and the autoplay-retry hooks on
   * `document`) and take the elements out of the page. Without this a disposed view's background kept
   * animating, forever, behind whatever replaced it. Idempotent.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    this.lifetime.abort();
    for (const video of [this.videoElement, this.secondaryVideo, this.preloadVideo]) {
      if (!video) continue;
      video.pause();
      video.removeAttribute('src'); // release the media resource, not just the element
      video.load();
      video.remove();
    }
    this.preloadVideo = null;
    this.glitchOverlay.remove();
  }

  /** rAF timestamp of the previous `animate()` step; 0 until the first one. */
  private lastAnimateMs = 0;

  // ENHANCED: Animation loop with extended playback range
  //
  // Every constant below was tuned per 60 Hz frame; `dt` (the real time since the last step, clamped to
  // 100 ms so a background tab does not decay everything at once) turns them into curves in seconds,
  // so a 144 Hz display plays the same video effects as a 60 Hz one (see utils/frameRate.ts).
  private animate(nowMs: number): void {
    if (this.disposed) return;
    const dt = this.lastAnimateMs > 0 ? Math.min(Math.max((nowMs - this.lastAnimateMs) / 1000, 0), 0.1) : 1 / 60;
    this.lastAnimateMs = nowMs;
    const frames = frameScale(dt);

    // Smooth playback rate transition
    const rateDiff = this.targetPlaybackRate - this.currentPlaybackRate;
    this.currentPlaybackRate += rateDiff * frameLerp(0.08, dt); // Slightly smoother
    
    // Clamp to extended range
    this.currentPlaybackRate = Math.max(this.minPlaybackRate, 
      Math.min(this.maxPlaybackRate, this.currentPlaybackRate));
    
    // Apply slow motion override
    let finalRate = this.currentPlaybackRate;
    if (this.isSlowMotion) {
      finalRate = this.basePlaybackRate;
      this.slowMotionTimer -= dt; // seconds
      if (this.slowMotionTimer <= 0) {
        this.isSlowMotion = false;
        this.basePlaybackRate = 1.0;
      }
    }
    
    // Apply reverse
    if (this.reversePlayback) {
      finalRate = -Math.abs(finalRate);
    }
    
    // Set playback rate (with safety clamp)
    const safeRate = Math.max(-this.maxPlaybackRate, Math.min(this.maxPlaybackRate, finalRate));
    if (this.videoElement.playbackRate !== safeRate) {
      this.videoElement.playbackRate = safeRate;
    }
    
    // Handle reverse playback by seeking
    if (this.reversePlayback && this.videoElement.currentTime > 0.1) {
      this.videoElement.currentTime -= 0.04 * frames; // ~25fps reverse
    }
    
    // Decay target rate back to normal
    this.targetPlaybackRate = Math.max(1.0, this.targetPlaybackRate * frameDecay(0.992, dt));
    
    // Decay glitch
    this.glitchIntensity *= frameDecay(0.94, dt);
    if (this.glitchIntensity < 0.01) this.glitchIntensity = 0;
    
    // Decay combo tint
    this.comboTint *= frameDecay(0.97, dt);
    if (this.comboTint < 0.01) this.comboTint = 0;
    
    // Decay invert/sepia
    this.invert *= frameDecay(0.95, dt);
    this.sepia *= frameDecay(0.95, dt);

    // Advance aurora wave parameters with game time (for the auroraBackground shader when active for future theme)
    const currentTime = performance.now() / 1000.0;
    this.advanceAurora(currentTime);
    
    // NEW: Sea creature gentle pulse and intensity decay for bioluminescent level
    if (this.isSeaCreatureLevel) {
      // Gentle breathing pulse
      const time = performance.now() / 1000;
      const breathing = Math.sin(time * 0.5) * 0.1 + 0.9;
      this.seaCreaturePulse = breathing + this.seaCreatureIntensity * 0.3;
      
      // Decay creature intensity
      this.seaCreatureIntensity *= frameDecay(0.96, dt);
      if (this.seaCreatureIntensity < 0.01) this.seaCreatureIntensity = 0;
      
      // Simulate creature swim offset
      this.creatureSwimOffset += 0.016 * frames * (1 + this.seaCreatureIntensity);
    }
    
    // Apply filters
    this.applyFilters();
    
    this.rafId = requestAnimationFrame((t) => this.animate(t));
  }

  // ENHANCED: Get video suggestions with level mapping
  static getVideoSuggestions(): { id: string; name: string; style: string; levelRange: string; hasCreature?: boolean }[] {
    return [
      { id: 'cyber_liquid_metal', name: 'Cyber Liquid Metal', style: 'Flowing mercury with neon edge detection', levelRange: '0-1' },
      { id: 'abstract_data_stream', name: 'Abstract Data Stream', style: 'Matrix-like falling data with color cycling', levelRange: '2-3' },
      { id: 'neon_grid', name: 'Neon Grid', style: 'Retro-futuristic perspective grid with pulsing lines', levelRange: '4-5' },
      { id: 'volumetric_fog', name: 'Volumetric Fog', style: 'Deep atmospheric fog with light shafts', levelRange: '6' },
      // NEW: Bioluminescent cave with reactive sea creature
      { id: 'bioluminescent_cave', name: 'Bioluminescent Cave', style: 'Dreamy underwater cave with reactive sea creature', levelRange: '7+', hasCreature: true },
    ];
  }
}

export default ReactiveVideoBackground;

/** Wait for manifest probe, then bind theme sources and level (no-op when no MP4s). */
export function applyReactiveVideoSources(
  background: ReactiveVideoBackground | null | undefined,
  levelVideos: string[] | undefined,
  level: number,
  instant = true,
): void {
  if (!background || !levelVideos?.length) return;
  void background.whenAssetsReady().then(() => {
    if (!background.videosEnabled) return;
    background.setVideoSources(levelVideos);
    background.updateForLevel(level, instant);
  });
}
