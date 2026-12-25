export const FLEET_DESKTOP_RELEASES_URL = "https://github.com/sbluemin/fleet-harness/releases/latest";

export interface BrowserRailChipModel {
  readonly title: string;
  readonly label: string;
  readonly detail: string;
  readonly open: boolean;
  readonly driving: boolean;
  readonly unavailable: boolean;
  readonly desktopEntry: boolean;
  readonly executionStatus: null;
  readonly toggle: () => void;
}

const DISABLED_CHIP_MODEL: BrowserRailChipModel = Object.freeze({
  title: "",
  label: "",
  detail: "",
  open: false,
  driving: false,
  unavailable: true,
  desktopEntry: false,
  executionStatus: null,
  toggle: () => {},
});

export function useBrowserRailChip(): BrowserRailChipModel {
  return DISABLED_CHIP_MODEL;
}

export function BrowserRailChip(): null {
  return null;
}

export function BrowserDesktopEntryPanel(): null {
  return null;
}
