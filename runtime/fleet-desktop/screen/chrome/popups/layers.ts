/**
 * Fixed z-index ladder inside `PopupLayerSlot.root` (lane design §6.1).
 *
 * `guard` sits above `dialog` so the user can always reach "Take over / Return / Stop"
 * even when an agent-locked tab has an open page dialog or remote card.
 */

export const CHROME_POPUP_Z = {
  popover: 10,
  dialog: 20,
  toast: 30,
  annotate: 40,
  guard: 50,
} as const;

export type ChromePopupLayerTier = keyof typeof CHROME_POPUP_Z;
