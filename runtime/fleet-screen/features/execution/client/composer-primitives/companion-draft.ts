import type { DesktopCompanionDraft } from "../../../../slots/index.js";

export type IncomingDraft = DesktopCompanionDraft;
export type CapturedDraft = Omit<IncomingDraft, "expiresAt" | "finish"> & { accepted(): void };

/** 서버별 입력창이 마운트되기 전에도 한 번만 받고, 시한이 지나면 원문은 컴패니언에 남긴다. */
export function offerCompanionDraft(draft: {
  read(): { readonly incoming?: IncomingDraft | null };
  update(patch: { incoming: IncomingDraft | null }): void;
}, offer: IncomingDraft): void {
  if (offer.expiresAt <= Date.now() || draft.read().incoming) return offer.finish(false);
  const incoming: IncomingDraft = {
    ...offer,
    finish(accepted) {
      if (draft.read().incoming !== incoming) return;
      clearTimeout(timer);
      draft.update({ incoming: null });
      offer.finish(accepted);
    },
  };
  const timer = setTimeout(() => incoming.finish(false), offer.expiresAt - Date.now());
  draft.update({ incoming });
}
