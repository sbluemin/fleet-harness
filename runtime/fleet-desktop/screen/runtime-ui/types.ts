import type {
  BridgeManagedConsoleDetails,
  BridgeManagedFailure,
  BridgeManagedLifecycle,
  BridgeManagedPath,
  BridgeManagedRelation,
  BridgeOsPermissionStatus,
  BridgeWslDistro,
  BridgeWslInspection,
} from "../bridge-client.js";

export type {
  BridgeManagedConsoleDetails,
  BridgeManagedFailure,
  BridgeManagedLifecycle,
  BridgeManagedPath,
  BridgeManagedRelation,
  BridgeOsPermissionStatus,
  BridgeWslDistro,
  BridgeWslInspection,
};

export type RuntimeUiLocale = "en" | "ko";

export interface OpenAddManagedOptions {
  readonly onBack?: () => void;
  /** The distribution the person already picked elsewhere. */
  readonly distro?: string;
}

export type RuntimeUiDialog =
  | { readonly kind: "add-managed"; readonly onBack?: () => void; readonly distro?: string }
  | { readonly kind: "managed-details"; readonly target: string };

export interface RuntimeUiState {
  readonly dialog: RuntimeUiDialog | null;
  readonly locale: RuntimeUiLocale;
}

export interface RuntimeUiController {
  getState(): RuntimeUiState;
  subscribe(listener: () => void): () => void;
  openAddManaged(options?: OpenAddManagedOptions): void;
  openDetails(target: string): void;
  close(): void;
  setLocale(locale: string): void;
}
