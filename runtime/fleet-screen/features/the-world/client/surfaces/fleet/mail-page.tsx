import type { ConsoleLocale } from "@fleet-console/i18n";
import { memo, useEffect, useMemo, useRef, useState } from "react";

import { useFleetLead } from "../../../../../core/client/src/runtime/fleet.js";
import { SwarmGlyph } from "../../../../objectives/client/swarm-glyph.js";
import type {
  WorldQuestAskSummary,
  WorldQuestBoardData,
  WorldSnapshot,
  WorldTrophyHallSection,
  WorldVillageSpec,
} from "../../../shared/world-types.js";
import { pickActivityText } from "../../activities/activity-contract.js";
import type { TheWorldClientDeps, WorldSurfaceObjectiveDetailHandler } from "../../deps.js";
import { playDistrictHover, playDistrictSelect } from "../../engine/world-audio.js";
import { WORLD_REGION_SITES, type WorldRegionSite } from "../../engine/world-layout.js";
import { getWorldT } from "../../i18n/index.js";
import type { CollectionInvitation } from "../../props/collection-clues.js";
import { getWorldPresenceSurface, WORLD_MAILBOX_MAIN_TARGET } from "../../world-presence.js";
import { activateChat, markMailboxRead, setAmbientChatCollapsed, useMailboxReadKeys } from "../../world-store.js";
import { KitButton, KitPage, KitSeg } from "../kit/world-kit.js";
import { WorldIcon } from "../world-icons.js";
import { stripInlineMarkdown, WorldInlineMarkdown } from "../world-inline-markdown.js";
import { isMailboxMissionRead, mailboxReportKey, resolveMailboxMissionKey, type WorldMailboxItem } from "../world-mailbox-items.js";
import { formatRelativeTime, indexCommodoreActors } from "../world-panel-data.js";
import { PageEmpty, PageFace } from "./page-parts.js";

export interface WorldMailPageProps {
  readonly locale: ConsoleLocale | undefined;
  readonly questData: WorldQuestBoardData;
  readonly snapshot: WorldSnapshot;
  readonly deps?: TheWorldClientDeps | undefined;
  readonly reportItems?: readonly WorldMailboxItem[] | undefined;
  readonly consoleReadWatermarks?: ReadonlyMap<string, number> | undefined;
  readonly onAnswerAsk?: ((ask: WorldQuestAskSummary, answerText: string) => Promise<boolean> | boolean | void) | undefined;
  readonly invitation?: CollectionInvitation | null | undefined;
  readonly onVisitRegion?: ((region: WorldRegionSite) => void) | undefined;
  readonly onWarpToVillage?: ((village: WorldVillageSpec) => void) | undefined;
  readonly onOpenDialogue?: ((actorId: string) => void) | undefined;
  readonly onOpenWarRoom?: (() => void) | undefined;
  readonly onOpenGazette?: (() => void) | undefined;
  readonly onOpenAttention?: (() => void) | undefined;
  readonly onOpenApprovals?: (() => void) | undefined;
  readonly onOpenTrophyHall?: ((commodoreId?: string | null, section?: WorldTrophyHallSection | null) => void) | undefined;
  readonly onOpenObjectiveDetail?: WorldSurfaceObjectiveDetailHandler | undefined;
  /** 대화와 마을 가기처럼 월드로 옮겨 가는 버튼이 창부터 닫는다. */
  readonly onClose: () => void;
}

/** 함대 창의 「우체통」 화면: 끝낸 목표와 사령관 보고, 초대장. 줄을 누르면 읽음이 되고 내용이 펼쳐진다. */
export const WorldMailPage = memo(function WorldMailPage({
  locale,
  questData,
  snapshot,
  reportItems,
  consoleReadWatermarks,
  invitation,
  onVisitRegion,
  onWarpToVillage,
  onOpenDialogue,
  onOpenTrophyHall,
  onOpenObjectiveDetail,
  onClose,
}: WorldMailPageProps) {
  const t = getWorldT(locale);
  const readKeys = useMailboxReadKeys();
  const readKeySet = useMemo(() => new Set(readKeys), [readKeys]);
  const [filter, setFilter] = useState<"all" | "unread">("all");
  const [openKey, setOpenKey] = useState<string | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const serverStore = useFleetLead();

  useEffect(() => {
    const element = bodyRef.current;
    if (!serverStore || !element) return;
    // 우체통(`mailbox:main`)은 활동 전용 타깃이라 포인터와 앵커는 등록하지 않는다.
    const panel = getWorldPresenceSurface(serverStore, element.ownerDocument).registerTarget({
      surface: "world",
      target: WORLD_MAILBOX_MAIN_TARGET,
      element,
    });
    return () => panel.dispose();
  }, [serverStore]);

  const actorById = useMemo(() => new Map(snapshot.actors.map((actor) => [actor.id, actor])), [snapshot.actors]);
  const actorByCommodoreId = useMemo(() => indexCommodoreActors(snapshot.actors), [snapshot.actors]);

  const news = useMemo(() => {
    const list: { readonly item: WorldMailboxItem; readonly unread: boolean }[] = questData.completedMissions.map((mission) => ({
      item: {
        key: resolveMailboxMissionKey(mission),
        kind: "completed",
        executionMode: mission.executionMode,
        title: mission.title,
        summary: mission.progressTotal > 0
          ? t(mission.progressDone >= mission.progressTotal ? "theWorld.fleet2.mail.doneAll" : "theWorld.fleet2.mail.doneMissions", { done: mission.progressDone, total: mission.progressTotal })
          : t("theWorld.fleet2.mail.doneGoal"),
        commodoreId: mission.commodoreId ?? undefined,
        commodoreName: mission.commodoreName,
        commodoreTone: mission.commodoreTone,
        actorId: mission.commodoreActorId ?? undefined,
        objectiveId: mission.objectiveId ?? undefined,
        mergedPrCount: mission.mergedPrCount ?? 0,
        openPrCount: mission.openPrCount ?? 0,
        evidenceCount: mission.evidenceCount ?? 0,
        openFollowupCount: mission.openFollowupCount ?? 0,
        at: mission.doneAt ?? mission.activityAt,
      },
      unread: !isMailboxMissionRead(mission, readKeySet, consoleReadWatermarks),
    }));
    for (const item of reportItems ?? []) {
      const key = mailboxReportKey(item.key);
      list.push({
        item: { ...item, key, title: item.title || t("theWorld.mailbox.reportTitle", { name: item.commodoreName }) },
        unread: !readKeySet.has(key),
      });
    }
    return list.sort((a, b) => b.item.at - a.item.at);
  }, [consoleReadWatermarks, questData.completedMissions, readKeySet, reportItems, t]);

  // 초대장은 우체통 안의 거르기와 읽음에만 들어간다. 업무 알림과 보고 목록에는 보내지 않는다.
  const invitationUnread = Boolean(invitation && !readKeySet.has(invitation.key));
  const unreadKeys = useMemo(() => {
    const keys = news.filter((entry) => entry.unread).map((entry) => entry.item.key);
    if (invitation && invitationUnread) keys.unshift(invitation.key);
    return keys;
  }, [news, invitation, invitationUnread]);
  // 「새 소식」만 볼 때 방금 펼친 것은 읽음이 되어도 자리에 남긴다.
  const shown = filter === "unread" ? news.filter((entry) => entry.unread || entry.item.key === openKey) : news;
  const showInvitation = Boolean(invitation && (filter === "all" || invitationUnread || openKey === invitation.key));

  const toggle = (key: string, unread: boolean) => {
    playDistrictHover();
    if (unread) markMailboxRead([key]);
    setOpenKey((prev) => (prev === key ? null : key));
  };
  const leave = (key: string, unread: boolean, go: () => void) => {
    if (unread) markMailboxRead([key]);
    playDistrictSelect();
    onClose();
    go();
  };

  return (
    <KitPage
      tools={(
        <>
          {unreadKeys.length > 0 || filter === "unread" ? (
            <KitSeg
              value={filter}
              label={t("theWorld.mailbox.filterAria")}
              options={[
                { value: "all", label: t("theWorld.mailbox.filterAll") },
                { value: "unread", label: t("theWorld.fleet2.mail.new"), count: unreadKeys.length },
              ]}
              testId={(value) => `world-mail-filter-${value}`}
              onChange={(value) => { playDistrictHover(); setFilter(value); }}
            />
          ) : <span className="twk-sub">{news.length > 0 ? t("theWorld.fleet2.mail.allRead") : null}</span>}
          <span className="twk-sp" />
          <KitButton
            icon="check"
            className="twk-page-tool"
            title={t("theWorld.mailbox.markAllRead")}
            disabled={unreadKeys.length === 0}
            onClick={() => {
              playDistrictSelect();
              markMailboxRead(unreadKeys);
              setOpenKey(null);
            }}
          >
            <span>{t("theWorld.mailbox.markAllRead")}</span>
          </KitButton>
          <KitButton
            icon="chat"
            label={t("theWorld.mailbox.recentChatAria")}
            onClick={() => {
              playDistrictSelect();
              onClose();
              setAmbientChatCollapsed(false);
              activateChat();
            }}
          />
        </>
      )}
    >
      <div ref={bodyRef} className="twk-body twk-scroll twk-mail-body" data-testid="world-mail-list">
        {invitation && showInvitation ? (
          <Invitation
            invitation={invitation}
            locale={locale}
            unread={invitationUnread}
            open={openKey === invitation.key}
            onToggle={() => toggle(invitation.key, invitationUnread)}
            onVisit={(site) => leave(invitation.key, invitationUnread, () => onVisitRegion?.(site))}
          />
        ) : null}
        {shown.length === 0 && !showInvitation ? (
          filter === "unread" ? (
            <PageEmpty action={<KitButton tone="soft" onClick={() => { playDistrictHover(); setFilter("all"); }}>{t("theWorld.mailbox.showAllBtn")}</KitButton>}>
              {t("theWorld.fleet2.mail.allRead")}
            </PageEmpty>
          ) : <PageEmpty>{t("theWorld.fleet2.mail.empty")}</PageEmpty>
        ) : null}
        {shown.map(({ item, unread }) => {
          const open = openKey === item.key;
          const actor = (item.actorId ? actorById.get(item.actorId) : undefined) ?? (item.commodoreId ? actorByCommodoreId.get(item.commodoreId) : undefined);
          const village = snapshot.villages.find((v) => v.id === item.villageId) ?? snapshot.villages.find((v) => v.commodoreId === item.commodoreId);
          const made = [
            item.mergedPrCount ? t("theWorld.deliverables.badgeMergedPr", { count: item.mergedPrCount }) : null,
            item.openPrCount ? t("theWorld.deliverables.badgeOpenPr", { count: item.openPrCount }) : null,
            item.evidenceCount ? t("theWorld.deliverables.badgeSealedReport", { count: item.evidenceCount }) : null,
            item.openFollowupCount ? t("theWorld.deliverables.badgeFollowups", { count: item.openFollowupCount }) : null,
          ].filter(Boolean).join(", ");
          const onlyFollowups = !item.mergedPrCount && !item.openPrCount && !item.evidenceCount && Boolean(item.openFollowupCount);
          return (
            <article key={item.key} className={`twk-page-item${open ? " is-open" : ""}${unread ? " is-unread" : ""}`} data-mailbox-item-key={item.key} data-mailbox-unread={unread}>
              <div className="twk-row twk-mail-row">
                <button type="button" className="twk-row-hit" aria-expanded={open} onClick={() => toggle(item.key, unread)}>
                  <i className="twk-dot" role={unread ? "img" : undefined} aria-label={unread ? t("theWorld.fleet2.mail.new") : undefined} />
                  <PageFace actor={actor} />
                  <span className="twk-main">
                    <span className="twk-one twk-mail-title"><SwarmGlyph mode={item.executionMode} />{item.title}</span>
                    <span className="twk-sub twk-one">{item.kind === "completed" ? t("theWorld.fleet2.mail.doneBy", { name: item.commodoreName }) : open ? item.commodoreName : stripInlineMarkdown(item.summary)}</span>
                  </span>
                </button>
                <span className="twk-acts">
                  {item.kind === "completed" && item.objectiveId && onOpenObjectiveDetail ? (
                    <KitButton
                      size="sm"
                      data-mailbox-item-detail={item.objectiveId}
                      data-world-detail-opener={`mailbox:${item.key}`}
                      aria-label={t(onlyFollowups ? "theWorld.mailbox.openItemFollowupAria" : "theWorld.mailbox.openItemResultAria", { title: item.title })}
                      onClick={() => {
                        if (unread) markMailboxRead([item.key]);
                        onOpenObjectiveDetail({
                          objectiveId: item.objectiveId!,
                          commodoreId: item.commodoreId ?? null,
                          section: onlyFollowups ? "followup" : "evidence",
                          intent: onlyFollowups ? "followup" : "results",
                          openerKey: `mailbox:${item.key}`,
                          fallbackSelector: ".twk-page > .twk-title > .twk-btn:last-child",
                          returnToWorld: true,
                        });
                      }}
                    >
                      {t(onlyFollowups ? "theWorld.mailbox.openItemFollowupBtn" : "theWorld.mailbox.openItemResultBtn")}
                    </KitButton>
                  ) : item.kind === "completed" && onOpenTrophyHall ? (
                    <KitButton
                      size="sm"
                      data-mailbox-item-trophy={item.commodoreId ?? ""}
                      aria-label={t("theWorld.mailbox.openItemTrophyAria", { title: item.title })}
                      onClick={() => leave(item.key, unread, () => onOpenTrophyHall(item.commodoreId ?? null, null))}
                    >
                      {t("theWorld.mailbox.openItemResultBtn")}
                    </KitButton>
                  ) : null}
                  {village && onWarpToVillage ? (
                    <KitButton size="sm" aria-label={t("theWorld.fleet2.goVillage", { name: village.label })} onClick={() => leave(item.key, unread, () => onWarpToVillage(village))}>{t("theWorld.fleet2.go")}</KitButton>
                  ) : null}
                  {item.actorId && onOpenDialogue ? (
                    <KitButton size="sm" data-mailbox-item-talk={item.actorId} aria-label={t("theWorld.routines.chatCommodoreAria", { name: item.commodoreName })} onClick={() => leave(item.key, unread, () => onOpenDialogue(item.actorId!))}>{t("theWorld.routines.chatCommodoreBtn")}</KitButton>
                  ) : null}
                </span>
                <span className="twk-dim">{formatRelativeTime(item.at, t)}</span>
              </div>
              {open ? (
                <div className="twk-page-more twk-mail-more">
                  <p><WorldInlineMarkdown text={item.summary} /></p>
                  {made ? <p className="twk-sub" data-mailbox-deliverables="true">{made}</p> : null}
                </div>
              ) : null}
            </article>
          );
        })}
      </div>
    </KitPage>
  );
});

function Invitation({ invitation, locale, unread, open, onToggle, onVisit }: {
  readonly invitation: CollectionInvitation;
  readonly locale: ConsoleLocale | undefined;
  readonly unread: boolean;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly onVisit: (region: WorldRegionSite) => void;
}) {
  const t = getWorldT(locale);
  const site = WORLD_REGION_SITES.find((entry) => entry.id === invitation.region)!;
  const place = t(`theWorld.region.${site.id}`);
  const text = t("theWorld.fleet2.mail.invitationText", { set: pickActivityText(invitation.from, locale), place });
  return (
    <article className={`twk-page-item${open ? " is-open" : ""}${unread ? " is-unread" : ""}`} data-mailbox-item-key={invitation.key} data-mailbox-unread={unread}>
      <div className="twk-row twk-mail-row">
        <button type="button" className="twk-row-hit" aria-expanded={open} onClick={onToggle}>
          <i className="twk-dot" role={unread ? "img" : undefined} aria-label={unread ? t("theWorld.fleet2.mail.new") : undefined} />
          <span className="twk-page-face-gone"><WorldIcon name="mail" size={18} /></span>
          <span className="twk-main">
            <span className="twk-one twk-mail-title">{t("theWorld.fleet2.mail.invitation", { place })}</span>
            {open ? null : <span className="twk-sub twk-one">{text}</span>}
          </span>
        </button>
        <KitButton size="sm" tone="soft" aria-label={t("theWorld.collection.visit", { place })} onClick={() => onVisit(site)}>{t("theWorld.fleet2.go")}</KitButton>
      </div>
      {open ? <div className="twk-page-more twk-mail-more"><p>{text}</p></div> : null}
    </article>
  );
}
