/**
 * Human labels for `KeyboardEvent.code` values. `code` names a physical key position ("KeyZ" is
 * the key where QWERTY has Z), so on other layouts the printed legend differs — where the browser
 * offers `navigator.keyboard.getLayoutMap()` (Chromium) we ask it what is actually printed there.
 */

export type KeyLayoutMap = { get(code: string): string | undefined };

const SPECIAL_LABELS: Record<string, string> = {
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  Space: 'Space',
  Tab: 'Tab',
  Enter: 'Enter',
  NumpadEnter: 'Num Enter',
  Escape: 'Esc',
  Backspace: 'Backspace',
  Delete: 'Del',
  Insert: 'Ins',
  Home: 'Home',
  End: 'End',
  PageUp: 'PgUp',
  PageDown: 'PgDn',
  ShiftLeft: 'L-Shift',
  ShiftRight: 'R-Shift',
  ControlLeft: 'L-Ctrl',
  ControlRight: 'R-Ctrl',
  AltLeft: 'L-Alt',
  AltRight: 'R-Alt',
  MetaLeft: 'L-Meta',
  MetaRight: 'R-Meta',
  CapsLock: 'Caps',
  NumpadAdd: 'Num +',
  NumpadSubtract: 'Num −',
  NumpadMultiply: 'Num ×',
  NumpadDivide: 'Num ÷',
  NumpadDecimal: 'Num .',
};

/** Label for one key. `layout` (optional) supplies what the user's layout prints on that key. */
export function keyLabel(code: string, layout?: KeyLayoutMap | null): string {
  const special = SPECIAL_LABELS[code];
  if (special) return special;
  const printed = layout?.get(code);
  if (printed && printed.length > 0) return printed.length === 1 ? printed.toUpperCase() : printed;
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^Numpad[0-9]$/.test(code)) return `Num ${code.slice(6)}`;
  if (/^F[0-9]{1,2}$/.test(code)) return code;
  return code;
}

export function keyLabels(codes: readonly string[], layout?: KeyLayoutMap | null): string[] {
  return codes.map((c) => keyLabel(c, layout));
}

interface KeyboardWithLayout {
  getLayoutMap?: () => Promise<KeyLayoutMap>;
}

/** The browser's layout map, or null (Firefox / Safari, insecure contexts, a denied permission). */
export async function loadKeyLayoutMap(nav?: object): Promise<KeyLayoutMap | null> {
  try {
    const source = nav ?? (typeof navigator === 'undefined' ? undefined : navigator);
    const kb = (source as { keyboard?: KeyboardWithLayout } | undefined)?.keyboard;
    if (!kb || typeof kb.getLayoutMap !== 'function') return null;
    return await kb.getLayoutMap();
  } catch {
    return null;
  }
}
