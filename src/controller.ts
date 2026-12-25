import type Game from "./game.js";
import type { IView } from "./view/IView.js";
import type { TSpinResult } from "./game/tSpin.js";
import type SoundManager from "./sound.js";
import { processInputBuffer } from "./input/inputBuffer.js";
import { DasArr } from "./input/dasArr.js";
import { HeldActions } from "./input/heldActions.js";
import { InputProfile } from "./input/inputProfile.js";
import type { ActionEvent, InputObserver, InputSink, InputSource, SystemCommand } from "./input/inputSource.js";
import { KeyboardSource } from "./input/keyboardSource.js";
import { TouchSource } from "./input/touchSource.js";
import { GamepadSource, type RumbleKind } from "./input/gamepadSource.js";
import { PadAssigner } from "./input/padAssigner.js";
import { loadGameSettings } from "./config/gameSettings.js";
import {
  hidePauseMenu as hidePauseMenuDom,
  showPauseMenu as showPauseMenuDom,
  updateComboDisplay as updateComboDisplayDom,
  updateHighScoreDisplay as updateHighScoreDisplayDom,
  updateModeHud as updateModeHudDom,
  showComboMilestone as showComboMilestoneDom,
} from "./controller/hudBridge.js";
import { startGameLoop, stopGameLoop } from "./controller/gameLoop.js";
import { showFatalRendererStoppedOverlay } from "./webgpu/fatalBootOverlay.js";
import { applyKeyDownAction, releaseInput, type Action } from "./controller/keyboard.js";
import { runHardDrop } from "./controller/hardDropFlow.js";
import { emitSoftDropTrail } from "./controller/softDropFx.js";
import { type SubliminalReinforcement } from "./effects/subliminalReinforcement.js";
import { INPUT_CONFIG } from "./config/gameConfig.js";
import { ReplayRecorder, generateReplaySeed } from "./replay/recorder.js";
import { actionNameToMask, type ReplayActionName } from "./replay/actions.js";
import { FrameStepper, gravityIntervalMs } from "./replay/frameStepper.js";
import { GameClock } from "./game/systems/game-clock.js";
import type { ReplayFile } from "./replay/format.js";
import { HintOverlay } from "./bot/hint.js";
import { toggleExtremeCamera } from "./dev/extremeCamera.js";
import { GAMEPAD_ACTIONS, GAMEPAD_KEY_MAP, GAMEPAD_MENU, GamepadActionSource, gamepadInput } from "./input/gamepad.js";
import { KeyboardInputSource, TouchInputSource, type InputSource, type InputTransition } from "./input/inputSource.js";
import { loadGameSettings } from "./config/gameSettings.js";
import { INPUT_SETTINGS_CHANGE_EVENT, inputKeyMap, parseInputSettings, type InputSettings } from "./settings/inputSettings.js";
import { applyDasCut, repeatTiming } from "./input/handling.js";
import { InputDisplay } from "./input/inputDisplay.js";

// Logical actions

export default class Controller implements InputSink {
  game: Game;
  view: IView;
  viewWebGPU: IView;
  soundManager: SoundManager;
  isPlaying: boolean;
  isPaused: boolean = false;
  gameLoopID: number | null;
  intervalID: number | null; // For gravity

  /** Which logical actions are held right now, whichever device holds them. */
  readonly held = new HeldActions();
  /** Auto-repeat (DAS / ARR / soft drop / SOCD) state, driven by the profile's handling. */
  readonly dasArr = new DasArr();
  /** Live bindings + handling + gamepad options (shared with the settings UI). */
  readonly profile: InputProfile;
  /** Keyboard, touch and gamepad: each turns its device into the logical actions below. */
  private readonly inputSources: InputSource[];
  private readonly gamepad: GamepadSource;
  /** The input display (if shown) watching accepted presses. */
  inputObserver: InputObserver | null = null;
  /** `runStats.piecesPlaced` at the last tick: a change means a piece locked (DAS cut delay). */
  private lastPlacedForCut = 0;

  private boundBlurOrHidden!: () => void;
  private boundVisibilityChange!: () => void;

  // Experimental: Positive Reinforcement Subliminal System (wired from index.ts)
  subliminal: SubliminalReinforcement | null = null;

  // Input buffering for game-feel improvements
  bufferedAction: Action | null = null;
  bufferedActionTime: number = 0;

  // Visual juice: Hit-stop presentation freeze
  hitStopFrames: number = 0;
  /** Consecutive frames whose render threw (see controller/gameLoop.ts `present`). */
  presentationFailures: number = 0;
  bufferedMoveAction: 'left' | 'right' | null = null;
  bufferedMoveActionTime: number = 0;
  // Split buffer windows for better input precision:
  // Movement is tighter (80ms) and rotation is very tight (60ms) to prevent double-rotations and ensure maximum snappiness
  readonly MOVE_BUFFER_WINDOW: number = INPUT_CONFIG.MOVE_BUFFER_WINDOW; // ms - Tighter, snappier movement
  readonly JUMP_BUFFER_WINDOW: number = INPUT_CONFIG.ROTATE_BUFFER_WINDOW; // ms - Strict buffer for jump-like actions to prevent double-rotation

  inputSettings: InputSettings = loadGameSettings().input;
  keyMap: { [key: string]: Action } = this.makeKeyMap();
  private lastPiecesPlaced = 0;
  readonly inputDisplay: InputDisplay;
  private readonly keyboardSource = new KeyboardInputSource();
  private readonly touchSource = new TouchInputSource();
  private readonly gamepadSource = new GamepadActionSource();

  private makeKeyMap(): Record<string, Action> {
    return {
      ...inputKeyMap(this.inputSettings.players.player2),
      ...inputKeyMap(this.inputSettings.players.player1),
      ...GAMEPAD_KEY_MAP,
      'Touch:left': 'left', 'Touch:right': 'right', 'Touch:down': 'down',
      'Touch:rotateCW': 'rotateCW', 'Touch:rotateCCW': 'rotateCCW',
      'Touch:hardDrop': 'hardDrop', 'Touch:hold': 'hold',
    };
  }

  private updateInputDisplay(): void {
    this.inputDisplay.setHeldActions(1, GAMEPAD_ACTIONS.filter((action) => this.isActionPressed(action)));
  }

  private updateInputSettings(event: Event): void {
    const detail = (event as CustomEvent<unknown>).detail;
    this.inputSettings = detail ? parseInputSettings(detail) : loadGameSettings().input;
    this.keyMap = this.makeKeyMap();
    this.keys = {};
    this.lastDirection = null;
    Object.assign(this.actionTimers, { left: 0, right: 0, down: 0 });
    this.inputDisplay.clear();
  }

  private applyPieceDasCut(): void {
    const pieces = this.game.runStats.piecesPlaced;
    if (pieces !== this.lastPiecesPlaced) {
      applyDasCut(this.actionTimers, this.inputSettings.players.player1.timing);
      this.lastPiecesPlaced = pieces;
    }
  }

  lastTime: number = 0;
  lastLevel: number = 1;
  /** Pause-aware gameplay time; shared with whatever else needs cooldowns that pausing must not shorten. */
  readonly clock: GameClock;
  /** Aborted by {@link destroy}: the one scope for this controller's document/window listeners. */
  private readonly lifetime = new AbortController();
  /** Real time not yet consumed by fixed rules ticks (see controller/gameLoop.ts). */
  simAccumMs: number = 0;

  /** Assist hints (H): the CPU's best placements drawn as ghost cells. */
  readonly hint = new HintOverlay();

  /** Replay capture for the current run. */
  readonly replayRecorder = new ReplayRecorder();
  /** The shared rules step — the same one replay and the lockstep peer run. */
  readonly stepper: FrameStepper;
  lastReplayFile: ReplayFile | null = null;
  onReplayFinished: ((file: ReplayFile) => void) | null = null;

  constructor(
    game: Game,
    view: IView,
    viewWebGPU: IView,
    soundManager: SoundManager,
    clock: GameClock = new GameClock(),
    profile: InputProfile = new InputProfile(loadGameSettings().controls),
  ) {
    this.clock = clock;
    this.profile = profile;
    this.game = game;
    this.view = view;
    this.viewWebGPU = viewWebGPU;
    this.soundManager = soundManager;
    this.stepper = new FrameStepper(game);
    this.inputDisplay = new InputDisplay(document.body);
    this.stepper.sink = this.replayRecorder;
    this.isPlaying = false;
    this.isPaused = false;
    this.gameLoopID = null;
    this.intervalID = null;

    const { signal } = this.lifetime;
    // Pause / hint / dev keys are the game's own, not bindings.
    document.addEventListener("keydown", this.handleKeyDown.bind(this), { signal });

    // Solo play listens to every player's keys (the arrows and WASD schemes both work) and to any pad.
    const assigner = new PadAssigner(() => 1, () => undefined);
    this.gamepad = new GamepadSource(profile, assigner);
    this.inputSources = [
      new KeyboardSource(profile, { preventDefault: () => this.isPlaying && !this.isPaused }),
      this.gamepad,
      new TouchSource(profile, () => {
        void this.soundManager.unlockAudio();
      }),
    ];
    for (const source of this.inputSources) source.attach(this);

    // Auto-pause on tab blur or visibility change
    this.boundBlurOrHidden = () => {
      if (this.isPlaying && !this.isPaused && !this.game.isRunEnded) {
        this.pause();
      }
    };
    window.addEventListener("blur", this.boundBlurOrHidden, { signal });
    window.addEventListener(INPUT_SETTINGS_CHANGE_EVENT, this.updateInputSettings.bind(this), { signal });
    this.boundVisibilityChange = () => {
      if (document.hidden) {
        this.boundBlurOrHidden();
      }
    };
    document.addEventListener("visibilitychange", this.boundVisibilityChange, { signal });

    // Initialize touch controls
    addTouchControlStyles();
    new TouchControls(
      this.handleTouchAction.bind(this),
      {},
      () => {
        void this.soundManager.unlockAudio();
      },
      (action, held) => {
        if (action === 'pause') return;
        this.touchSource.setHeld(action, held && this.isPlaying && !this.isPaused);
        this.readInput(this.touchSource);
        this.updateInputDisplay();
      },
      false,
    );

    this.play();
  }

  audioColumn(): number {
    return this.game.activPiece?.x ?? 4;
  }

  audioPieceType(): string {
    return this.game.activPiece?.type ?? 'T';
  }

  playMoveSound(direction: 'left' | 'right' | 'down'): void {
    this.game.runStats.recordMove();
    this.soundManager.playMove(direction, this.audioColumn());
  }

  recordFinesseFault(): void {
    this.game.runStats.recordFinesseFault();
  }

  playScoringAudio(
    result: { linesCleared: number[]; locked: boolean; tSpin: TSpinResult },
    pieceType: string,
    pieceCol: number,
  ): void {
    if (result.linesCleared.length > 0) {
      this.rumble('lineClear', result.linesCleared.length);
      const scoreEvent = this.game.scoreEvent;
      const combo = scoreEvent?.combo ?? 0;
      const b2b = scoreEvent?.backToBack ?? false;
      this.soundManager.playLineClear(result.linesCleared.length, combo, b2b, pieceCol);
      if (result.tSpin !== 'none') this.soundManager.playTSpin();
      this.soundManager.musicManager.setGameplayIntensity(this.game.level, combo);
      return;
    }
    if (result.locked) {
      this.soundManager.playLock(pieceType, pieceCol);
      if (result.tSpin !== 'none') this.soundManager.playTSpin();
    }
  }

  private handleTouchAction(action: TouchAction, repeat: boolean): void {
    if (!this.isPlaying || this.isPaused) {
      if (action === 'pause') {
        this.togglePause();
  /** InputSink: a device pressed or released a logical action. */
  onAction(event: ActionEvent): void {
    if (event.phase === 'pulse') {
      // Touch: a one-shot press (its own layer repeats); same path replay hooks use.
      if (this.isPlaying && !this.isPaused) {
        this.game.runStats.recordKeyPress();
        this.inputObserver?.observe(event);
      }
      this.executeAction(event.action);
      return;
    }

    if (action === 'pause') {
      this.togglePause();
      return;
    }
    this.touchSource.pulse(action, repeat);
    this.readInput(this.touchSource);
    if (event.phase === 'up') {
      this.inputObserver?.observe(event);
      releaseInput(this, event.token);
      return;
    }
    if (!this.isPlaying || this.isPaused) return;
    if (!this.held.hold(event.token, event.action)) return;
    this.game.runStats.recordKeyPress();
    this.inputObserver?.observe(event);
    applyKeyDownAction(this, event.action);
  }

  /** InputSink: a device asked for something that is not a board action. */
  onCommand(command: SystemCommand): void {
    if (command === 'pause') this.togglePause();
  }

  /** Vibrate the pad (if any) after a game event. Safe to call with no pad. */
  rumble(kind: RumbleKind, lines = 0): void {
    this.gamepad.rumble(0, kind, lines);
  }

  /** Forget every held control and repeat charge (pause, resume, a new run). */
  private releaseAllInputs(): void {
    for (const source of this.inputSources) source.releaseAll();
    this.held.clear();
    this.dasArr.reset();
    this.inputObserver?.clear();
  }

  play(): void {
    if (this.isPlaying || this.viewWebGPU.renderContextLost) return;
    void this.soundManager.unlockAudio();
    this.isPlaying = true;
    this.isPaused = false;
    this.inputDisplay.show();

    if (!this.replayRecorder.isRecording) {
      this.beginReplaySession();
    }

    // Stop gravity timer - now handled in gameLoop
    this.stopTimer();

    this.lastLevel = this.game.level;
    this.lastTime = performance.now();
    this.simAccumMs = 0;

    // Reset input timers to prevent jumps (gravity is rules state: it lives in the stepper)
    this.releaseAllInputs();
    this.lastPlacedForCut = this.game.runStats.piecesPlaced;

    // Resume music if it was paused
    if (this.soundManager.musicManager.isMusicPaused()) {
      this.soundManager.musicManager.resume();
    } else if (!this.soundManager.musicManager.isMusicPlaying()) {
      // Try to start music if available
      this.soundManager.musicManager.play();
    }

    this.hidePauseMenu();
    this.updateModeHud();
    this.gameLoop();
  }

  pause(): void {
    if (!this.isPlaying || this.isPaused) return;
    this.isPaused = true;
    this.isPlaying = false;

    // Clear physical keys and action timers so DAS doesn't keep running after alt-tab
    this.keys = {};
    this.lastDirection = null;
    this.inputDisplay.clear();
    this.inputDisplay.hide();
    for (const action in this.actionTimers) {
      this.actionTimers[action as Action] = 0;
    }
    // Clear held controls and charges so DAS doesn't keep running after alt-tab
    this.releaseAllInputs();

    stopGameLoop(this);

    // Pause music
    this.soundManager.musicManager.pause();
    this.soundManager.playPause();
    
    this.showPauseMenu();
    this.updateView();
  }

  resume(): void {
    // Stays paused behind the overlay until the renderer has rebuilt: never play a board nobody can see.
    if (!this.isPaused || this.viewWebGPU.renderContextLost) return;
    void this.soundManager.unlockAudio();
    this.isPaused = false;
    this.isPlaying = true;
    this.inputDisplay.show();

    this.lastTime = performance.now();
    this.simAccumMs = 0;

    // Reset input timers to prevent jumps. Gravity is not reset: a pause must not change the match.
    this.releaseAllInputs();

    // Resume music
    this.soundManager.musicManager.resume();
    this.soundManager.playResume();

    this.hidePauseMenu();
    this.gameLoop();
  }

  togglePause(): void {
    if (this.game.isRunEnded) {
      this.reset();
    } else if (this.isPaused) {
      this.resume();
    } else {
      this.pause();
    }
  }

  stop(): void {
    stopGameLoop(this);
    this.isPlaying = false;
    this.isPaused = false;
    this.keys = {};
    this.lastDirection = null;
    this.inputDisplay.clear();
    this.inputDisplay.hide();
    this.finishReplayRecording();
    this.hidePauseMenu();
  }

  private showPauseMenu(): void {
    showPauseMenuDom(this.game.getState());
  }

  private hidePauseMenu(): void {
    hidePauseMenuDom();
  }

  startTimer(): void {
    // Legacy: No longer used with unified loop
  }

  stopTimer(): void {
    if (this.intervalID) {
      clearInterval(this.intervalID);
      this.intervalID = null;
    }
  }

  /** Detach every document/window listener this controller registered (it used to leave keydown/keyup). */
  destroy(): void {
    this.lifetime.abort();
    this.inputDisplay.dispose();
    for (const source of this.inputSources) source.detach();
  }

  updateView(): void {
    const state = this.game.getState();

    // Check run end (top-out defeat or mode victory)
    if (state.isGameOver || state.isVictory) {
      this.view.renderEndScreen(state);
      this.isPlaying = false;
      this.isPaused = false;
      this.hidePauseMenu();
    } else if (this.isPaused) {
      this.view.renderPauseScreen();
    } else {
      // Logic handled in gameLoop now
      // This method mainly for manual triggers?
      // Actually gameLoop calls renderMainScreen.
      // But pause/end screen logic is good here.
    }
  }

  reset(): void {
    this.keys = {};
    this.lastDirection = null;
    this.inputDisplay.clear();
    this.inputDisplay.hide();
    this.beginReplaySession();

    this.releaseAllInputs();

    this.isPaused = false;
    this.hidePauseMenu();
    
    // Restart music
    this.soundManager.musicManager.stop();
    this.soundManager.musicManager.play();

    this.play();
    if (this.isPlaying) this.inputDisplay.show();
  }

  private beginReplaySession(): void {
    const seed = generateReplaySeed();
    this.game.reset({ seed });
    this.lastPiecesPlaced = this.game.runStats.piecesPlaced;
    this.stepper.reset();
    this.simAccumMs = 0;
    this.replayRecorder.start(seed, this.game.modeId, this.game.rulesVersion, this.game.cheeseRows);
    this.lastReplayFile = null;
  }

  /**
   * The only way live play changes the board: one input through the shared FrameStepper, which
   * also hands it to the replay recorder. Safe between rules ticks (see frameStepper.ts).
   */
  press(action: ReplayActionName): void {
    this.stepper.press(actionNameToMask(action));
  }

  /** Touch controls entry point (also used for replay hooks). */
  executeAction(action: Action): void {
    if (!this.isPlaying || this.isPaused) return;
    switch (action) {
      case 'left':
        this.press('left');
        this.playMoveSound('left');
        this.dasArr.press('left');
        break;
      case 'right':
        this.press('right');
        this.playMoveSound('right');
        this.dasArr.press('right');
        break;
      case 'down':
        this.press('down');
        this.playMoveSound('down');
        this.dasArr.press('down');
        break;
      case 'rotateCW':
        this.press('rotateCW');
        this.soundManager.playRotate();
        this.viewWebGPU.onRotate?.();
        break;
      case 'rotateCCW':
        this.press('rotateCCW');
        this.soundManager.playRotate();
        this.viewWebGPU.onRotate?.();
        break;
      case 'hardDrop':
        this.performHardDrop();
        break;
      case 'hold':
        if (this.game.canHold) {
          this.press('hold');
          this.soundManager.playHold();
          this.viewWebGPU.onHold?.();
        }
        break;
    }
  }

  handleKeyDown(event: KeyboardEvent): void {
    if (event.repeat) return;
    if (!this.isPlaying && !this.isPaused) return;

    const code = event.code;

    // Global keys (Enter, Escape for pause)
    if (code === 'Enter' || code === 'Escape' || event.keyCode === 13 || event.keyCode === 27) {
        this.togglePause();
        return;
    }

    if (!this.isPlaying || this.isPaused) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;

    // Dev/QA: extreme camera for edge-case transparency verification. Plain 'M' only: Shift+M
    // belongs to the material inspector (src/dev/materialDebugHotkey.ts).
    if (code === 'KeyM' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
      toggleExtremeCamera();
      return;
    }

    // Assist hint overlay: off -> best placement -> top 3 -> off (marks the run as assisted).
    if (code === 'KeyH') {
      this.hint.cycle(this.game);
      return;
    }

    // Map key to action
    const action = this.keyMap[code];
    if (!action || this.keys[code]) return;

    this.keyboardSource.set(code, action, true);
    this.readInput(this.keyboardSource);
    this.updateInputDisplay();
  }

  handleKeyUp(event: KeyboardEvent): void {
    const action = this.keyMap[event.code];
    if (action) {
      this.keyboardSource.set(event.code, action, false);
      this.readInput(this.keyboardSource);
    }
    this.updateInputDisplay();
  }

  private readInput(source: InputSource): void {
    source.read((transition) => this.applyInputTransition(transition));
  }

  private applyInputTransition({ action, code, kind, repeat }: InputTransition): boolean {
    if (kind === 'release') {
      releaseKey(this, code);
    } else if (kind === 'sync') {
      if (!this.keys[code]) {
        this.keys[code] = true;
        if (action === 'left' || action === 'right') this.lastDirection = action;
      }
    } else if (kind === 'pulse') {
      if (!repeat) this.game.runStats.recordInput();
      this.executeAction(action);
    } else {
      this.keys[code] = true;
      this.game.runStats.recordInput();
      applyKeyDownAction(this, action);
    }
    return !this.game.isRunEnded;
  }

  performHardDrop(): void {
    runHardDrop(this);
  }

  updateHighScoreDisplay(): void {
    updateHighScoreDisplayDom(this.game);
  }

  updateModeHud(state = this.game.getState()): void {
    updateModeHudDom(state);
  }

  gameLoop(): void {
    startGameLoop(this);
  }

  /** The renderer keeps throwing (controller/gameLoop.ts `present`): stop the match behind an overlay. */
  onPresentationFatal(err: unknown): void {
    stopGameLoop(this);
    this.soundManager.musicManager.pause();
    showFatalRendererStoppedOverlay(document.body, err instanceof Error ? err.message : String(err));
  }

  updateComboDisplay(combo: number): void {
    updateComboDisplayDom(combo, this.view);
  }

  showComboMilestone(combo: number): void {
    showComboMilestoneDom(combo, this.view);
  }

  processBufferedAction(currentTime: number): void {
    processInputBuffer({
      bufferedAction: this.bufferedAction,
      bufferedActionTime: this.bufferedActionTime,
      bufferedMoveAction: this.bufferedMoveAction,
      bufferedMoveActionTime: this.bufferedMoveActionTime,
      moveBufferWindow: this.MOVE_BUFFER_WINDOW,
      jumpBufferWindow: this.JUMP_BUFFER_WINDOW,
      getActivPieceX: () => this.game.activPiece.x,
      getActivPieceY: () => this.game.activPiece?.y,
      getActivPieceRotation: () => this.game.activPiece.rotation,
      canHold: this.game.canHold,
      moveLeft: () => { this.press('left'); },
      moveRight: () => { this.press('right'); },
      rotateCW: () => {
        const rBefore = this.game.activPiece.rotation;
        this.press('rotateCW');
        return this.game.activPiece.rotation !== rBefore;
      },
      rotateCCW: () => {
        const rBefore = this.game.activPiece.rotation;
        this.press('rotateCCW');
        return this.game.activPiece.rotation !== rBefore;
      },
      performHold: () => {
        if (!this.game.canHold) return false;
        this.press('hold');
        return true;
      },
      performHardDrop: () => { this.performHardDrop(); },
      playMoveSound: (direction) => this.playMoveSound(direction),
      playHoldSound: () => this.soundManager.playHold(),
      onRotate: () => { this.viewWebGPU.onRotate?.(); },
      onHold: () => { this.viewWebGPU.onHold?.(); },
    }, currentTime);
  }

  finishReplayRecording(): void {
    if (!this.replayRecorder.isRecording) return;
    this.lastReplayFile = this.replayRecorder.stop();
    this.onReplayFinished?.(this.lastReplayFile);
  }

  handleInput(dt: number): void {
    const sample = gamepadInput.poll()[0];
    if (sample.pressed & GAMEPAD_MENU.pause) {
      this.pause();
      return;
    }
    this.gamepadSource.setSample(sample);
    this.readInput(this.gamepadSource);
    if (this.game.isRunEnded) return;
    this.applyPieceDasCut();
    this.updateInputDisplay();
    this.hint.update(this.game);
    processDasArrInput({
      keys: this.keys,
      keyMap: this.keyMap,
      actionTimers: this.actionTimers,
      lastDirection: this.lastDirection,
      timing: repeatTiming(this.inputSettings.players.player1.timing, this.game.getEffectiveLevel()),
      moveLeft: () => {
        const x = this.game.activPiece.x;
        this.press('left');
        this.playMoveSound('left');
        this.viewWebGPU.onMove?.(this.game.activPiece.x, this.game.activPiece.y);
        return x !== this.game.activPiece.x;
      },
      moveRight: () => {
        const x = this.game.activPiece.x;
        this.press('right');
        this.playMoveSound('right');
        this.viewWebGPU.onMove?.(this.game.activPiece.x, this.game.activPiece.y);
        return x !== this.game.activPiece.x;
      },
      moveDown: () => {
        const prevY = this.game.activPiece.y;
        this.press('down');
        // Replace heavy onMove flash spam with continuous soft drop pressure
        this.viewWebGPU.visualEffects?.triggerSoftDropPressure?.(0.1);
        emitSoftDropTrail(this.game, this.viewWebGPU);
        return prevY !== this.game.activPiece.y;
    // The one gamepad sample of this tick (keyboard and touch are event driven).
    for (const source of this.inputSources) source.poll();

    const handling = this.profile.handling(0);
    const placed = this.game.runStats.piecesPlaced;
    if (placed !== this.lastPlacedForCut) {
      this.lastPlacedForCut = placed;
      if (handling.dasCutDelay > 0) this.dasArr.cut(handling.dasCutDelay);
    }

    this.dasArr.update(
      dt,
      this.held,
      handling,
      {
        left: () => {
          const x = this.game.activPiece.x;
          this.press('left');
          if (this.game.activPiece.x === x) return false;
          this.playMoveSound('left');
          this.viewWebGPU.onMove?.(this.game.activPiece.x, this.game.activPiece.y);
          return true;
        },
        right: () => {
          const x = this.game.activPiece.x;
          this.press('right');
          if (this.game.activPiece.x === x) return false;
          this.playMoveSound('right');
          this.viewWebGPU.onMove?.(this.game.activPiece.x, this.game.activPiece.y);
          return true;
        },
        down: () => {
          const prevY = this.game.activPiece.y;
          this.press('down');
          const moved = prevY !== this.game.activPiece.y;
          // Replace heavy onMove flash spam with continuous soft drop pressure
          this.viewWebGPU.visualEffects?.triggerSoftDropPressure?.(0.1);
          if (moved) emitSoftDropTrail(this.game, this.viewWebGPU);
          return moved;
        },
      },
      gravityIntervalMs(this.game.getEffectiveLevel()),
    );
  }
}
