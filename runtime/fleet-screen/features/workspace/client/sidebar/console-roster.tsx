import type { ReactNode } from "react";
import type { ConsoleRosterCommander, ConsoleRosterRun } from "@fleet-console/protocol/desktop/console-section";
import { useT } from "../../../../core/client/src/i18n/index.js";
import { fallbackMongleBase, objectiveRecordAvatarKey, type MongleState } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { isIdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";
import { MongleAvatar } from "../components/mongle-avatar.js";
import { ClusterRowProgress } from "./side-bar-cluster-row.js";
import { CommanderRowGlyphButtons, CommanderRowGlyphs, type CommanderRowGlyphTab } from "../commander-tab/commander-row-glyphs.js";

function rosterMongleState(run: ConsoleRosterRun): MongleState {
  return run === "working" ? "running" : run === "waiting" ? "awaiting" : "idle";
}

/** 원격 콘솔의 진행 중 지휘관 — 로컬 진행 행과 같은 아바타·제목·게이지. 조용함 문구는 적지 않고 얼굴만 idle이다. 통합 사이드바의 행에서도 그대로 쓴다. */
export function CommanderRosterRow({ commodoreId, commander, blocked, onOpen, avatar, onGlyph, localGlyphs = false }: {
  readonly commodoreId: string;
  readonly commander: ConsoleRosterCommander;
  readonly blocked: boolean;
  readonly onOpen: (row: HTMLElement) => void;
  readonly avatar?: ReactNode;
  readonly onGlyph?: (tab: CommanderRowGlyphTab, opener: HTMLElement) => void;
  /** 지금 문서의 목표만 지역 보드·공유 폴더 표시를 읽는다. 원격 행은 표현만 쓴다. */
  readonly localGlyphs?: boolean;
}) {
  const t = useT();
  const run = commander.run === "working" ? t("chrome.consoles.run.working") : commander.run === "waiting" ? t("chrome.consoles.run.waiting") : null;
  const progress = commander.total > 0 ? { done: commander.done, total: commander.total } : null;
  const look = commander.look ?? null;
  const base = look?.base ?? fallbackMongleBase(objectiveRecordAvatarKey(commander.id));
  const tone = look?.tone !== undefined && look.tone !== null && isIdentityTone(look.tone) ? look.tone : null;
  return (
    <li className="side-bar-cluster-row side-bar-cluster-row--conversation">
      <span className="side-bar-cluster-row-glyph" aria-hidden="true">
        {avatar ?? <MongleAvatar base={base} tone={tone} role="commander" state={rosterMongleState(commander.run)} size={30} label={commander.title} decorative />}
      </span>
      <div className="workspace-cluster-row-body">
        <button
          type="button"
          className="side-bar-cluster-row-main"
          data-roster-commander={commander.id}
          aria-disabled={blocked || undefined}
          aria-label={[commander.title, progress ? `${progress.done}/${progress.total}` : "", run ?? ""].filter(Boolean).join(", ")}
          title={commander.title}
          onClick={(event) => { if (!blocked) onOpen(event.currentTarget); }}
        >
          <span className="side-bar-cluster-row-head"><span className="side-bar-cluster-row-title">{commander.title}</span></span>
        </button>
        {progress !== null || run !== null ? (
          <span className="side-bar-cluster-row-line" aria-hidden="true">
            <span className="side-bar-cluster-row-progress" aria-hidden="true"><ClusterRowProgress progress={progress} /></span>
            {run !== null ? <span className="side-bar-cluster-row-preview side-console-run">{run}</span> : null}
          </span>
        ) : null}
      </div>
      {onGlyph && !blocked ? (
        <span className="side-bar-cluster-row-aside">
          {localGlyphs
            ? <CommanderRowGlyphs commodoreId={commodoreId} objectiveId={commander.id} title={commander.title} onGlyphTab={(_id, tab, opener) => onGlyph(tab, opener)} />
            : <CommanderRowGlyphButtons title={commander.title} onGlyph={onGlyph} />}
        </span>
      ) : null}
    </li>
  );
}
