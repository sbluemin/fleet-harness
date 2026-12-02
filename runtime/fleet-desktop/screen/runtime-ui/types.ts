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

export type RuntimeUiDialog =
  | { readonly kind: "add-managed" }
  | { readonly kind: "managed-details"; readonly target: string };

export interface RuntimeUiState {
  readonly dialog: RuntimeUiDialog | null;
  readonly locale: RuntimeUiLocale;
}

export interface RuntimeUiController {
  getState(): RuntimeUiState;
  subscribe(listener: () => void): () => void;
  openAddManaged(): void;
  openDetails(target: string): void;
  close(): void;
  setLocale(locale: string): void;
}
