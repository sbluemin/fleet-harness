export type {
  BridgeManagedConsoleDetails,
  BridgeManagedFailure,
  BridgeManagedLifecycle,
  BridgeManagedPath,
  BridgeManagedRelation,
  BridgeOsPermissionStatus,
} from "../bridge-client.js";

export type RuntimeUiLocale = "en" | "ko";

/** The management view of one Console. */
export interface RuntimeUiDialog { readonly target: string; }

export interface RuntimeUiState {
  readonly dialog: RuntimeUiDialog | null;
  readonly locale: RuntimeUiLocale;
}

export interface RuntimeUiController {
  getState(): RuntimeUiState;
  subscribe(listener: () => void): () => void;
  openDetails(target: string): void;
  close(): void;
  setLocale(locale: string): void;
}
