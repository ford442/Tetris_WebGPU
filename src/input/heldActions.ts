import { ACTIONS, type Action } from './actions.js';

/**
 * Which logical actions are physically held right now.
 *
 * A held control is identified by a token that names the control, not the action
 * (`kb:KeyA`, `gp0:stickLeft`), so an action stays held while ANY control bound to it is down
 * (D-pad and stick both mapped to "left", two keys on one action). `isHeld` is O(1): the DAS
 * query that used to scan every key in a `keys` map for each action, every tick.
 */
export class HeldActions {
  private readonly tokens = new Map<string, Action>();
  private readonly counts: Record<Action, number> = {
    left: 0,
    right: 0,
    down: 0,
    rotateCW: 0,
    rotateCCW: 0,
    hardDrop: 0,
    hold: 0,
  };

  /** Mark `token` as holding `action`. False if that control was already held (key auto-repeat). */
  hold(token: string, action: Action): boolean {
    if (this.tokens.has(token)) return false;
    this.tokens.set(token, action);
    this.counts[action]++;
    return true;
  }

  /** Release `token`. Returns the action it was holding, or undefined if it was not held. */
  release(token: string): Action | undefined {
    const action = this.tokens.get(token);
    if (action === undefined) return undefined;
    this.tokens.delete(token);
    this.counts[action]--;
    return action;
  }

  isHeld(action: Action): boolean {
    return this.counts[action] > 0;
  }

  /** Actions currently held, in canonical order. */
  list(): Action[] {
    return ACTIONS.filter((a) => this.counts[a] > 0);
  }

  get size(): number {
    return this.tokens.size;
  }

  /** Every token of one source (`kb:`, `gp0:`), e.g. when a pad disconnects. Returns what was released. */
  releasePrefix(prefix: string): Action[] {
    const released: Action[] = [];
    for (const token of [...this.tokens.keys()]) {
      if (!token.startsWith(prefix)) continue;
      const action = this.release(token);
      if (action !== undefined) released.push(action);
    }
    return released;
  }

  clear(): void {
    this.tokens.clear();
    for (const a of ACTIONS) this.counts[a] = 0;
  }
}
