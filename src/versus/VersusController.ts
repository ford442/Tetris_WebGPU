/**
 * Local split-screen 2P — dual Game instances, garbage attacks, shared WebGPU view.
 */

import Game from '../game.js';
import type { IView } from '../view/IView.js';
import type { WebGPUViewHost } from '../view/viewTypes.js';
import type SoundManager from '../sound.js';
import type { PlayerAction } from './inputMaps.js';
import { loadGameSettings } from '../config/gameSettings.js';
import type { Action, PlayerIndex } from '../input/actions.js';
import { DasArr } from '../input/dasArr.js';
import { HeldActions } from '../input/heldActions.js';
import { InputProfile } from '../input/inputProfile.js';
import type { ActionEvent, InputObserver, InputSink, InputSource, SystemCommand } from '../input/inputSource.js';
import { KeyboardSource } from '../input/keyboardSource.js';
import { GamepadSource, type RumbleKind } from '../input/gamepadSource.js';
import { PadAssigner } from '../input/padAssigner.js';
import { summarizeMovement } from '../ui/controlsReference.js';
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
import { FrameStepper, MAX_CATCHUP_TICKS, SIM_TICK_MS, gravityIntervalMs } from '../replay/frameStepper.js';
import { CpuOpponent } from '../bot/CpuOpponent.js';
import { actionNameToMask, REPLAY_ACTION } from '../replay/actions.js';

interface PlayerSlot {
  game: Game;
  /** Controls this player is holding right now (keyboard and pad alike). */
  held: HeldActions;
  /** This player's own auto-repeat state; handling values come from the profile per player. */
  dasArr: DasArr;
  /** `runStats.piecesPlaced` at the last tick: a change means a piece locked (DAS cut delay). */
  lastPlaced: number;
  /** The shared rules step for this board (gravity, lock delay, mode clock). */
  stepper: FrameStepper;
  lastLevel: number;
  holdCtx: CanvasRenderingContext2D;
  nextCtx: CanvasRenderingContext2D;
}

export default class VersusController implements InputSink {
  readonly players: [PlayerSlot, PlayerSlot];
  view: IView;
  viewWebGPU: WebGPUViewHost;
  soundManager: SoundManager;
  isPlaying = false;
  isPaused = false;
  gameLoopID: number | null = null;
  wins: [number, number] = [0, 0];

  /** When set, player 2 is the computer: no keyboard, inputs come from the bot as action masks. */
  private cpu: CpuOpponent | null = null;

  private lastTime = 0;
  /** Real time not yet consumed by fixed SIM_TICK_MS rules ticks. */
  private simAccumMs = 0;
  private needsReset = false;
  private boundKeyDown: (e: KeyboardEvent) => void;
  private readonly inputSources: InputSource[];
  private readonly gamepad: GamepadSource;
  /** The input display (if shown) watching accepted presses of either player. */
  inputObserver: InputObserver | null = null;
  private boundBlurOrHidden!: () => void;
  private boundVisibilityChange!: () => void;

  constructor(
    view: IView,
    soundManager: SoundManager,
    holdP1: CanvasRenderingContext2D,
    nextP1: CanvasRenderingContext2D,
    holdP2: CanvasRenderingContext2D,
    nextP2: CanvasRenderingContext2D,
    readonly profile: InputProfile = new InputProfile(loadGameSettings().controls),
  ) {
    this.view = view;
    this.viewWebGPU = view as WebGPUViewHost;
    this.soundManager = soundManager;

    const g0 = new Game();
    const g1 = new Game({ wasmBoardId: 1 });
    g0.setMode('versus');
    g1.setMode('versus');
    g0.view = view;
    g1.view = view;

    this.players = [
      {
        game: g0,
        held: new HeldActions(),
        dasArr: new DasArr(),
        lastPlaced: 0,
        stepper: new FrameStepper(g0),
        lastLevel: 1,
        holdCtx: holdP1,
        nextCtx: nextP1,
      },
      {
        game: g1,
        held: new HeldActions(),
        dasArr: new DasArr(),
        lastPlaced: 0,
        stepper: new FrameStepper(g1),
        lastLevel: 1,
        holdCtx: holdP2,
        nextCtx: nextP2,
      },
    ];

    this.boundKeyDown = this.handleKeyDown.bind(this);
    document.addEventListener('keydown', this.boundKeyDown);

    // Two seats: a pad claims one on its first press (its remembered player if free, else the first free).
    const assigner = new PadAssigner(() => 2, (id) => this.profile.controls.gamepad.players[id]);
    this.gamepad = new GamepadSource(profile, assigner);
    this.inputSources = [
      new KeyboardSource(profile, { preventDefault: () => this.isPlaying && !this.isPaused }),
      this.gamepad,
    ];
    for (const source of this.inputSources) source.attach(this);

    this.boundBlurOrHidden = () => {
      if (this.isPlaying && !this.isPaused) {
        this.pause();
      }
    };
    window.addEventListener('blur', this.boundBlurOrHidden);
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
    for (const source of this.inputSources) source.detach();
    document.removeEventListener('keydown', this.boundKeyDown);
    window.removeEventListener('blur', this.boundBlurOrHidden);
    document.removeEventListener('visibilitychange', this.boundVisibilityChange);
    this.disableSplitScreen();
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
    this.lastTime = performance.now();
    this.simAccumMs = 0;
    this.releaseAllInputs();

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

    // Clear held controls and charges so DAS doesn't keep running after alt-tab
    this.releaseAllInputs();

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
    this.lastTime = performance.now();
    this.simAccumMs = 0;
    this.releaseAllInputs();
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
    this.releaseAllInputs();
    this.disableSplitScreen();
    this.hidePauseMenu();
  }

  reset(): void {
    this.resetGames();
    this.isPaused = false;
    this.play();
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
    if (primaryValue) primaryValue.textContent = summarizeMovement(this.profile.controls.bindings[0]);
    if (secondaryLabel && secondaryValue) {
      secondaryLabel.style.display = '';
      secondaryValue.style.display = '';
      secondaryLabel.textContent = this.cpu ? 'CPU' : 'P2';
      secondaryValue.textContent = this.cpu
        ? this.cpu.difficulty.label
        : summarizeMovement(this.profile.controls.bindings[1]);
    }
    if (levelBox) levelBox.style.display = 'none';
    this.updateHighScoreDisplay();
  }

  private resetGames(): void {
    const seed = generateReplaySeed();
    for (const p of this.players) {
      p.game.reset({ seed: seed + (p === this.players[1] ? 1 : 0) });
      p.stepper.reset();
      p.lastLevel = p.game.level;
      p.lastPlaced = p.game.runStats.piecesPlaced;
      p.held.clear();
      p.dasArr.reset();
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

  /** Pause keys only; bound action keys arrive through the KeyboardSource. */
  private handleKeyDown(event: KeyboardEvent): void {
    if (event.repeat) return;
    if (event.code === 'Escape' || event.code === 'Enter') this.togglePause();
  }

  /** InputSink: a key or pad button for one of the two boards. */
  onAction(event: ActionEvent): void {
    const slot = this.players[event.player];
    if (!slot) return;
    if (event.phase === 'up') {
      this.inputObserver?.observe(event);
      const action = slot.held.release(event.token);
      if (action !== undefined) slot.dasArr.release(action, slot.held);
      return;
    }
    if (!this.isPlaying || this.isPaused) return;
    if (event.player === 1 && this.cpu) return; // the computer owns player 2's board
    if (slot.game.isRunEnded) return;
    if (!slot.held.hold(event.token, event.action)) return;
    slot.game.runStats.recordKeyPress();
    this.inputObserver?.observe(event);
    this.executeAction(event.player, event.action);
    slot.dasArr.press(event.action);
  }

  onCommand(command: SystemCommand): void {
    if (command === 'pause') this.togglePause();
  }

  private releaseAllInputs(): void {
    for (const source of this.inputSources) source.releaseAll();
    for (const player of this.players) {
      player.held.clear();
      player.dasArr.reset();
    }
    this.inputObserver?.clear();
  }

  private rumble(player: PlayerIndex, kind: RumbleKind, lines = 0): void {
    this.gamepad.rumble(player, kind, lines);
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
    if (r.linesCleared.length === 0) this.rumble(player, 'hardDrop');

    // Use view's onHardDrop hook for particle systems/visual parity
    if (this.view.onHardDrop) {
      this.view.onHardDrop(r.dropX, r.dropGhostY, r.dropDist, r.dropColorIdx);
    }

    if (r.linesCleared.length > 0) {
      this.rumble(player, 'lineClear', r.linesCleared.length);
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
    if (this.gameLoopID) cancelAnimationFrame(this.gameLoopID);
    this.gameLoopID = null;
    const state = this.players[winner].game.getState();
    this.view.renderEndScreen(state);
    this.disableSplitScreen();
  }

  /** Held directions → moves for one board, with that player's own handling. */
  private handleInput(player: PlayerIndex, dt: number): void {
    const slot = this.players[player];
    if (slot.game.isRunEnded) return;
    const handling = this.profile.handling(player);

    const placed = slot.game.runStats.piecesPlaced;
    if (placed !== slot.lastPlaced) {
      slot.lastPlaced = placed;
      if (handling.dasCutDelay > 0) slot.dasArr.cut(handling.dasCutDelay);
    }

    const step = (action: 'left' | 'right' | 'down'): boolean => {
      const piece = slot.game.activPiece;
      const x = piece?.x;
      const y = piece?.y;
      slot.stepper.press(actionNameToMask(action));
      const after = slot.game.activPiece;
      return after?.x !== x || after?.y !== y;
    };
    slot.dasArr.update(
      dt,
      slot.held,
      handling,
      { left: () => step('left'), right: () => step('right'), down: () => step('down') },
      gravityIntervalMs(slot.game.getEffectiveLevel()),
    );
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
    // The one gamepad sample of this tick (the keyboard is event driven).
    this.gamepad.poll();
    if (!this.isPlaying) return false; // a pad's Start / disconnect paused the round

    for (let i = 0; i < 2; i++) {
      const slot = this.players[i]!;
      if (slot.game.isRunEnded) continue;
      if (i === 1 && this.cpu) {
        this.cpu.advance(SIM_TICK_MS, slot.game, (mask) => this.applyCpuMask(mask));
      } else {
        this.handleInput(i as PlayerIndex, SIM_TICK_MS);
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
        this.rumble(i as PlayerIndex, 'lineClear', result.linesCleared.length);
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