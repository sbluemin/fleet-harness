import type { CompanionResumeTarget } from "@fleet-console/protocol/desktop/companion-resume";
import { useT } from "../../../../core/client/src/i18n/index.js";
import { useCompanionResume } from "../../../../core/client/src/integration/companion-resume.js";
import { CaptionTipHost } from "./caption-actions.js";

export function CompanionResumeGlyph() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.35} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="1.8" y="2.6" width="12.4" height="8.6" rx="1.8" />
      <path d="M5.6 13.7h4.8M8 11.2v2.5" />
    </svg>
  );
}

export function CompanionResumeButton({ target }: {
  readonly target: (button: HTMLButtonElement) => CompanionResumeTarget;
}) {
  const resume = useCompanionResume();
  const label = useT()("conversation.pill.resumeInCompanion");
  if (!resume) return null;
  return (
    <CaptionTipHost label={label}>
      <button
        type="button"
        className="fleet-caption-action"
        aria-label={label}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => resume(target(event.currentTarget))}
      >
        <CompanionResumeGlyph />
      </button>
    </CaptionTipHost>
  );
}
