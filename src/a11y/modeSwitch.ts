/** End the old match before starting the selected one; replay data remains saved. */
export function switchPausedMode(
  mode: string,
  stopSolo: () => void,
  stopVersus: () => void,
  stopOnline: () => void,
  hideReplay: () => void,
  selectMode: (mode: string) => void,
  start: () => void,
): void {
  stopSolo();
  stopVersus();
  stopOnline();
  hideReplay();
  selectMode(mode);
  start();
}
