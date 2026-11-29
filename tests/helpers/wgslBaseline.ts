/**
 * Known WGSL compile failures. **Empty on purpose: every shipped module compiles.**
 *
 * The mechanism stays so a regression can be parked here deliberately (with a note saying what the
 * fix is) instead of the gate being switched off. Entries must be cross-checked against real
 * Chromium, which rejects the same module with the same message — not Dawn-vs-Chrome strictness
 * differences. It is deliberately strict in both directions:
 *   - an error that is *not* listed here fails the build (a new break);
 *   - a listed error that no longer occurs also fails the build ("fixed — delete the entry"),
 *     so the list can only shrink.
 * Fixing a shader means deleting its entry here in the same change.
 */

import type { Diagnostic } from './wgslValidate.js';

export interface KnownFailure {
  /** Catalog id. */
  id: string;
  /** Substring of the Tint message. */
  message: string;
  /** Where it is, and the shape of the fix. */
  note: string;
}

export const KNOWN_WGSL_FAILURES: readonly KnownFailure[] = [];

export interface Classified {
  /** Errors not covered by the baseline — these fail the build. */
  unexpected: Diagnostic[];
  /** Errors covered by the baseline. */
  known: Diagnostic[];
  /** Baseline entries for this module that did not occur — these fail the build. */
  stale: KnownFailure[];
}

export function classify(id: string, diagnostics: readonly Diagnostic[], baseline = KNOWN_WGSL_FAILURES): Classified {
  const errors = diagnostics.filter((d) => d.severity === 'error');
  const entries = baseline.filter((b) => b.id === id);
  const known: Diagnostic[] = [];
  const unexpected: Diagnostic[] = [];
  for (const d of errors) {
    (entries.some((b) => d.message.includes(b.message)) ? known : unexpected).push(d);
  }
  const stale = entries.filter((b) => !errors.some((d) => d.message.includes(b.message)));
  return { unexpected, known, stale };
}
