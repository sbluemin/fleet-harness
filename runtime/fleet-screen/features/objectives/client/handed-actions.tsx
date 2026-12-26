import { useContext, useState, type ReactNode } from "react";

import { MAX_RETURN_ANNOTATION, type PersonHoldTarget } from "@fleet-console/protocol/features/objectives/shared/types";
import { CommodoreLinkNavigation } from "../../commodore/client/commodore-link-navigation.js";
import type { getT } from "./i18n/index.js";
import { returnPersonHold } from "./objectives-state.js";

export function HandedActions({ objectiveId, target, busy, error, hint, t, onRun, children }: {
  readonly objectiveId: string;
  readonly target: PersonHoldTarget;
  readonly busy: boolean;
  readonly error: string | null;
  readonly hint?: string;
  readonly t: ReturnType<typeof getT>;
  readonly onRun: (work: () => Promise<void>) => void;
  readonly children: ReactNode;
}) {
  const [annotation, setAnnotation] = useState<string | null>(null);
  const mobile = !!useContext(CommodoreLinkNavigation);
  const reason = t(mobile ? "objectives.review.reason" : "objectives.decision.returnAnnotation");
  const label = t("objectives.decision.giveBack");
  return (
    <>
      {annotation !== null ? (
        <textarea
          className="commodore-person-inbox-note"
          autoFocus
          rows={2}
          maxLength={MAX_RETURN_ANNOTATION}
          aria-label={reason}
          placeholder={reason}
          value={annotation}
          disabled={busy}
          onChange={(event) => setAnnotation(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.nativeEvent.isComposing || event.keyCode === 229) event.stopPropagation();
          }}
        />
      ) : null}
      <div className="group-card-foot objectives-handed-actions">
        {error ? <span className="group-card-error" role="alert">{error}</span>
          : hint && annotation === null ? <span className="group-card-route">{hint}</span> : null}
        {annotation === null ? (
          <>
            <button type="button" className="group-card-send is-quiet" disabled={busy} onClick={() => setAnnotation("")}>{label}</button>
            {children}
          </>
        ) : (
          <>
            <button type="button" className="group-card-send is-quiet" disabled={busy} onClick={() => setAnnotation(null)}>{t("objectives.link.cancel")}</button>
            <button type="button" className="group-card-send" disabled={busy} onClick={() => onRun(() => returnPersonHold(objectiveId, target, annotation))}>{mobile ? t("objectives.review.confirm") : label}</button>
          </>
        )}
      </div>
    </>
  );
}
