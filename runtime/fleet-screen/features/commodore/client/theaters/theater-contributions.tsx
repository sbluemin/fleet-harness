import { useCallback, useMemo, useSyncExternalStore, type ReactNode } from "react";
import { FeatureErrorBoundary } from "@fleet-console/ui/react";
import type { ConsoleTheaterSummary } from "../../../workbench/shared/console-state.js";
import type { TheaterContribution } from "../../../workbench/shared/surface-contracts.js";
import type { ClientTheaterInboxCapability, TheaterInboxAddress, TheaterInboxSnapshot } from "../../shared/theater-inbox.js";

import { theaterInboxCapability } from "./theater-inbox/store.js";
import { useConsoleLocale } from "../../../../core/client/src/i18n/index.js";
import { useFeatureRegistry } from "../../../../core/client/src/integration/feature-registry.js";
import { countBoardPersonDecisions } from "../../../objectives/shared/objective-clusters.js";
import { useObjectiveClusters } from "../../../objectives/client/objective-clusters.js";

/**
 * Theater 기여가 받는 Theater Inbox — 그 기여를 낸 플러그인의 범위로 좁힌다. 플러그인은 자기 섹션을 로컬 id
 * (`theaterInboxSections` 에 적은 id)로 열고 읽는다. 정준 id(`<pluginId>:<id>`)의 접두는 호스트만 안다.
 * 다른 주인의 섹션은 정준 id 그대로 읽힌다.
 */
const scoped = new Map<string, ClientTheaterInboxCapability>();

export function scopedTheaterInbox(contributionId: string): ClientTheaterInboxCapability {
  // 레지스트리는 기여 id 를 `<pluginId>:<id>` 로 붙인다 — 그 앞부분이 이 기여의 플러그인이다.
  const separator = contributionId.indexOf(":");
  if (separator <= 0) return theaterInboxCapability;
  const prefix = contributionId.slice(0, separator + 1);
  const cached = scoped.get(prefix);
  if (cached) return cached;
  let seen: TheaterInboxSnapshot | null = null;
  let local: TheaterInboxSnapshot | null = null;
  const read = (): TheaterInboxSnapshot | null => {
    const snapshot = theaterInboxCapability.read();
    if (snapshot === seen) return local;
    seen = snapshot;
    local = snapshot && snapshot.address.sectionId.startsWith(prefix)
      ? { theaterId: snapshot.theaterId, address: { sectionId: snapshot.address.sectionId.slice(prefix.length), pageId: snapshot.address.pageId } }
      : snapshot;
    return local;
  };
  const capability: ClientTheaterInboxCapability = {
    open: (request) => theaterInboxCapability.open({ ...request, sectionId: `${prefix}${request.sectionId}` }),
    close: theaterInboxCapability.close,
    read,
    subscribe: theaterInboxCapability.subscribe,
  };
  scoped.set(prefix, capability);
  return capability;
}

interface TheaterContributionProps {
  readonly theater: ConsoleTheaterSummary;

}

/** Theater 동작(우클릭·Shift+F10) 메뉴의 플러그인 항목 — 호스트의 시스템 프롬프트 항목 다음, 호스트의 구분선 앞에 선다. */
export function TheaterContributionMenuItems({ theater, onClose }: TheaterContributionProps & { readonly onClose: () => void }) {
  const { theaterContributions } = useFeatureRegistry();
  const language = useConsoleLocale();
  const menus = theaterContributions.filter((contribution) => contribution.menu);
  if (menus.length === 0) return null;
  const base = { theater: { id: theater.id, label: theater.label }, active: true, language, onClose };
  return (
    <>
      {menus.map((contribution) => (
        <FeatureErrorBoundary key={contribution.id} fallback={<></>}>
          {contribution.menu?.({ ...base, theaterInbox: scopedTheaterInbox(contribution.id) })}
        </FeatureErrorBoundary>
      ))}
    </>
  );
}

const NOTHING = () => () => undefined;

/** 머리 기여들의 구독을 하나로 묶는다 — 어느 기여든 깨우면 머리가 다시 읽는다. */
function useHeaderSubscription(contributions: readonly TheaterContribution[]): (listener: () => void) => () => void {
  return useMemo(() => {
    const headers = contributions.flatMap((contribution) => (contribution.header ? [contribution.header] : []));
    if (headers.length === 0) return NOTHING;
    return (listener: () => void) => {
      const offs = headers.map((header) => { try { return header.subscribe(listener); } catch { return () => undefined; } });
      return () => { for (const off of offs) off(); };
    };
  }, [contributions]);
}

/**
 * 머리 표식 — 이니셜 칩 자리에 서는 플러그인 표식(예: 자율 운영의 사령관 글리프). 처음으로 표식을 돌려준 기여가 이긴다.
 * 아무도 돌려주지 않으면 null 이고, 머리는 이니셜 칩을 그대로 세운다.
 */
export function useTheaterContributionMark(theater: ConsoleTheaterSummary): ReactNode | null {
  const { theaterContributions } = useFeatureRegistry();
  const language = useConsoleLocale();
  const marks = useMemo(() => theaterContributions.filter((contribution) => contribution.mark), [theaterContributions]);
  const subscribe = useHeaderSubscription(marks);
  // 사령관 머리의 결정 얼굴·숫자 — 펼친 목록의 줄과 같은 묶음 판정을 호스트가 표식에 넘긴다.
  // 사령관 질문(ask)은 세지 않는다(표식이 따로 센다). 클러스터 구독은 렌더 자체가 하므로
  // 묶음이 바뀌면 이 머리도 다시 읽는다.
  const clusters = useObjectiveClusters();
  const boardPersonDecisionCount = useMemo(() => countBoardPersonDecisions(clusters, theater.id), [clusters, theater.id]);
  // 표식을 고르는 일은 구독이 깨울 때마다 다시 한다. 스냅숏은 「어느 기여가 그리는가」라는 id 하나다(같은 값이면 다시 그리지 않는다).
  const pick = useCallback(() => {
    for (const contribution of marks) {
      try {
        if (contribution.mark?.({ theater, active: true, language, boardPersonDecisionCount, theaterInbox: scopedTheaterInbox(contribution.id) }) != null) return contribution.id;
      } catch {
        // 한 기여의 실패는 다음 기여에게 자리를 넘긴다.
      }
    }
    return null;
  }, [marks, theater, language, boardPersonDecisionCount]);
  const ownerId = useSyncExternalStore(subscribe, pick, pick);
  const owner = ownerId === null ? null : marks.find((contribution) => contribution.id === ownerId) ?? null;
  if (!owner?.mark) return null;
  return (
    <FeatureErrorBoundary fallback={<></>}>
      {owner.mark({ theater, active: true, language, boardPersonDecisionCount, theaterInbox: scopedTheaterInbox(owner.id) })}
    </FeatureErrorBoundary>
  );
}

/** 이 Theater 의 운영자가 일하는 중인가 — 머리는 Theater 이름에 라이브 물결을 흘린다. */
export function useTheaterHeaderLive(theaterId: string): boolean {
  const { theaterContributions } = useFeatureRegistry();
  const lives = useMemo(() => theaterContributions.filter((contribution) => contribution.header?.live), [theaterContributions]);
  const subscribe = useHeaderSubscription(lives);
  const read = useCallback(() => lives.some((contribution) => {
    try { return contribution.header?.live?.(theaterId) === true; } catch { return false; }
  }), [lives, theaterId]);
  return useSyncExternalStore(subscribe, read, read);
}

/** 이 Theater 머리가 가리키는 운영자의 대화가 선택되었는가 — Theater 자체의 활성과는 구별한다. */
export function useTheaterHeaderSelected(theaterId: string): boolean {
  const { theaterContributions } = useFeatureRegistry();
  const selections = useMemo(() => theaterContributions.filter((contribution) => contribution.header?.selected), [theaterContributions]);
  const subscribe = useHeaderSubscription(selections);
  const read = useCallback(() => selections.some((contribution) => {
    try { return contribution.header?.selected?.(theaterId) === true; } catch { return false; }
  }), [selections, theaterId]);
  return useSyncExternalStore(subscribe, read, read);
}

/**
 * 머리가 여는 Theater Inbox 칸 — 기여가 정한 칸(정준 id)이 먼저이고, 아무도 정하지 않으면 null(호스트의 시스템 프롬프트 칸).
 * 누르는 순간에 한 번 읽는다.
 */
export function resolveTheaterInboxLanding(contributions: readonly TheaterContribution[], theaterId: string): TheaterInboxAddress | null {
  for (const contribution of contributions) {
    const landing = contribution.header?.landing;
    if (!landing) continue;
    let address: TheaterInboxAddress | null = null;
    try { address = landing(theaterId); } catch { address = null; }
    if (!address) continue;
    // 기여 id 는 `<pluginId>:<id>` 다 — 그 플러그인의 섹션 id 에 같은 접두를 붙인다(scopedTheaterInbox 와 같은 규칙).
    const separator = contribution.id.indexOf(":");
    const prefix = separator > 0 ? contribution.id.slice(0, separator + 1) : "";
    return { sectionId: `${prefix}${address.sectionId}`, pageId: address.pageId };
  }
  return null;
}

/**
 * 사이드바와 더 월드 구역 인스펙터가 함께 쓰는 Theater Inbox 주소 결정.
 * 기여가 정한 정준 섹션을 유지하고, 명시한 `pageId`(예: `routines`·`settings`)가 있으면 그 칸으로 향한다.
 */
export function resolveTheaterInboxAddress(
  contributions: readonly TheaterContribution[],
  theaterId: string,
  pageId?: string,
): TheaterInboxAddress {
  const landing = resolveTheaterInboxLanding(contributions, theaterId);
  if (landing) {
    return pageId ? { sectionId: landing.sectionId, pageId } : landing;
  }
  return { sectionId: "commodore:commodore", pageId: pageId ?? "conversation" };
}
