import { SwarmGlyph, modeLabel } from "../../../objectives/client/swarm-glyph.js";
import type { ReactNode } from "react";
import type { ConsoleRosterCommander, ConsoleRosterRun } from "@fleet-console/protocol/desktop/console-section";
import { useConsoleLocale, useT } from "../../../../core/client/src/i18n/index.js";
import { fallbackMongleBase, objectiveRecordAvatarKey, type MongleState } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { isIdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";
import { MongleAvatar } from "../components/mongle-avatar.js";
import { ClusterRowProgress } from "./side-bar-cluster-row.js";

function rosterMongleState(run: ConsoleRosterRun): MongleState {
  return run === "working" ? "running" : run === "waiting" ? "awaiting" : "idle";
}

/** 원격 콘솔의 진행 중 지휘관 — 로컬 진행 행과 같은 아바타·제목·게이지. 조용함 문구는 적지 않고 얼굴만 idle이다. 통합 사이드바의 행에서도 그대로 쓴다. */
export function CommanderRosterRow({ commander, blocked, onOpen, avatar, showCommanderAvatar = true }: {
  readonly commander: ConsoleRosterCommander;
  readonly blocked: boolean;
  readonly onOpen: (row: HTMLElement) => void;
  readonly avatar?: ReactNode;
  readonly showCommanderAvatar?: boolean;
}) {
  const locale = useConsoleLocale();
  const t = useT();
  const run = commander.run === "working" ? t("chrome.consoles.run.working") : commander.run === "waiting" ? t("chrome.consoles.run.waiting") : null;
  const progress = commander.total > 0 ? { done: commander.done, total: commander.total } : null;
  const look = commander.look ?? null;
  const base = look?.base ?? fallbackMongleBase(objectiveRecordAvatarKey(commander.id));
  const tone = look?.tone !== undefined && look.tone !== null && isIdentityTone(look.tone) ? look.tone : null;
  const mode = commander.voyage ? "voyage" as const : commander.executionMode;
  return (
    <li className="side-bar-cluster-row side-bar-cluster-row--conversation" onClick={(event) => {
      if (!blocked && !(event.target as Element).closest("button")) onOpen(event.currentTarget);
    }}>
      {showCommanderAvatar ? (
        <span className="side-bar-cluster-row-glyph" aria-hidden="true">
          {avatar ?? <MongleAvatar base={base} tone={tone} role="commander" state={rosterMongleState(commander.run)} size={30} label={commander.title} decorative />}
        </span>
      ) : null}
      <div className="workspace-cluster-row-body">
        <button
          type="button"
          className="side-bar-cluster-row-main"
          data-roster-commander={commander.id}
          aria-disabled={blocked || undefined}
          aria-label={[modeLabel(mode, locale), commander.title, progress ? `${progress.done}/${progress.total}` : "", run ?? ""].filter(Boolean).join(", ")}
          title={commander.title}
          onClick={(event) => { if (!blocked) onOpen(event.currentTarget); }}
        >
          <span className="side-bar-cluster-row-head"><span className="side-bar-cluster-row-title"><SwarmGlyph mode={mode} />{commander.title}</span></span>
        </button>
        {progress !== null || run !== null ? (
          <span className="side-bar-cluster-row-line" aria-hidden="true">
            <span className="side-bar-cluster-row-progress" aria-hidden="true"><ClusterRowProgress progress={progress} /></span>
            {run !== null ? <span className="side-bar-cluster-row-preview side-console-run">{run}</span> : null}
          </span>
        ) : null}
      </div>
    </li>
  );
}
