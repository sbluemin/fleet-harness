export interface BrowserClientServices {
  readonly pushComposerInbox: (objectiveId: string, entry: { readonly files: readonly File[] }) => void;
}

export function BrowserSessionHost(): null {
  return null;
}
