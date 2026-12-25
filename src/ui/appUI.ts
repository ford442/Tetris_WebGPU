import { initControlsReference } from './controlsReference.js';

export function createAppUI(container: HTMLElement): AppUIRefs {
// Create UI
  container.innerHTML = `
  <div class="header">
      <h1>TETRIS</h1>
      <div id="combo-display" class="combo-display">COMBO x0</div>
      <div id="tspin-indicator" class="tspin-indicator">⚡ T-SPIN READY ⚡</div>
  </div>

  <div class="main-layout">
      <div class="left-panel">
          <div class="panel-box hold-piece-container">
            <p class="panel-label">HOLD</p>
            <canvas id="hold-piece-canvas" width="80" height="80"></canvas>
          </div>

          <div class="panel-box mode-select-box">
            <p class="panel-label">MODE</p>
            <select id="game-mode-select" class="mode-select" aria-label="Game mode">
              <option value="marathon">Marathon</option>
              <option value="sprint">Sprint 40L</option>
              <option value="ultra">Ultra 2:00</option>
              <option value="cheese">Cheese Race</option>
              <option value="zen">Zen Practice</option>
              <option value="versus">Local 2P</option>
              <option value="versus-cpu">vs CPU</option>
              <option value="online-versus">Online 2P</option>
            </select>
            <select id="cpu-difficulty-select" class="mode-select" aria-label="CPU difficulty" style="display:none">
              <option value="easy">CPU: Easy</option>
              <option value="normal">CPU: Normal</option>
              <option value="hard">CPU: Hard</option>
              <option value="expert">CPU: Expert</option>
            </select>
            <p id="mode-label" class="mode-current-label">Marathon</p>
          </div>
          <div class="panel-box mode-hud-box" id="mode-hud-box">
            <p class="panel-label" id="mode-hud-primary-label">GOAL</p>
            <p id="mode-hud-primary-value" class="panel-value">Survive</p>
            <p class="panel-label mode-hud-secondary" id="mode-hud-secondary-label">TIME</p>
            <p id="mode-hud-secondary-value" class="panel-value mode-hud-secondary">0:00</p>
          </div>

           <div class="panel-box score-box">
            <p class="panel-label">SCORE</p>
            <p id="score" class="panel-value">0</p>
          </div>
          <div class="panel-box high-score-box">
            <p class="panel-label" id="high-score-label">HIGH SCORE</p>
            <p id="high-score" class="panel-value">-</p>
          </div>
           <div class="panel-box">
            <p class="panel-label">LINES</p>
            <p id="lines" class="panel-value">0</p>
          </div>
           <div class="panel-box" id="level-panel-box">
            <p class="panel-label">LEVEL</p>
            <p id="level" class="panel-value">0</p>
          </div>
      </div>

      <div class="right-panel">
          <div class="panel-box next-piece-container">
            <p class="panel-label">NEXT</p>
            <canvas id="next-piece-canvas" width="120" height="200"></canvas>
          </div>

          <div class="panel-box p2-panel hold-piece-container" style="display:none">
            <p class="panel-label">P2 HOLD</p>
            <canvas id="hold-piece-canvas-p2" width="80" height="80"></canvas>
          </div>
          <div class="panel-box p2-panel score-box" style="display:none">
            <p class="panel-label">P2 SCORE</p>
            <p id="score-p2" class="panel-value">0</p>
          </div>
          <div class="panel-box p2-panel" style="display:none">
            <p class="panel-label">P2 LINES</p>
            <p id="lines-p2" class="panel-value">0</p>
          </div>
          <div class="panel-box p2-panel next-piece-container" style="display:none">
            <p class="panel-label">P2 NEXT</p>
            <canvas id="next-piece-canvas-p2" width="120" height="120"></canvas>
          </div>

          <div class="control-buttons panel-box">
            <button id="start-button">START</button>
            <button id="pause-button">PAUSE</button>
            <button id="replay-open-btn">REPLAY</button>
            <button id="settings-button" type="button" aria-haspopup="dialog" aria-controls="settings-drawer">SETTINGS</button>
            <span id="settings-unavailable" class="settings-hint" role="status"></span>
          </div>
      </div>
  </div>

  <dialog id="settings-drawer" class="settings-drawer" aria-labelledby="settings-drawer-title">
    <div class="drawer-header">
      <h2 id="settings-drawer-title">Settings</h2>
      <button id="settings-close" type="button" aria-label="Close settings">CLOSE</button>
    </div>
    <p class="settings-hint">For graphics quality, accessibility and audio settings, pause the game.</p>
    <div class="drawer-toggles">
      <button id="glitch-button">FX: OFF</button>
      <button id="bloom-button">BLOOM: ON</button>
      <button id="wire-button">WIRE: OFF</button>
      <button id="video-toggle" class="toggle-btn">VIDEO: ON</button>
      <button id="image-sampled-theme" class="toggle-btn">HI-RES THEME</button>
    </div>
    <div class="panel-box music-controls">
      <p class="panel-label">MUSIC</p>
      <div class="volume-slider">
        <label for="music-volume">Vol:</label>
        <input type="range" id="music-volume" min="0" max="100" value="50">
      </div>
      <button id="music-toggle">PLAY MUSIC</button>
    </div>
  </dialog>

  <!-- Pause Menu Overlay -->
  <div id="pause-menu" class="pause-menu" style="display: none;">
    <div class="pause-menu-content">
      <h2 class="pause-title">PAUSED</h2>
      
      <!-- Current Stats -->
      <div class="pause-stats">
        <div class="pause-stat">
          <span class="pause-stat-label">SCORE</span>
          <span id="pause-score" class="pause-stat-value">0</span>
        </div>
        <div class="pause-stat">
          <span class="pause-stat-label">LEVEL</span>
          <span id="pause-level" class="pause-stat-value">1</span>
        </div>
        <div class="pause-stat">
          <span class="pause-stat-label">LINES</span>
          <span id="pause-lines" class="pause-stat-value">0</span>
        </div>
      </div>
      
      <div class="pause-buttons">
        <button id="resume-button" class="pause-btn pause-btn-primary">RESUME</button>
        <button id="restart-button" class="pause-btn">RESTART</button>
        <button id="menu-button" class="pause-btn" aria-describedby="menu-button-hint">MODE / MENU</button>
      </div>

      <div class="settings-group">
        <label class="settings-label" for="pause-mode-select">Game mode</label>
        <select id="pause-mode-select" class="settings-select">
          <option value="marathon">Marathon</option>
          <option value="sprint">Sprint 40L</option>
          <option value="ultra">Ultra 2:00</option>
          <option value="cheese">Cheese Race</option>
          <option value="zen">Zen Practice</option>
          <option value="versus">Local 2P</option>
          <option value="versus-cpu">vs CPU</option>
          <option value="online-versus">Online 2P</option>
        </select>
        <button id="pause-mode-start" type="button" class="pause-btn">START SELECTED MODE</button>
        <p class="settings-hint">Starting a mode ends the current game.</p>
      </div>
      
      <p id="menu-button-hint" class="settings-hint">MODE / MENU closes this panel and focuses the game-mode picker, so a keyboard or gamepad can switch mode and press START (e.g. Local 2P).</p>

      <div class="pause-volume-section">
        <h3>AUDIO</h3>
        <div class="pause-volume-controls">
          <label class="settings-toggle pause-mute-toggle">
            <input type="checkbox" id="pause-audio-mute"> Mute all
          </label>
          <div class="volume-row">
            <label>🎵 Music:</label>
            <input type="range" id="pause-music-volume" min="0" max="100" value="30">
          </div>
          <div class="volume-row">
            <label>🔊 SFX:</label>
            <input type="range" id="pause-sfx-volume" min="0" max="100" value="35">
          </div>
        </div>
      </div>
      
      <!-- Experimental Section: Positive Reinforcement Subliminal System -->
      <div class="pause-experimental-section">
        <h3>EXPERIMENTAL</h3>
        <div class="experimental-toggle">
          <label>
            <input type="checkbox" id="subliminal-toggle" checked>
            <span>Positive Reinforcement <small>(subliminal 25-45ms cues)</small></span>
          </label>
          <div class="experimental-hint">Gentle visual priming for focus &amp; motivation. Toggle anytime.</div>
        </div>
      </div>

      <!-- Graphics Settings -->
      <div class="pause-settings-section">
        <h3>SETTINGS</h3>

        <div class="settings-group">
          <span class="settings-label">Quality</span>
          <div class="settings-quality-row" role="radiogroup" aria-label="Graphics quality">
            <label class="settings-pill"><input type="radio" name="settings-quality" value="low"> Low</label>
            <label class="settings-pill"><input type="radio" name="settings-quality" value="medium"> Med</label>
            <label class="settings-pill"><input type="radio" name="settings-quality" value="high"> High</label>
            <label class="settings-pill"><input type="radio" name="settings-quality" value="ultra"> Ultra</label>
          </div>
          <div id="settings-quality-custom-hint" class="settings-hint" style="display: none;">Custom mix — adjust toggles below.</div>
        </div>

        <div class="settings-toggles">
          <label class="settings-toggle"><input type="checkbox" id="settings-bloom" checked> Bloom</label>
          <label class="settings-toggle"><input type="checkbox" id="settings-shockwave" checked> Shockwave</label>
          <label class="settings-toggle"><input type="checkbox" id="settings-particles" checked> Particles</label>
          <label class="settings-toggle"><input type="checkbox" id="settings-reactive-video" checked> Reactive video</label>
          <label class="settings-toggle"><input type="checkbox" id="settings-glitch"> Glitch FX</label>
          <label class="settings-toggle"><input type="checkbox" id="settings-film-grain" checked> Film grain</label>
          <label class="settings-toggle"><input type="checkbox" id="settings-adaptive-quality" checked> Adaptive quality</label>
          <label class="settings-toggle"><input type="checkbox" id="settings-lock-quality"> Lock quality</label>
          <label class="settings-toggle"><input type="checkbox" id="settings-perf-overlay"> Perf overlay</label>
        </div>

        <div class="settings-group settings-gpu-row">
          <label class="settings-label" for="settings-gpu-power">GPU power</label>
          <select id="settings-gpu-power" class="settings-select">
            <option value="auto">Auto</option>
            <option value="high-performance">High performance</option>
            <option value="low-power">Low power</option>
          </select>
        </div>

        <div class="settings-group settings-hdr-row">
          <label class="settings-toggle"><input type="checkbox" id="settings-hdr"> HDR (if supported)</label>
          <span id="settings-hdr-status" class="settings-hint" role="status"></span>
        </div>

        <div class="settings-group settings-capture-row" id="settings-capture-row" hidden>
          <button type="button" id="settings-save-screenshot" class="settings-button">Save screenshot (PNG)</button>
          <span class="settings-hint">Capture mode (<code>?capture</code>)</span>
        </div>

        <div class="settings-group settings-a11y-row">
          <label class="settings-label" for="settings-color-palette">Piece colors</label>
          <select id="settings-color-palette" class="settings-select" aria-label="Color vision palette">
            <option value="default">Default (neon glass)</option>
            <option value="deuteranopia">Deuteranopia-friendly</option>
            <option value="protanopia">Protanopia-friendly</option>
            <option value="highContrast">High contrast</option>
          </select>
        </div>

        <div class="settings-group settings-a11y-row">
          <label class="settings-label" for="settings-reduced-motion">Reduced motion</label>
          <select id="settings-reduced-motion" class="settings-select" aria-label="Reduced motion preference">
            <option value="auto">Auto (system)</option>
            <option value="on">Always on</option>
            <option value="off">Off</option>
          </select>
        </div>

        <div class="settings-group settings-renderer-row">
          <span class="settings-label">Renderer</span>
          <p id="settings-renderer-display" class="settings-renderer-text">—</p>
          <p class="settings-hint">Switch via <code>?renderer=webgpu</code>, <code>webgl2</code>, or <code>webgpu-cpp</code> — or set <code>localStorage.tetris_renderer</code>. Reload required.</p>
        </div>
      </div>

      <!-- Input: rebinding, handling, gamepad (src/settings/controlsUI.ts fills this in) -->
      <div class="pause-settings-section pause-input-section">
        <h3>INPUT</h3>
        <div id="controls-settings"></div>
      </div>

      <div class="pause-mode-rules-section">
        <h3>MODE</h3>
        <p id="mode-rules-hint" class="pause-mode-rules">Clear lines and survive as long as you can. Top-out ends the run.</p>
      </div>
      
      <!-- Controls Reference -->
      <div class="pause-controls">
        <h3>CONTROLS</h3>
        <div id="controls-reference"></div>
        <p>Pause: Esc or Enter. Hint: H (single player; using hints makes the run unranked).</p>
      </div>
      
      <p class="pause-hint">Press <kbd>Esc</kbd> or <kbd>Enter</kbd> to resume · <kbd>S</kbd> resume · <kbd>R</kbd> restart</p>
      <p class="a11y-keyboard-hint">Tab through settings; all controls are keyboard reachable.</p>
    </div>
  </div>
  
  <div id="info1"></div>
  <div id="info2"></div>
`;

  initControlsReference(
    requireElement(container, '#pause-menu', HTMLDivElement),
    requireElement(container, '#controls-reference', HTMLDivElement),
  );

  return {
    nextCanvas: requireElement(container, '#next-piece-canvas', HTMLCanvasElement),
    holdCanvas: requireElement(container, '#hold-piece-canvas', HTMLCanvasElement),
    settingsButton: requireElement(container, '#settings-button', HTMLButtonElement),
    settingsDrawer: requireElement(container, '#settings-drawer', HTMLDialogElement),
    settingsClose: requireElement(container, '#settings-close', HTMLButtonElement),
    settingsUnavailable: requireElement(container, '#settings-unavailable', HTMLSpanElement),
  };
}

export interface AppUIRefs {
  nextCanvas: HTMLCanvasElement;
  holdCanvas: HTMLCanvasElement;
  settingsButton: HTMLButtonElement;
  settingsDrawer: HTMLDialogElement;
  settingsClose: HTMLButtonElement;
  settingsUnavailable: HTMLSpanElement;
}

function requireElement<T extends HTMLElement>(root: HTMLElement, selector: string, type: { new(): T }): T {
  const element = root.querySelector(selector);
  if (!(element instanceof type)) throw new Error(`Missing UI element: ${selector}`);
  return element;
}

export function initSettingsDrawer(refs: AppUIRefs, prepare: () => (() => void) | null): void {
  let onClose: (() => void) | null = null;
  refs.settingsButton.addEventListener('click', () => {
    onClose = prepare();
    if (!onClose) {
      refs.settingsUnavailable.textContent = 'Settings unavailable during versus play.';
      return;
    }
    refs.settingsUnavailable.textContent = '';
    refs.settingsDrawer.showModal();
  });
  refs.settingsClose.addEventListener('click', () => refs.settingsDrawer.close());
  refs.settingsDrawer.addEventListener('close', () => {
    onClose?.();
    onClose = null;
  });
  // The game has document-level key handlers; modal interaction must not trigger them.
  refs.settingsDrawer.addEventListener('keydown', (event) => event.stopPropagation());
}
