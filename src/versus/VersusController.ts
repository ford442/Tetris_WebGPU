/**
 * Local split-screen 2P — dual Game instances, garbage attacks, shared WebGPU view.
 */

import Game from '../game.js';
import type { IView } from '../view/IView.js';
import type { WebGPUViewHost } from '../view/viewTypes.js';
import type SoundManager from '../sound.js';
import type { PlayerAction } from './inputMaps.js';
import { attackRowsFromClear } from './garbage.js';
import type { TSpinResult } from '../game/tSpin.js';
import { SPLIT_PARTICLE_CAP } from './splitScreen.js';
import { generateReplaySeed } from '../replay/recorder.js';
import {
  announce,
  announceLineClear,
} from '../a11y/announcer.js';
import { onPauseMenuClose, onPauseMenuOpen } from '../a11y/keyboardNav.js';
import { clampDt, reportFrameError } from '../controller/gameLoop.js';
import { FrameStepper, MAX_CATCHUP_TICKS, SIM_TICK_MS } from '../replay/frameStepper.js';
import { CpuOpponent } from '../bot/CpuOpponent.js';
import { actionNameToMask, REPLAY_ACTION } from '../replay/actions.js';
import { GAMEPAD_ACTIONS, GAMEPAD_KEY_MAP, GAMEPAD_MENU, GamepadActionSource, gamepadInput } from '../input/gamepad.js';
import { KeyboardInputSource, type InputSource } from '../input/inputSource.js';
import { startGamepadMenu } from '../a11y/gamepadMenu.js';
import { loadGameSettings } from '../config/gameSettings.js';
import { INPUT_SETTINGS_CHANGE_EVENT, inputKeyMap, parseInputSettings, type InputSettings } from '../settings/inputSettings.js';
import { applyDasCut, repeatTiming } from '../input/handling.js';
import { processDasArrInput } from '../input/dasArr.js';
import { InputDisplay } from '../input/inputDisplay.js';

type Action = PlayerAction;

interface PlayerSlot {
  game: Game;
  keyMap: Record<string, Action>;
  keys: Record<string, boolean>;
  actionTimers: Record<Action, number>;
  lastDirection: 'left' | 'right' | null;
  /** The shared rules step for this board (gravity, lock delay, mode clock). */
  stepper: FrameStepper;
  lastLevel: number;
  holdCtx: CanvasRenderingContext2D;
  nextCtx: CanvasRenderingContext2D;
  lastPiecesPlaced: number;
}

function emptyTimers(): Record<Action, number> {
  return { left: 0, right: 0, down: 0, rotateCW: 0, rotateCCW: 0, hardDrop: 0, hold: 0 };
}

export default class VersusController {
  readonly players: [PlayerSlot, PlayerSlot];
  view: IView;
  viewWebGPU: WebGPUViewHost;
  soundManager: SoundManager;
  isPlaying = false;
  isPaused = false;
  gameLoopID: number | null = null;
  wins: [number, number] = [0, 0];
  readonly inputDisplay: InputDisplay;
  private inputSettings: InputSettings = loadGameSettings().input;
  private readonly keyboardSource = new KeyboardInputSource();
  private readonly gamepadSource = new GamepadActionSource();

  /** When set, player 2 is the computer: no keyboard, inputs come from the bot as action masks. */
  private cpu: CpuOpponent | null = null;

  private lastTime = 0;
  /** Real time not yet consumed by fixed SIM_TICK_MS rules ticks. */
  private simAccumMs = 0;
  private needsReset = false;
  private boundKeyDown: (e: KeyboardEvent) => void;
  private boundKeyUp: (e: KeyboardEvent) => void;
  private boundBlurOrHidden!: () => void;
  private boundVisibilityChange!: () => void;
  private boundInputSettings: (event: Event) => void;

  constructor(
    view: IView,
    soundManager: SoundManager,
    holdP1: CanvasRenderingContext2D,
    nextP1: CanvasRenderingContext2D,
    holdP2: CanvasRenderingContext2D,
    nextP2: CanvasRenderingContext2D,
  ) {
    this.view = view;
    this.viewWebGPU = view as WebGPUViewHost;
    this.soundManager = soundManager;
    this.inputDisplay = new InputDisplay(document.body, 2);

    const g0 = new Game();
    const g1 = new Game({ wasmBoardId: 1 });
    g0.setMode('versus');
    g1.setMode('versus');
    g0.view = view;
    g1.view = view;

    this.players = [
      {
        game: g0,
        keyMap: { ...inputKeyMap(this.inputSettings.players.player1), ...GAMEPAD_KEY_MAP },
        keys: {},
        actionTimers: emptyTimers(),
        lastDirection: null,
        stepper: new FrameStepper(g0),
        lastLevel: 1,
        holdCtx: holdP1,
        nextCtx: nextP1,
        lastPiecesPlaced: 0,
      },
      {
        game: g1,
        keyMap: { ...inputKeyMap(this.inputSettings.players.player2), ...GAMEPAD_KEY_MAP },
        keys: {},
        actionTimers: emptyTimers(),
        lastDirection: null,
        stepper: new FrameStepper(g1),
        lastLevel: 1,
        holdCtx: holdP2,
        nextCtx: nextP2,
        lastPiecesPlaced: 0,
      },
    ];

    this.boundKeyDown = this.handleKeyDown.bind(this);
    this.boundKeyUp = this.handleKeyUp.bind(this);
    document.addEventListener('keydown', this.boundKeyDown);
    document.addEventListener('keyup', this.boundKeyUp);

    this.boundBlurOrHidden = () => {
      if (this.isPlaying && !this.isPaused) {
        this.pause();
      }
    };
    window.addEventListener('blur', this.boundBlurOrHidden);
    this.boundInputSettings = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      this.inputSettings = detail ? parseInputSettings(detail) : loadGameSettings().input;
      this.players.forEach((slot, index) => {
        const settings = index === 0 ? this.inputSettings.players.player1 : this.inputSettings.players.player2;
        slot.keyMap = { ...inputKeyMap(settings), ...GAMEPAD_KEY_MAP };
        slot.keys = {};
        slot.lastDirection = null;
        Object.assign(slot.actionTimers, emptyTimers());
      });
      this.inputDisplay.clear();
    };
    window.addEventListener(INPUT_SETTINGS_CHANGE_EVENT, this.boundInputSettings);
    this.boundVisibilityChange = () => {
      if (document.hidden) {
        this.boundBlurOrHidden();
      }
    };
    document.addEventListener('visibilitychange', this.boundVisibilityChange);
  }

  /**
   * Make player 2 a CPU (`difficulty` = easy|normal|hard|expert) or hand it back to a human (null).
   * Loads the bot wasm + Worker, so await it before play(). Safe to call repeatedly.
   */
  async setCpu(difficulty: string | null): Promise<void> {
    this.cpu?.dispose();
    this.cpu = null;
    if (difficulty !== null) {
      this.cpu = await CpuOpponent.create(difficulty, generateReplaySeed());
    }
    this.updateModeHud();
  }

  get hasCpu(): boolean {
    return this.cpu !== null;
  }

  destroy(): void {
    this.cpu?.dispose();
    document.removeEventListener('keydown', this.boundKeyDown);
    document.removeEventListener('keyup', this.boundKeyUp);
    window.removeEventListener('blur', this.boundBlurOrHidden);
    window.removeEventListener(INPUT_SETTINGS_CHANGE_EVENT, this.boundInputSettings);
    document.removeEventListener('visibilitychange', this.boundVisibilityChange);
    this.disableSplitScreen();
    this.inputDisplay.dispose();
  }

  get game(): Game {
    return this.players[0].game;
  }

  play(): void {
    if ((this.isPlaying && !this.isPaused) || this.view.renderContextLost) return;
    void this.soundManager.unlockAudio();
    this.enableSplitScreen();
    this.isPlaying = true;
    this.isPaused = false;
    this.inputDisplay.show();
    this.lastTime = performance.now();
    this.simAccumMs = 0;

    if (this.needsReset || !this.players[0].game.activPiece || this.players[0].game.isRunEnded) {
      this.resetGames();
      this.needsReset = false;
    }

    this.soundManager.musicManager.play();
    this.hidePauseMenu();
    this.updateModeHud();
    this.gameLoop();
  }

  pause(): void {
    if (!this.isPlaying || this.isPaused) return;
    this.isPaused = true;
    this.isPlaying = false;

    // Clear physical keys and action timers so DAS doesn't keep running after alt-tab
    for (const player of this.players) {
      player.keys = {};
      player.lastDirection = null;
      for (const action in player.actionTimers) {
        player.actionTimers[action as Action] = 0;
      }
      this.inputDisplay.clear();
      this.inputDisplay.hide();
    }

    if (this.gameLoopID) cancelAnimationFrame(this.gameLoopID);
    this.gameLoopID = null;
    this.soundManager.musicManager.pause();
    this.showPauseMenu();
  }

  resume(): void {
    if (!this.isPaused || this.view.renderContextLost) return;
    void this.soundManager.unlockAudio();
    this.isPaused = false;
    this.isPlaying = true;
    this.inputDisplay.show();
    this.lastTime = performance.now();
    this.simAccumMs = 0;
    this.soundManager.musicManager.resume();
    this.hidePauseMenu();
    this.gameLoop();
  }

  togglePause(): void {
    if (this.isPaused) this.resume();
    else if (this.isPlaying) this.pause();
    else this.play();
  }

  stop(): void {
    if (this.gameLoopID) cancelAnimationFrame(this.gameLoopID);
    this.gameLoopID = null;
    this.isPlaying = false;
    this.isPaused = false;
    this.needsReset = true;
    for (const slot of this.players) {
      slot.keys = {};
      slot.lastDirection = null;
      Object.assign(slot.actionTimers, emptyTimers());
    }
    this.inputDisplay.clear();
    this.inputDisplay.hide();
    this.disableSplitScreen();
    this.hidePauseMenu();
  }

  reset(): void {
    this.inputDisplay.clear();
    this.inputDisplay.hide();
    this.resetGames();
    this.isPaused = false;
    this.play();
    if (this.isPlaying) this.inputDisplay.show();
  }

  updateHighScoreDisplay(): void {
    const label = document.getElementById('high-score-label');
    const value = document.getElementById('high-score');
    if (label) label.textContent = 'WINS (P1–P2)';
    if (value) value.textContent = `${this.wins[0]} – ${this.wins[1]}`;
  }

  updateModeHud(): void {
    const modeLabel = document.getElementById('mode-label');
    const primaryLabel = document.getElementById('mode-hud-primary-label');
    const primaryValue = document.getElementById('mode-hud-primary-value');
    const secondaryLabel = document.getElementById('mode-hud-secondary-label');
    const secondaryValue = document.getElementById('mode-hud-secondary-value');
    const levelBox = document.getElementById('level-panel-box');

    if (modeLabel) modeLabel.textContent = this.cpu ? `vs CPU (${this.cpu.difficulty.label})` : 'Local 2P';
    if (primaryLabel) primaryLabel.textContent = 'P1';
    if (primaryValue) primaryValue.textContent = 'Arrows';
    if (secondaryLabel && secondaryValue) {
      secondaryLabel.style.display = '';
      secondaryValue.style.display = '';
      secondaryLabel.textContent = this.cpu ? 'CPU' : 'P2';
      secondaryValue.textContent = this.cpu ? this.cpu.difficulty.label : 'WASD';
    }
    if (levelBox) levelBox.style.display = 'none';
    this.updateHighScoreDisplay();
  }

  private resetGames(): void {
    const seed = generateReplaySeed();
    for (const p of this.players) {
      p.game.reset({ seed: seed + (p === this.players[1] ? 1 : 0) });
      p.stepper.reset();
      p.lastPiecesPlaced = p.game.runStats.piecesPlaced;
      p.lastLevel = p.game.level;
      Object.assign(p.actionTimers, emptyTimers());
    }
    this.cpu?.reset(seed ^ 0x5bd1e995);
  }

  private enableSplitScreen(): void {
    const wgpu = this.viewWebGPU;
    wgpu.splitScreen.active = true;
    if (wgpu.particleSystem) {
      wgpu.particleSystem.maxParticles = SPLIT_PARTICLE_CAP;
    }
    document.body.classList.add('versus-layout');
    const p2Panels = document.querySelectorAll('.p2-panel');
    p2Panels.forEach((el) => ((el as HTMLElement).style.display = ''));
  }

  private disableSplitScreen(): void {
    this.viewWebGPU.splitScreen.active = false;
    this.viewWebGPU.splitScreen.stateB = null;
    document.body.classList.remove('versus-layout');
    document.querySelectorAll('.p2-panel').forEach((el) => {
      (el as HTMLElement).style.display = 'none';
    });
  }

  private showPauseMenu(): void {
    const menu = document.getElementById('pause-menu');
    if (menu) menu.style.display = 'flex';
    onPauseMenuOpen();
  }

  private hidePauseMenu(): void {
    const menu = document.getElementById('pause-menu');
    if (menu) menu.style.display = 'none';
    onPauseMenuClose();
  }

  private handleKeyDown(event: KeyboardEvent): void {
    if (event.repeat) return;
    if (!this.isPlaying && !this.isPaused) return;
    const code = event.code;
    if (code === 'Escape' || code === 'Enter') {
      this.togglePause();
      return;
    }
    if (!this.isPlaying || this.isPaused) return;

    for (let i = 0; i < 2; i++) {
      const slot = this.players[i]!;
      if (i === 1 && this.cpu) continue; // the computer owns player 2's board
      const action = slot.keyMap[code];
      if (!action || slot.game.isRunEnded || slot.keys[code]) continue;
      this.keyboardSource.set(code, action, true);
      this.readPlayerInput(i as 0 | 1, this.keyboardSource);
      this.updateInputDisplay(i as 0 | 1);
      event.preventDefault();
      return;
    }
  }

  private handleKeyUp(event: KeyboardEvent): void {
    const code = event.code;
    this.players.forEach((slot, index) => {
      const action = slot.keyMap[code];
      if (action) {
        this.keyboardSource.set(code, action, false);
        this.readPlayerInput(index as 0 | 1, this.keyboardSource);
      }
      this.updateInputDisplay(index as 0 | 1);
    });
  }

  private readPlayerInput(player: 0 | 1, source: InputSource): void {
    const slot = this.players[player];
    source.read(({ action, code, kind, repeat }) => {
      if (kind === 'release') {
        this.releaseInput(slot, code);
      } else if (kind === 'sync') {
        if (!slot.keys[code] && (action === 'left' || action === 'right')) slot.lastDirection = action;
        slot.keys[code] = true;
      } else {
        if (kind === 'press') {
          slot.keys[code] = true;
          if (action === 'left' || action === 'right') slot.lastDirection = action;
        }
        if (!repeat) slot.game.runStats.recordInput();
        this.executeAction(player, action);
        if (action === 'left' || action === 'right' || action === 'down') slot.actionTimers[action] = 0;
      }
      return this.isPlaying && !slot.game.isRunEnded;
    });
  }

  private updateInputDisplay(player: 0 | 1): void {
    const slot = this.players[player];
    this.inputDisplay.setHeldActions(player === 0 ? 1 : 2,
      GAMEPAD_ACTIONS.filter((action) => Object.keys(slot.keys).some((key) => slot.keys[key] && slot.keyMap[key] === action)));
  }

  private releaseInput(slot: PlayerSlot, code: string): void {
    if (!slot.keys[code]) return;
    slot.keys[code] = false;
    const action = slot.keyMap[code];
    if ((action !== 'left' && action !== 'right') || slot.lastDirection !== action) return;
    if (Object.keys(slot.keys).some((key) => slot.keys[key] && slot.keyMap[key] === action)) return;
    const other = action === 'left' ? 'right' : 'left';
    slot.lastDirection = Object.keys(slot.keys).some((key) => slot.keys[key] && slot.keyMap[key] === other) ? other : null;
  }

  private executeAction(player: 0 | 1, action: Action): void {
    const slot = this.players[player];
    const g = slot.game;
    if (g.isRunEnded) return;

    if (action === 'hardDrop') {
      this.hardDrop(player, REPLAY_ACTION.HARD_DROP);
      return;
    }
    const couldHold = g.canHold;
    slot.stepper.press(actionNameToMask(action));
    switch (action) {
      case 'left':
      case 'right':
      case 'down':
        this.soundManager.playMove(action, g.activPiece?.x ?? 4);
        break;
      case 'rotateCW':
      case 'rotateCCW':
        this.soundManager.playRotate();
        break;
      case 'hold':
        if (couldHold) this.soundManager.playHold();
        break;
    }
  }

  /** Apply one bot action mask to player 2 through the same step a human's keys end up in. */
  private applyCpuMask(mask: number): void {
    const g = this.players[1].game;
    if (g.isRunEnded) return;
    if (mask & REPLAY_ACTION.HARD_DROP) {
      this.hardDrop(1, mask);
      return;
    }
    const couldHold = g.canHold;
    this.players[1].stepper.press(mask);
    if (mask & REPLAY_ACTION.HOLD && couldHold) this.soundManager.playHold();
  }

  /** Press `mask` (which includes HARD_DROP) on `player`'s board and present the drop. */
  private hardDrop(player: 0 | 1, mask: number): void {
    const slot = this.players[player];
    const g = slot.game;
    const couldHold = g.canHold;
    const r = slot.stepper.press(mask);
    if (mask & REPLAY_ACTION.HOLD && couldHold) this.soundManager.playHold();
    if (!r.hardDropped) return;
    this.soundManager.playHardDrop();

    // Use view's onHardDrop hook for particle systems/visual parity
    if (this.view.onHardDrop) {
      this.view.onHardDrop(r.dropX, r.dropGhostY, r.dropDist, r.dropColorIdx);
    }

    if (r.linesCleared.length > 0) {
      const combo = g.scoreEvent?.combo ?? 0;
      this.soundManager.playLineClear(r.linesCleared.length, combo, false, g.activPiece?.x ?? 4);
      announceLineClear(
        r.linesCleared.length,
        g.score,
        combo,
        r.tSpin,
        player === 0 ? 'Player 1' : 'Player 2',
      );
      this.sendAttack(player, r.linesCleared.length, r.tSpin);
    } else if (r.locked) {
      this.soundManager.playLock(g.activPiece?.type ?? 'T', g.activPiece?.x ?? 4);
    }
    if (g.isRunEnded) this.onPlayerDefeated(player);
  }

  private sendAttack(from: 0 | 1, linesCleared: number, tSpin: TSpinResult): void {
    const rows = attackRowsFromClear(linesCleared, tSpin);
    if (rows > 0) {
      this.players[1 - from]!.game.queueGarbage(rows);
    }
  }

  private onPlayerDefeated(loser: 0 | 1): void {
    const winner = (1 - loser) as 0 | 1;
    this.wins[winner]++;
    this.updateHighScoreDisplay();
    this.soundManager.playGameOver();
    const winnerState = this.players[winner].game.getState();
    announce(`${winner === 1 && this.cpu ? 'The computer' : `Player ${winner + 1}`} wins. Score ${winnerState.score.toLocaleString()}.`);
    this.isPlaying = false;
    this.inputDisplay.clear();
    this.inputDisplay.hide();
    startGamepadMenu();
    if (this.gameLoopID) cancelAnimationFrame(this.gameLoopID);
    this.gameLoopID = null;
    const state = this.players[winner].game.getState();
    this.view.renderEndScreen(state);
    this.disableSplitScreen();
  }

  private handleInput(slot: PlayerSlot, player: 0 | 1, dt: number): void {
    if (slot.game.isRunEnded) return;
    const timing = player === 0 ? this.inputSettings.players.player1.timing : this.inputSettings.players.player2.timing;
    if (slot.lastPiecesPlaced !== slot.game.runStats.piecesPlaced) {
      applyDasCut(slot.actionTimers, timing);
      slot.lastPiecesPlaced = slot.game.runStats.piecesPlaced;
    }
    const move = (action: 'left' | 'right' | 'down'): boolean => {
      const x = slot.game.activPiece.x;
      const y = slot.game.activPiece.y;
      slot.stepper.press(actionNameToMask(action));
      return slot.game.activPiece.x !== x || slot.game.activPiece.y !== y;
    };
    processDasArrInput({
      keys: slot.keys, keyMap: slot.keyMap, actionTimers: slot.actionTimers,
      lastDirection: slot.lastDirection, timing: repeatTiming(timing, slot.game.getEffectiveLevel()),
      moveLeft: () => move('left'), moveRight: () => move('right'), moveDown: () => move('down'),
    }, dt);
  }

  private gameLoop(): void {
    const animate = (time: number) => {
      if (!this.isPlaying || this.isPaused) return;
      let keepGoing = false;
      try {
        keepGoing = this.runFrame(time);
      } catch (err) {
        reportFrameError(err);
      }
      if (keepGoing) this.gameLoopID = requestAnimationFrame(animate);
    };
    this.gameLoopID = requestAnimationFrame(animate);
  }

  /** Rules advance in fixed SIM_TICK_MS ticks; rendering follows the real frame delta. */
  private runFrame(time: number): boolean {
    if (!this.isPlaying || this.isPaused) return false;
    const dt = clampDt(time - this.lastTime);
    this.lastTime = time;

    this.simAccumMs += dt;
    let ticks = 0;
    while (this.simAccumMs >= SIM_TICK_MS && ticks < MAX_CATCHUP_TICKS) {
      this.simAccumMs -= SIM_TICK_MS;
      ticks++;
      if (!this.runTick()) return false;
    }
    if (ticks >= MAX_CATCHUP_TICKS && this.simAccumMs >= SIM_TICK_MS) this.simAccumMs = 0;

    if (this.players[0].game.isRunEnded && this.players[1].game.isRunEnded) return false;

    const s0 = this.players[0].game.getState();
    const s1 = this.players[1].game.getState();
    this.updateVersusHud(s0, s1);
    this.viewWebGPU.state = s0;
    this.viewWebGPU.splitScreen.stateB = s1;
    if (this.view.renderDualScreen) {
      const g0 = this.players[0].game;
      const g1 = this.players[1].game;
      const ghostY1 = g0.activPiece ? g0.getGhostY() : 0;
      const ghostY2 = g1.activPiece ? g1.getGhostY() : 0;
      this.view.renderDualScreen(s0, s1, [-9, 0], [9, 0], ghostY1, ghostY2);
    }
    this.view.renderMainScreen(s0);
    this.renderSidePanels(s0, s1);
    this.viewWebGPU.render(dt / 1000);
    return true;
  }

  /** One rules tick for both boards. Returns false once the round is over. */
  private runTick(): boolean {
    const samples = gamepadInput.poll();
    if (samples.some((sample) => sample.pressed & GAMEPAD_MENU.pause)) {
      this.pause();
      return false;
    }
    for (let i = 0; i < 2; i++) {
      const slot = this.players[i]!;
      if (slot.game.isRunEnded) continue;
      if (i === 1 && this.cpu) {
        this.cpu.advance(SIM_TICK_MS, slot.game, (mask) => this.applyCpuMask(mask));
      } else {
        const sample = samples[i]!;
        this.gamepadSource.setSample(sample);
        this.readPlayerInput(i as 0 | 1, this.gamepadSource);
        if (!this.isPlaying || slot.game.isRunEnded) return false;
        this.updateInputDisplay(i as 0 | 1);
        this.handleInput(slot, i as 0 | 1, SIM_TICK_MS);
      }
      if (!this.isPlaying) return false; // a CPU hard drop can end the round

      const result = slot.stepper.advance();

      const level = slot.game.getEffectiveLevel();
      if (level > slot.lastLevel) {
        this.soundManager.playLevelUp(level);
        const who = i === 0 ? 'Player 1' : 'Player 2';
        announce(`${who}. Level ${level}.`);
        slot.lastLevel = level;
      }

      if (result.linesCleared.length > 0) {
        const combo = slot.game.scoreEvent?.combo ?? 0;
        this.soundManager.playLineClear(result.linesCleared.length, combo, false, 4);
        announceLineClear(
          result.linesCleared.length,
          slot.game.score,
          combo,
          result.tSpin,
          i === 0 ? 'Player 1' : 'Player 2',
        );
        this.sendAttack(i as 0 | 1, result.linesCleared.length, result.tSpin);
        this.viewWebGPU.onLineClear?.(
          result.linesCleared,
          result.tSpin,
          combo,
          false,
          false,
        );
      } else if (result.locked) {
        this.soundManager.playLock(slot.game.activPiece?.type ?? 'T', 4);
      }
      if (result.gameOver || slot.game.isRunEnded) {
        this.onPlayerDefeated(i as 0 | 1);
        return false;
      }
    }
    return true;
  }

  private updateVersusHud(s0: ReturnType<Game['getState']>, s1: ReturnType<Game['getState']>): void {
    const score = document.getElementById('score');
    const lines = document.getElementById('lines');
    const scoreP2 = document.getElementById('score-p2');
    const linesP2 = document.getElementById('lines-p2');
    if (score) score.textContent = s0.score.toLocaleString();
    if (lines) lines.textContent = String(s0.lines);
    if (scoreP2) scoreP2.textContent = s1.score.toLocaleString();
    if (linesP2) linesP2.textContent = String(s1.lines);
  }

  private renderSidePanels(
    s0: ReturnType<Game['getState']>,
    s1: ReturnType<Game['getState']>,
  ): void {
    this.view.renderPiece(this.players[0].nextCtx, s0.nextPiece);
    this.view.renderPiece(this.players[0].holdCtx, s0.holdPiece);
    this.view.renderPiece(this.players[1].nextCtx, s1.nextPiece);
    this.view.renderPiece(this.players[1].holdCtx, s1.holdPiece);
  }
}
