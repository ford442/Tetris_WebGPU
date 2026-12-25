import Game from "./src/game.js";
import { createView, getRendererPreference } from "./src/view/createView.js";
import type { IView } from "./src/view/IView.js";
import { showRendererBadge } from "./src/view/rendererBadge.js";
import { RENDER_CONTEXT_LOST_EVENT } from "./src/view/renderContext.js";
import Controller from "./src/controller.js";
import { installDeterministicRuntime } from "./src/deterministic.js";
import SoundManager from "./src/sound.js";
import { SubliminalReinforcement } from './src/effects/subliminalReinforcement.js';
import { GameClock } from './src/game/systems/game-clock.js';
import { initSettingsUI } from './src/settings/settingsUI.js';
import { inferQualityFromToggles, saveGameSettings } from './src/config/gameSettings.js';
import { WasmCore } from './src/wasm/WasmCore.js';
import { isTextureMaskLabRequested } from './src/dev/maskLabGate.js';
import { installMaterialDebugHotkey } from './src/dev/materialDebugHotkey.js';
import { loadAuthoredBlockTextureConfig } from "./src/webgpu/blockTexture.js";
import { parseGameModeId } from './src/game/modes/createGameMode.js';
import type { GameModeId } from './src/game/modes/types.js';
import { initReplayUI } from './src/replay/replayUI.js';
import { registerServiceWorker, detectDisplayMode } from './src/pwa/registerServiceWorker.js';
import { initOfflineBanner } from './src/pwa/offlineBanner.js';
import { initFullscreenButton } from './src/pwa/fullscreen.js';
import VersusController from './src/versus/VersusController.js';
import OnlineVersusController from './src/versus/OnlineVersusController.js';
import { createAppUI, initSettingsDrawer } from './src/ui/appUI.js';
import { initOnlineVersusUI, parseOnlineVersusUrl } from './src/ui/onlineVersusUI.js';
import { parseCpuVersusUrl } from './src/bot/url.js';
import { parseBotDifficulty } from './src/bot/difficulty.js';
import { initAnnouncer } from './src/a11y/announcer.js';
import { initKeyboardNavigation, enhanceControlAccessibility } from './src/a11y/keyboardNav.js';
import { switchPausedMode } from './src/a11y/modeSwitch.js';
import { watchReducedMotion } from './src/a11y/accessibility.js';
import { InputProfile } from './src/input/inputProfile.js';
import { InputDisplay } from './src/input/inputDisplay.js';
import type { ActionEvent, InputObserver } from './src/input/inputSource.js';
import { initGamepadMenuNav } from './src/input/menuNav.js';
import { initControlsUI } from './src/settings/controlsUI.js';
import { initControlsReference } from './src/ui/controlsReference.js';
import { hidePauseMenu } from './src/controller/hudBridge.js';

declare global {
  interface Window {
    game: Game;
    view: IView;
    controller: Controller;
    soundManager: SoundManager;
    subliminalReinforcement?: SubliminalReinforcement;
  }
}

// `?deterministic[&seed=N]`: seeded Math.random + frozen video background, for visual regression
// (src/deterministic.ts). Must run before anything draws a random number. Inert without the flag.
const deterministic = installDeterministicRuntime(window, window.location.search);

const uiContainer = document.getElementById('ui-container')!;

const ui = createAppUI(uiContainer);

// Styles are in css/style.css, we should probably update them too.

void (async () => {
  // Dev-only CPU tool for iterating on authored block texture masking.
  // localhost-only + `localStorage.tetris_texture_mask_lab='1'` (or `?masklab=1`).
  try {
    if (isTextureMaskLabRequested()) {
      // Lazy chunk: the lab (and its bakers) never ship in the main bundle's hot path.
      const { maybeInitTextureMaskLab } = await import('./src/dev/textureMaskLab.js');
      await maybeInitTextureMaskLab(uiContainer);
    }
  } catch (e) {
    console.warn('Texture Mask Lab init failed:', e);
  }

  try {
    await WasmCore.init();
  } catch (e) {
    console.warn("WASM failed to initialize in index.ts (continuing with JS fallback):", e);
  }

  // Must run before createView → preRender → loadBlockTexture (mask bake + shader defines).
  await loadAuthoredBlockTextureConfig();

  const game = new Game();
  if (deterministic) game.reset({ seed: deterministic.seed });
  const soundManager = new SoundManager();
  const nextPieceCtx = ui.nextCanvas.getContext('2d')!;
  const holdPieceCtx = ui.holdCanvas.getContext('2d')!;

  let view: Awaited<ReturnType<typeof createView>>;
  try {
    view = await createView(
        document.body,
        window.innerWidth,
        window.innerHeight,
        20,
        10,
        nextPieceCtx,
        holdPieceCtx
    );
  } catch (err) {
    // Fatal: the active WebGPU renderer (TS or cpp) couldn't get a device.
    // createView() has already shown the blocking overlay — see
    // src/webgpu/bootProbe.ts / fatalBootOverlay.ts and docs/webgpu-boot-probe.md.
    console.error('Tetris boot failed — WebGPU unavailable:', window.webgpuProbe ?? err);
    return;
  }

  console.info(`Tetris renderer: ${view.rendererName} (preference: ${getRendererPreference()})`);
  showRendererBadge(view);

  // Shift+M cycles albedo / metal / glass / roughness / normals / final on the
  // production shading path (src/dev/materialDebugHotkey.ts).
  installMaterialDebugHotkey(view);

  // Connect game to view for reactive events
  game.view = view;

  const settingsUI = initSettingsUI(view);

  // One live input profile (bindings, handling, gamepad) shared by every controller and the settings
  // UI; changes are persisted into GameSettings and apply on the next key event / sim tick.
  const inputProfile = new InputProfile(settingsUI.settings.controls);
  inputProfile.onChange((controls) => settingsUI.setControls(controls));
  initControlsReference(inputProfile, document.getElementById('controls-reference'));
  initControlsUI(inputProfile, document.getElementById('controls-settings'));

  initAnnouncer();
  initKeyboardNavigation();
  enhanceControlAccessibility();
  watchReducedMotion(settingsUI.settings, () => {
    settingsUI.applyCurrent();
    settingsUI.syncControls();
  });

  const applyAudioFromSettings = () => {
    const s = settingsUI.settings;
    soundManager.applyAudioSettings({
      mute: s.mute,
      sfxVolume: s.sfxVolume,
      musicVolume: s.musicVolume,
    });
    const musicSlider = document.getElementById('music-volume') as HTMLInputElement | null;
    const pauseMusicSlider = document.getElementById('pause-music-volume') as HTMLInputElement | null;
    const pauseSfxSlider = document.getElementById('pause-sfx-volume') as HTMLInputElement | null;
    const muteToggle = document.getElementById('pause-audio-mute') as HTMLInputElement | null;
    const musicVal = String(Math.round(s.musicVolume * 100));
    const sfxVal = String(Math.round(s.sfxVolume * 100));
    if (musicSlider) musicSlider.value = musicVal;
    if (pauseMusicSlider) pauseMusicSlider.value = musicVal;
    if (pauseSfxSlider) pauseSfxSlider.value = sfxVal;
    if (muteToggle) muteToggle.checked = s.mute;
  };
  applyAudioFromSettings();

  const persistAudioSettings = (patch: Partial<{ mute: boolean; sfxVolume: number; musicVolume: number }>) => {
    const next = { ...settingsUI.settings, ...patch };
    saveGameSettings(next);
    settingsUI.syncControls();
    soundManager.applyAudioSettings(patch);
  };

  // Initialize reactive music when sound manager is ready
  soundManager.onReady = () => {
    if (soundManager.audioContext && soundManager.masterGain) {
      view.initReactiveMusic?.(soundManager.audioContext, soundManager.masterGain);
      view.useReactiveMusic = true;
    }
  };
  // ===================================================================
  // Experimental: Positive Reinforcement Subliminal System
  // Loaded from localStorage (default true for the experimental phase).
  // The pause menu toggle (injected above) syncs this live.
  // ===================================================================
  const subliminalEnabled = localStorage.getItem('tetris_subliminal_enabled') !== 'false';
  // One pause-aware clock for the controller's rules ticks and every cooldown measured against them.
  const gameClock = new GameClock();
  const subliminal = new SubliminalReinforcement({
    clock: gameClock,
    enabled: subliminalEnabled,
    onStrongCue: () => {
      view.triggerNeonBloomFlashEffects?.(0.42);
      view.triggerBackgroundResonance?.(0.85, 280);
    }
  });
  window.subliminalReinforcement = subliminal;

  const controller = new Controller(game, view, view, soundManager, gameClock, inputProfile);

  // Input display: held / pressed actions on screen. Solo shows every press on one strip; versus
  // gives each player their own.
  const displayRoot = document.createElement('div');
  displayRoot.id = 'input-display-root';
  const display1 = new InputDisplay(document, 'P1');
  const display2 = new InputDisplay(document, 'P2');
  displayRoot.append(display1.element, display2.element);
  document.body.append(displayRoot);
  const syncInputDisplay = () => { displayRoot.hidden = !inputProfile.controls.showInputDisplay; };
  inputProfile.onChange(syncInputDisplay);
  syncInputDisplay();
  const soloObserver: InputObserver = {
    observe: (e: ActionEvent) => display1.observe(e),
    clear: () => display1.clear(),
  };
  const versusObserver: InputObserver = {
    observe: (e: ActionEvent) => (e.player === 1 ? display2 : display1).observe(e),
    clear: () => { display1.clear(); display2.clear(); },
  };
  controller.inputObserver = soloObserver;

  let versusController: VersusController | null = null;
  let onlineVersusController: OnlineVersusController | null = null;

  const activeController = () => {
    if (onlineVersusController?.isPlaying || onlineVersusController?.isPaused) return onlineVersusController;
    if (versusController?.isPlaying || versusController?.isPaused) return versusController;
    return controller;
  };

  // The renderer lost its GPU context (WebGL2 `webglcontextlost`): stop the match behind the view's
  // overlay. Resuming is refused until the view reports it has rebuilt (`IView.renderContextLost`).
  window.addEventListener(RENDER_CONTEXT_LOST_EVENT, () => activeController().pause());

  // The pad drives the menus whenever no board is being played (the game polls it itself in play).
  initGamepadMenuNav({
    isGameplayActive: () => {
      const active = activeController();
      return active.isPlaying && !active.isPaused;
    },
    getDeadzone: () => inputProfile.controls.gamepad.deadzone,
  });

  initSettingsDrawer(ui, () => {
    if (versusController?.isPlaying || versusController?.isPaused ||
        onlineVersusController?.isPlaying || onlineVersusController?.isPaused) return null;
    if (!controller.isPlaying) return () => {};
    controller.pause();
    return () => controller.resume();
  });

  const onlineUI = initOnlineVersusUI({
    getController: () => onlineVersusController,
  });

  const replayUI = initReplayUI({
    viewWebGPU: view,
    getCanvas: () => document.getElementById('canvas-webgpu') as HTMLCanvasElement | null,
  });

  controller.onReplayFinished = (file) => {
    replayUI.load(file);
  };

  document.getElementById('replay-open-btn')?.addEventListener('click', () => {
    if (controller.lastReplayFile) {
      replayUI.load(controller.lastReplayFile);
    } else if (!replayUI.loadFromStorage()) {
      console.warn('[Replay] no recording available yet — finish a run first');
    }
  });

  // Shared by viewGameEvents (e.g. game-over retry) across all renderer backends.
  (view as { game?: typeof game; controller?: typeof controller }).game = game;
  (view as { game?: typeof game; controller?: typeof controller }).controller = controller;

  // Wire the subliminal system into the controller for event-driven triggers
  // (line clears, T-spins, level ups, new high scores, background cadence).
  (controller as any).subliminal = subliminal;

  // Initialize high score display for current mode
  const savedMode = parseGameModeId(localStorage.getItem('tetris_game_mode'));
  const modeSelect = document.getElementById('game-mode-select') as HTMLSelectElement;
  const cpuSelect = document.getElementById('cpu-difficulty-select') as HTMLSelectElement | null;
  const syncCpuSelect = () => {
    if (cpuSelect) cpuSelect.style.display = modeSelect?.value === 'versus-cpu' ? '' : 'none';
  };
  if (cpuSelect) {
    cpuSelect.value = parseBotDifficulty(localStorage.getItem('tetris_cpu_difficulty')).id;
    cpuSelect.addEventListener('change', () => localStorage.setItem('tetris_cpu_difficulty', cpuSelect.value));
  }
  if (modeSelect) {
    modeSelect.value = savedMode;
    modeSelect.addEventListener('change', () => {
      syncCpuSelect();
      if (controller.isPlaying) return;
      game.setMode((modeSelect.value === 'versus-cpu' ? 'versus' : modeSelect.value) as GameModeId);
      controller.updateHighScoreDisplay();
      controller.updateModeHud();
    });
  }
  controller.updateHighScoreDisplay();
  controller.updateModeHud();

  let startGeneration = 0;
  document.getElementById('pause-mode-start')?.addEventListener('click', () => {
    const pauseMode = document.getElementById('pause-mode-select') as HTMLSelectElement | null;
    if (!pauseMode || !modeSelect) return;
    switchPausedMode(
      pauseMode.value,
      () => controller.stop(),
      () => versusController?.stop(),
      () => {
        onlineVersusController?.stop();
        onlineVersusController = null;
      },
      () => replayUI.stop(),
      (mode) => {
        modeSelect.value = mode;
        modeSelect.dispatchEvent(new Event('change', { bubbles: true }));
      },
      () => document.getElementById('start-button')?.click(),
    );
  });

  document.getElementById('start-button')!.addEventListener('click', () => {
      const generation = ++startGeneration;
      const mode = (modeSelect?.value || savedMode) as string;
      if (mode === 'online-versus') {
        if (onlineVersusController?.isPlaying && !onlineVersusController.isPaused) return;
        if (controller.isPlaying || controller.isPaused) controller.stop();
        if (versusController?.isPlaying || versusController?.isPaused) versusController.stop();
      } else if (mode === 'versus' || mode === 'versus-cpu') {
        if (versusController?.isPlaying && !versusController.isPaused &&
            versusController.hasCpu === (mode === 'versus-cpu')) return;
        if (controller.isPlaying || controller.isPaused) controller.stop();
        if (onlineVersusController) {
          onlineVersusController.stop();
          onlineVersusController = null;
        }
        if ((versusController?.isPlaying || versusController?.isPaused) &&
            versusController.hasCpu !== (mode === 'versus-cpu')) versusController.stop();
      } else {
        if (controller.isPlaying && !controller.isPaused) return;
        if (versusController?.isPlaying || versusController?.isPaused) versusController.stop();
        if (onlineVersusController) {
          onlineVersusController.stop();
          onlineVersusController = null;
        }
      }
      replayUI.stop();
      if (mode === 'online-versus') {
        if (!onlineVersusController) {
          const holdP2 = document.getElementById('hold-piece-canvas-p2') as HTMLCanvasElement;
          const nextP2 = document.getElementById('next-piece-canvas-p2') as HTMLCanvasElement;
          onlineVersusController = new OnlineVersusController(
            view,
            soundManager,
            holdPieceCtx,
            nextPieceCtx,
            holdP2.getContext('2d')!,
            nextP2.getContext('2d')!,
            {
              onRoomCode: (code) => onlineUI.setRoomCode(code),
              onPhaseChange: (phase) => onlineUI.setPhase(phase),
              onTransportMode: (mode) => onlineUI.setTransportMode(mode),
              onCountdown: (frames) => onlineUI.setCountdown(frames),
              onError: (msg) => onlineUI.setError(msg),
              onDesync: () => onlineUI.setError('Desync detected'),
              onDisconnected: () => onlineUI.setError('Opponent disconnected'),
            },
            'host',
            false,
            inputProfile,
          );
          onlineVersusController.inputObserver = soloObserver;
          (view as { controller?: OnlineVersusController }).controller = onlineVersusController;
          window.controller = onlineVersusController as unknown as Controller;
          onlineVersusController.updateModeHud();
        }
        (view as { controller?: OnlineVersusController }).controller = onlineVersusController;
        window.controller = onlineVersusController as unknown as Controller;
        onlineUI.show();
        onlineVersusController.play();
      } else if (mode === 'versus' || mode === 'versus-cpu') {
        if (!versusController) {
          const holdP2 = document.getElementById('hold-piece-canvas-p2') as HTMLCanvasElement;
          const nextP2 = document.getElementById('next-piece-canvas-p2') as HTMLCanvasElement;
          versusController = new VersusController(
            view,
            soundManager,
            holdPieceCtx,
            nextPieceCtx,
            holdP2.getContext('2d')!,
            nextP2.getContext('2d')!,
            inputProfile,
          );
          versusController.inputObserver = versusObserver;
          (view as { controller?: VersusController }).controller = versusController;
          window.controller = versusController as unknown as Controller;
          versusController.updateModeHud();
        }
        (view as { controller?: VersusController }).controller = versusController;
        window.controller = versusController as unknown as Controller;
        // vs CPU loads the bot wasm + Worker first; plain Local 2P resolves immediately.
        const vc = versusController;
        void vc
          .setCpu(mode === 'versus-cpu' ? (cpuSelect?.value ?? 'normal') : null)
          .catch((error: unknown) => {
            // No bot wasm (offline, blocked): play it as ordinary Local 2P instead of not starting at all.
            console.warn('[CPU] opponent unavailable, starting Local 2P:', error);
            return vc.setCpu(null);
          })
          .then(() => { if (generation === startGeneration) vc.play(); });
      } else {
        (view as { controller?: Controller }).controller = controller;
        window.controller = controller;
        if (!controller.isPlaying) {
          game.setMode(mode as GameModeId);
          controller.updateHighScoreDisplay();
          controller.updateModeHud();
        }
        controller.play();
      }
      (document.getElementById('start-button') as HTMLButtonElement).blur();
  });

  document.getElementById('pause-button')!.addEventListener('click', () => {
      activeController().togglePause();
      settingsUI.syncControls();
      applyAudioFromSettings();
      (document.getElementById('pause-button') as HTMLButtonElement).blur();
  });

  document.getElementById('glitch-button')!.addEventListener('click', (e) => {
      view.toggleGlitch?.();
      const btn = e.target as HTMLButtonElement;
      btn.textContent = view.useGlitch ? "FX: ON" : "FX: OFF";
      btn.blur();
  });

  document.getElementById('bloom-button')!.addEventListener('click', (e) => {
      view.toggleBloom?.();
      const btn = e.target as HTMLButtonElement;
      btn.textContent = view.bloomEnabled ? "BLOOM: ON" : "BLOOM: OFF";
      btn.blur();
  });

  document.getElementById('wire-button')!.addEventListener('click', (e) => {
      view.useWireframe = !view.useWireframe;
      const btn = e.target as HTMLButtonElement;
      btn.textContent = view.useWireframe ? "WIRE: ON" : "WIRE: OFF";
      // Notify materials system (the wireframe option lives in viewMaterials)
      if (typeof view.setWireframe === 'function') {
        view.setWireframe(view.useWireframe);
      }
      btn.blur();
  });

  const videoToggle = document.getElementById('video-toggle') as HTMLButtonElement;
  const settingsReactiveVideo = document.getElementById('settings-reactive-video') as HTMLInputElement | null;

  function updateVideoToggle(useVideo: boolean) {
    videoToggle.textContent = useVideo ? 'VIDEO: ON' : 'VIDEO: OFF';
    if (settingsReactiveVideo) settingsReactiveVideo.checked = useVideo;
  }

  updateVideoToggle(settingsUI.settings.reactiveVideo);

  videoToggle.addEventListener('click', () => {
    const next = !settingsUI.settings.reactiveVideo;
    settingsUI.settings.reactiveVideo = next;
    settingsUI.settings.quality = inferQualityFromToggles(settingsUI.settings);
    saveGameSettings(settingsUI.settings);
    view.applyGameSettings?.(settingsUI.settings);
    updateVideoToggle(next);
    videoToggle.blur();
  });

  document.getElementById('image-sampled-theme')!.addEventListener('click', (e) => {
      localStorage.removeItem('tetris_theme_class');
      localStorage.setItem('tetris_theme_class', 'image-sampled-theme');
      localStorage.setItem('tetris_theme_name', 'imageSampled');
      document.body.className = 'image-sampled-theme';
      view.setTheme('imageSampled');
      view.setMaterialTheme?.('imageSampled', 1);
      (e.target as HTMLButtonElement).blur();
  });

  // -------------------------------------------------------------------
  // Experimental Subliminal Toggle (pause menu)
  // -------------------------------------------------------------------
  const subliminalToggle = document.getElementById('subliminal-toggle') as HTMLInputElement | null;

  if (subliminalToggle) {
    // Initial sync (in case localStorage had explicit false)
    subliminalToggle.checked = subliminal.isEnabled();

    subliminalToggle.addEventListener('change', () => {
      subliminal.setEnabled(subliminalToggle.checked);
      // Persist is handled inside setEnabled
    });
  }

  // Music volume control
  const musicVolumeSlider = document.getElementById('music-volume') as HTMLInputElement;
  const pauseMusicVolumeSlider = document.getElementById('pause-music-volume') as HTMLInputElement;
  
  musicVolumeSlider?.addEventListener('input', (e) => {
    const volume = parseInt((e.target as HTMLInputElement).value) / 100;
    void soundManager.unlockAudio();
    persistAudioSettings({ musicVolume: volume });
    if (pauseMusicVolumeSlider) {
      pauseMusicVolumeSlider.value = (volume * 100).toString();
    }
  });

  pauseMusicVolumeSlider?.addEventListener('input', (e) => {
    const volume = parseInt((e.target as HTMLInputElement).value) / 100;
    void soundManager.unlockAudio();
    persistAudioSettings({ musicVolume: volume });
    if (musicVolumeSlider) {
      musicVolumeSlider.value = (volume * 100).toString();
    }
  });

  // Music toggle
  const musicToggleBtn = document.getElementById('music-toggle');
  musicToggleBtn?.addEventListener('click', () => {
    void soundManager.unlockAudio().then(() => {
      if (soundManager.musicManager.isMusicPlaying()) {
        soundManager.musicManager.pause();
        musicToggleBtn.textContent = 'PLAY MUSIC';
      } else {
        soundManager.musicManager.play();
        musicToggleBtn.textContent = 'PAUSE MUSIC';
      }
    });
  });

  // SFX volume control
  const pauseSfxVolumeSlider = document.getElementById('pause-sfx-volume') as HTMLInputElement;
  pauseSfxVolumeSlider?.addEventListener('input', (e) => {
    const volume = parseInt((e.target as HTMLInputElement).value) / 100;
    void soundManager.unlockAudio();
    persistAudioSettings({ sfxVolume: volume });
  });

  const pauseMuteToggle = document.getElementById('pause-audio-mute') as HTMLInputElement | null;
  pauseMuteToggle?.addEventListener('change', () => {
    void soundManager.unlockAudio();
    persistAudioSettings({ mute: pauseMuteToggle.checked });
  });

  // Pause menu buttons
  document.getElementById('resume-button')?.addEventListener('click', () => {
    activeController().resume();
  });

  document.getElementById('restart-button')?.addEventListener('click', () => {
    activeController().reset();
  });

  // Reach the header's mode picker and START without a mouse: hide the pause panel (the match stays
  // paused) and put focus on the picker. Left / right changes the mode, START (or the pad's Start) plays it.
  document.getElementById('menu-button')?.addEventListener('click', () => {
    hidePauseMenu();
    (document.getElementById('game-mode-select') as HTMLSelectElement | null)?.focus();
  });

  window.game = game;
  window.view = view;
  window.controller = controller;
  window.soundManager = soundManager;

  // Image-sampled blocks from block.png — clear any legacy theme/mode localStorage
  localStorage.removeItem('tetris_theme_class');
  localStorage.setItem('tetris_theme_class', 'image-sampled-theme');
  localStorage.setItem('tetris_theme_name', 'imageSampled');
  document.body.className = 'image-sampled-theme';
  view.setTheme('imageSampled');
  view.setMaterialTheme?.('imageSampled', 1);

  detectDisplayMode();
  initOfflineBanner();
  initFullscreenButton();
  registerServiceWorker();

  const cpuUrl = parseCpuVersusUrl(window.location.search);
  if (cpuUrl && modeSelect) {
    modeSelect.value = 'versus-cpu';
    if (cpuSelect) cpuSelect.value = cpuUrl.difficulty;
    syncCpuSelect();
    document.getElementById('start-button')?.click();
  }

  const onlineUrl = parseOnlineVersusUrl();
  if (onlineUrl) {
    if (modeSelect) modeSelect.value = 'online-versus';
    document.getElementById('start-button')?.click();
    if (onlineUrl.room) {
      setTimeout(() => {
        void onlineVersusController?.joinRoom(onlineUrl.room, onlineUrl.spectate);
        onlineUI.hide();
      }, 100);
    }
  }
})();
