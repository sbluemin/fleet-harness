/** Electron 단축키 표기를 사람이 읽는 표기로 바꾼다. */
export function formatCompanionShortcutLabel(accelerator: string, apple: boolean): string {
  if (!apple) return accelerator.replace(/CommandOrControl/g, "Ctrl");
  return accelerator
    .replace(/CommandOrControl/g, "⌘")
    .replace(/Command/g, "⌘")
    .replace(/Alt/g, "⌥")
    .replace(/Shift/g, "⇧")
    .replace(/Control/g, "⌃");
}
