/** Rules version 1 preserves the historical skipped SRS kick tests. */
export const LEGACY_RULES_VERSION = 1 as const;
export const CURRENT_RULES_VERSION = 2 as const;
export type RulesVersion = typeof LEGACY_RULES_VERSION | typeof CURRENT_RULES_VERSION;

export function parseRulesVersion(value: unknown): RulesVersion {
  if (value === undefined) return LEGACY_RULES_VERSION;
  if (value === LEGACY_RULES_VERSION || value === CURRENT_RULES_VERSION) return value;
  throw new Error(`unsupported rules version: ${String(value)}`);
}
