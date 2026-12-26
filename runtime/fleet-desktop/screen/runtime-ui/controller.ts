import { resolveRuntimeUiLocale } from "./messages.js";
import type { OpenAddManagedOptions, RuntimeUiController, RuntimeUiState } from "./types.js";

export function createRuntimeUiController(initialLocale: string = "en"): RuntimeUiController {
  let state: RuntimeUiState = {
    dialog: null,
    locale: resolveRuntimeUiLocale(initialLocale),
  };
  const listeners = new Set<() => void>();

  const publish = (next: RuntimeUiState): void => {
    state = next;
    for (const listener of [...listeners]) {
      listener();
    }
  };

  return {
    getState() {
      return state;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    openAddManaged(options?: OpenAddManagedOptions) {
      const nextOnBack = options?.onBack;
      if (state.dialog?.kind === "add-managed" && state.dialog.onBack === nextOnBack && state.dialog.distro === options?.distro) return;
      publish({
        ...state,
        dialog: { kind: "add-managed", ...(nextOnBack ? { onBack: nextOnBack } : {}), ...(options?.distro ? { distro: options.distro } : {}) },
      });
    },
    openDetails(target: string) {
      if (typeof target !== "string" || target.trim().length === 0) return;
      if (state.dialog?.kind === "managed-details" && state.dialog.target === target) return;
      publish({ ...state, dialog: { kind: "managed-details", target } });
    },
    close() {
      if (state.dialog === null) return;
      publish({ ...state, dialog: null });
    },
    setLocale(rawLocale: string) {
      const nextLocale = resolveRuntimeUiLocale(rawLocale);
      if (state.locale === nextLocale) return;
      publish({ ...state, locale: nextLocale });
    },
  };
}
