import { useEffect } from "react";
import { TaskforceBody, TaskforceStack, type TaskforceBodyProps } from "../../../../features/commodore/client/taskforce/taskforce.js";
import { useTaskforce, wasTaskforceRemoved } from "../../../../features/commodore/client/taskforce/state.js";
import { focusCommodoreComposer } from "../../../../features/commodore/client/commodore-composer-bridge.js";

export function CompanionRoomChat({ id, title, language, readingPosition, closeLabel, onClose, onOpenObjective }: {
  readonly id: string;
  readonly readingPosition?: TaskforceBodyProps["readingPosition"];
  readonly title: string | null;
  readonly language: "ko" | "en";
  readonly closeLabel: string;
  readonly onClose: () => void;
  readonly onOpenObjective: (owner: string, id: string) => void;
}) {
  const { state } = useTaskforce(id);
  const removed = wasTaskforceRemoved(id);
  useEffect(() => {
    if (!state?.id) return;
    const frame = requestAnimationFrame(() => focusCommodoreComposer(id));
    return () => cancelAnimationFrame(frame);
  }, [id, state?.id]);

  return (
    <>
      <header className="companion-chat-head">
        {state && <TaskforceStack members={state.members} />}
        <div className="companion-chat-identity">
          <h1 className="companion-chat-name">{state?.name ?? title}</h1>
        </div>
        <div className="companion-chat-actions">
          <button type="button" className="companion-chat-head-btn is-close" data-companion-chat-close="true"
            aria-label={closeLabel} onClick={onClose}>×</button>
        </div>
      </header>
      <div className="companion-chat-body conversation-column" data-companion-room={id}>
        {removed ? <p role="status">{language === "ko" ? "삭제된 모임입니다." : "This taskforce has been deleted."}</p> : (
          <TaskforceBody id={id} language={language} readingPosition={readingPosition} onOpenReportDetail={onOpenObjective} onOpenBoardAction={onOpenObjective} />
        )}
      </div>
    </>
  );
}
