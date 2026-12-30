import { useMemo, useRef } from "react";
import type { TheaterInboxAddress } from "../../../../features/commodore/shared/theater-inbox.js";

import { useConsoleLocale } from "../i18n/index.js";
import { MachineScope } from "../runtime/machine-scope.js";
import { useFeatureRegistry } from "./feature-registry.js";
import { createTheaterSettingsInboxSection, THEATER_MEMBERSHIP_PAGE_ID, THEATER_SETTINGS_SECTION_ID } from "../../../../features/settings/client/theater-settings-inbox.js";
import { serverOfCommodore, useCommodoreList, useZoneCommodore } from "../../../../features/commodore/client/commodore-list.js";
import { useCommodoreEnabled } from "../../../../features/commodore/client/commodore-state.js";
import { selectTheaterInboxPage, theaterInboxCapability, useTheaterInboxState } from "../../../../features/commodore/client/theaters/theater-inbox/store.js";
import { theaterLabelOrNull } from "../../../../features/commodore/client/theater-labels.js";
import { TheaterInboxPanel } from "../../../../features/commodore/client/theaters/theater-inbox/theater-inbox-panel.js";
import { TheaterGlyph } from "../../../../features/commodore/client/theaters/theater-glyph.js";
import type { ResolvedTheaterInboxSection } from "../../../../features/commodore/client/theaters/theater-inbox/section-states.js";

/** 호스트의 「Theater 설정」 — 정준 id 는 `console:settings`. 플러그인 섹션은 그 뒤에 등록 순서로 선다. */
// 「Theater 설정」의 표식은 Theater 표식이다 — settings feature 가 workspace 를 가져오지 않게 여기서 넘긴다.
const SETTINGS_SECTION: ResolvedTheaterInboxSection = {
  id: `console:${THEATER_SETTINGS_SECTION_ID}`,
  descriptor: createTheaterSettingsInboxSection({ icon: () => <TheaterGlyph size={18} /> }),
};
const THEATERS_ADDRESS: TheaterInboxAddress = { sectionId: SETTINGS_SECTION.id, pageId: THEATER_MEMBERSHIP_PAGE_ID };
/** 사령관이 켜져 있으면 Theater 목록은 사령관 「설정」 맨 위에 있다 — 옛 작전 구역 주소로 온 요청도 이 칸이 받는다. */
const COMMODORE_SETTINGS_ADDRESS: TheaterInboxAddress = { sectionId: "commodore:commodore", pageId: "settings" };

/**
 * Theater Inbox 의 합성 — 시트 틀(workspace feature), 호스트의 「Theater 설정」(settings feature), 플러그인 섹션(registry)을
 * 한 자리에서 잇는다. 섹션을 오른쪽 패널의 탭으로 세운다(TheaterInboxPanel).
 */
export function TheaterInboxHost() {
  const open = useTheaterInboxState();
  const zone = useZoneCommodore();
  // Inbox는 연 사령관의 머신에서 읽고 쓴다. Theater로 열렸으면 지금 다루는 사령관의 머신이다.
  return <MachineScope machine={(open ? serverOfCommodore(open.theaterId) : null) ?? (zone ? serverOfCommodore(zone) : null)}><TheaterInboxSheet /></MachineScope>;
}

function TheaterInboxSheet() {
  const { theaterInboxSections } = useFeatureRegistry();
  const language = useConsoleLocale();
  const open = useTheaterInboxState();
  // 사령관 섹션이 서면 작전 구역 섹션을 따로 세우지 않는다 — 오른쪽 패널에 [사령관 | 작전 구역] 두 줄이 서지 않고, 그 주소는 폴백이 사령관 설정으로 잇는다.
  const commodoreOwnsTheaters = useCommodoreEnabled() && theaterInboxSections.some((descriptor) => descriptor.id === COMMODORE_SETTINGS_ADDRESS.sectionId);
  const sections = useMemo<readonly ResolvedTheaterInboxSection[]>(() => [
    ...theaterInboxSections.map((descriptor) => ({ id: descriptor.id, descriptor })),
    ...(commodoreOwnsTheaters ? [] : [SETTINGS_SECTION]),
  ], [commodoreOwnsTheaters, theaterInboxSections]);
  const fallback = commodoreOwnsTheaters ? COMMODORE_SETTINGS_ADDRESS : THEATERS_ADDRESS;
  const commodoreId = useZoneCommodore();
  const commodores = useCommodoreList();
  const label = commodoreId ? commodores.find((row) => row.commodoreId === commodoreId)?.theaters.find((row) => row.theaterId === open?.theaterId)?.label ?? null : theaterLabelOrNull(null, open?.theaterId);
  // 연 채로 Theater 가 잊혀도 시트는 남는다 — 마지막 이름을 붙들어 둔다.
  const lastLabel = useRef<{ readonly id: string; readonly label: string } | null>(null);
  if (open && label !== null) lastLabel.current = { id: open.theaterId, label };
  const theaterLabel = open ? (label ?? (lastLabel.current?.id === open.theaterId ? lastLabel.current.label : "")) : "";
  const theater = useMemo(() => open ? { id: open.theaterId, label: theaterLabel } : null, [open?.theaterId, theaterLabel]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!open || !theater) return null;
  return (
    <TheaterInboxPanel
      open={open}
      theater={theater}
      sections={sections}
      language={language}
      navigation={theaterInboxCapability}
      select={selectTheaterInboxPage}
      fallback={fallback}
    />
  );
}
