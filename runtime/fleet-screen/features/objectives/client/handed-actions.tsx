import { useContext, useSyncExternalStore, type ReactNode } from "react";

import { livePersonHold } from "@fleet-console/protocol/features/objectives/shared/board-state";
import { MAX_RETURN_ANNOTATION, type PersonHoldTarget } from "@fleet-console/protocol/features/objectives/shared/types";
import { useOptionalActiveServerStore } from "../../../core/client/src/runtime/screen-context.js";
import { createServerBucket } from "../../../core/client/src/runtime/server-bucket.js";
import { CommodoreLinkNavigation } from "../../commodore/client/commodore-link-navigation.js";
import type { getT } from "./i18n/index.js";
import { findAnyObjective, returnPersonHold, subscribeObjectiveOrFinished } from "./objectives-state.js";

// 같은 목표도 다시 검토를 맡길 수 있다. 접거나 목표를 옮겨도 이번 넘김이 살아 있는 동안만 초안을 공유한다.
const returnDrafts = createServerBucket({
  key: "objectives:return-drafts",
  create(server) {
    const drafts = new Map<string, { value: string; unsubscribe: () => void }>();
    const listeners = new Set<() => void>();
    const keyOf = (id: string, target: PersonHoldTarget) => {
      const objective = findAnyObjective(id, server);
      const hold = objective && !objective.removed && livePersonHold(objective, target);
      return hold ? JSON.stringify([id, target, hold.requestId, hold.at]) : null;
    };
    const clear = (key: string) => {
      drafts.get(key)?.unsubscribe();
      if (drafts.delete(key)) listeners.forEach((notify) => notify());
    };
    return {
      keyOf,
      subscribe(notify: () => void) {
        listeners.add(notify);
        return () => { listeners.delete(notify); };
      },
      read: (key: string | null) => key ? drafts.get(key)?.value ?? null : null,
      write(id: string, target: PersonHoldTarget, key: string | null, value: string | null) {
        if (!key) return;
        if (value === null) return clear(key);
        const draft = drafts.get(key);
        if (draft) draft.value = value;
        else {
          const unsubscribe = subscribeObjectiveOrFinished(() => {
            if (keyOf(id, target) !== key) clear(key);
          });
          drafts.set(key, { value, unsubscribe });
        }
        listeners.forEach((notify) => notify());
      },
      dispose() {
        listeners.clear();
        for (const key of drafts.keys()) clear(key);
      },
    };
  },
  dispose: (bucket) => bucket.dispose(),
});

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
  const server = useOptionalActiveServerStore() ?? undefined;
  const drafts = returnDrafts.useActive();
  const key = drafts.keyOf(objectiveId, target);
  const read = () => drafts.read(key);
  const annotation = useSyncExternalStore(drafts.subscribe, read, read);
  const setAnnotation = (value: string | null) => drafts.write(objectiveId, target, key, value);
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
            <button type="button" className="group-card-send" disabled={busy} onClick={() => onRun(async () => {
              await returnPersonHold(objectiveId, target, annotation, server);
              setAnnotation(null);
            })}>{mobile ? t("objectives.review.confirm") : label}</button>
          </>
        )}
      </div>
    </>
  );
}
