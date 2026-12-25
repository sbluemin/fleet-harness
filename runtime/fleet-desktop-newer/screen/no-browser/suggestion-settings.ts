export async function loadSuggestionSettings(): Promise<void> {}

export async function saveSuggestionSettings(_enabled: boolean): Promise<void> {}

export function useSuggestionSettings(): {
  readonly settings: null;
  readonly saving: false;
  readonly failed: false;
} {
  return { settings: null, saving: false, failed: false };
}
