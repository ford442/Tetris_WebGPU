import type { PlayerIndex } from './actions.js';

/**
 * Which local player each connected pad drives. Solo play: every pad is player 1. Versus: a pad
 * claims a slot on its first press — its remembered player (by pad id) if free, else the first free
 * one — and a third pad is ignored. A disconnected pad frees its slot, so unplugging and replugging
 * (or a pad that dropped mid-match) takes its seat back.
 */
export class PadAssigner {
  private readonly slots = new Map<number, PlayerIndex>();

  constructor(
    private readonly playerCount: () => 1 | 2,
    private readonly preferred: (padId: string) => PlayerIndex | undefined,
  ) {}

  playerFor(padIndex: number): PlayerIndex | null {
    return this.slots.get(padIndex) ?? null;
  }

  /** Give `padIndex` a seat; null when every seat is taken. Idempotent. */
  claim(padIndex: number, padId: string): PlayerIndex | null {
    const existing = this.slots.get(padIndex);
    if (existing !== undefined) return existing;
    if (this.playerCount() === 1) {
      this.slots.set(padIndex, 0);
      return 0;
    }
    const taken = new Set(this.slots.values());
    const want = this.preferred(padId);
    const order: PlayerIndex[] = want === 1 ? [1, 0] : [0, 1];
    for (const p of order) {
      if (!taken.has(p)) {
        this.slots.set(padIndex, p);
        return p;
      }
    }
    return null;
  }

  release(padIndex: number): void {
    this.slots.delete(padIndex);
  }

  clear(): void {
    this.slots.clear();
  }

  /** Seats now: pad index → player. */
  assignments(): ReadonlyMap<number, PlayerIndex> {
    return this.slots;
  }

  /** The pad driving `player`, if any. */
  padOf(player: PlayerIndex): number | null {
    for (const [pad, p] of this.slots) if (p === player) return pad;
    return null;
  }
}
