import { parseFileRef } from "@fleet-console/markdown/file-ref";
import type { ReactNode } from "react";
import { resolveLocalizedText } from "@fleet-console/i18n/translate";
import type { LocalizedText } from "@fleet-console/i18n";
import type { PaneSearchProvider, PaneSearchResult } from "../../../../features/workbench/shared/pane.js";
import type { ConsoleLocale } from "@fleet-console/i18n";
import type { TheaterInboxSectionDescriptor } from "../../../../features/commodore/shared/theater-inbox.js";

import { getDisplaySettingsStoreState } from "../../../../features/settings/client/global-settings-store.js";
import { fuzzyMatchPaletteLabel, searchTokens } from "./palette-match.js";
import type { ServerStore } from "../runtime/server-store.js";

export { searchTokens } from "./palette-match.js";
import type { TheaterInfo } from "./types.js";
import { resolveConsoleLanguage } from "../../../../features/updates/client/whatsnew-i18n.js";

/**
 * 팔레트의 두 모드. 검색창 오른쪽 스위치가 곧 모드이고, 빈 입력의 `>`도 명령 모드로 간다 —
 * 스위치를 모르는 손도, 접두를 모르는 눈도 같은 곳에 닿는다.
 */
export type PaletteMode = "objectiveRecords" | "commands";
export const COMMAND_MODE_PREFIX = ">";

export function paletteModeForPrefix(character: string): "commands" | null {
  return character === COMMAND_MODE_PREFIX ? "commands" : null;
}

/** seed 문자열(전역 단축키가 넘기는 접두)을 모드와 남은 텍스트로 가른다. */
export function parsePaletteSeed(seed: string | null): { readonly mode: PaletteMode; readonly text: string } {
  if (!seed) return { mode: "objectiveRecords", text: "" };
  const mode = paletteModeForPrefix(seed[0] ?? "");
  return mode ? { mode, text: seed.slice(1) } : { mode: "objectiveRecords", text: seed };
}

/**
 * Theater Inbox 섹션(플러그인이 `theaterInboxSections` 로 등록한 것, 예: 사령관)을 팔레트 행으로 세운 것.
 * 새 SDK 계약 없이 섹션 서술자만으로 만든다 — 노출 조건은 섹션의 `available`, 착지는 그 섹션의 첫 칸이다.
 */
export interface TheaterSectionSearchEntry {
  /** `${sectionId}@${theaterId}` */
  readonly key: string;
  readonly theaterId: string;
  readonly theaterLabel: string;
  /** 정준 id(`commodore:commodore`) */
  readonly sectionId: string;
  /** 서술자의 첫 칸 id */
  readonly pageId: string;
  /** 표시 언어의 섹션 제목 */
  readonly title: string;
  /** 두 언어의 섹션 제목 — 명령 모드의 별칭 라벨 재료 */
  readonly titles: { readonly ko: string; readonly en: string };
  /** 섹션 상태 한 줄(`read().scope`) */
  readonly caption: string;
  readonly searchText: string;
  readonly icon: ReactNode;
}

/** 결과 한 줄. 머신마다 있는 것이면 어느 머신의 것인지 함께 든다. */
export type PaletteResult = PaneSearchResult & {
  readonly machine?: {
    readonly server: ServerStore;
    /** 대표의 것에도 이름을 적는다. 같은 이름의 줄이 머신마다 서는 묶음에 쓴다. */
    readonly lead?: boolean;
  };
};

export interface RailSearchGroup {
  readonly panelId: string;
  readonly panelTitle: string;
  readonly results: readonly PaletteResult[];
}

export const RAIL_SEARCH_DEBOUNCE_MS = 150;
export const RAIL_SEARCH_PROVIDER_TIMEOUT_MS = 500;
export const RAIL_SEARCH_PROVIDER_LIMIT = 8;

/**
 * 팔레트가 검색 공급자에게 요구하는 최소 형태.
 *
 * 옛 계약에서는 패널 하나가 id·이름·검색을 함께 들고 있었지만, 새 계약에서 검색은 페인에
 * 붙고 이름은 엔트리가 말한다. 팔레트는 그 둘을 합친 결과만 알면 되므로 서술자 타입 대신
 * 이 최소 형태를 받는다 — 그래야 두 계약이 같은 목록에 함께 설 수 있다.
 */
export interface PaletteSearchPanel {
  readonly searchOnly?: boolean;
  readonly fileReferences?: boolean;
  readonly id: string;
  readonly title: LocalizedText;
  /** 레일 엔트리가 등록한 아이콘. 이 패널의 검색 결과 행은 새 글리프를 그리지 않고 이것을 앞세운다. */
  readonly icon?: ReactNode | (() => ReactNode);
  readonly search?: PaneSearchProvider;
  /** 페인 대신 확대 표면을 여는 엔트리라면 그 표면의 id — 팔레트의 착지가 이 값을 따른다. */
  readonly surfaceId?: string;
}

export async function searchRailPanels(
  panels: readonly PaletteSearchPanel[],
  query: string,
  theaterId: string,
  signal: AbortSignal,
  commodoreId?: string | null,
): Promise<readonly RailSearchGroup[]> {
  const language = resolveConsoleLanguage(getDisplaySettingsStoreState().state?.language ?? "auto");
  const groups = await Promise.all(panels.map(async (panel): Promise<RailSearchGroup | null> => {
    if (!panel.search) return null;
    const reference = panel.fileReferences ? parseFileRef(query) : null;
    const found = await searchRailPanel(panel, reference?.path ?? query, theaterId, signal, language, commodoreId ?? null);
    const results = found?.map((result): PaneSearchResult => !reference?.line ? result : {
      ...result,
      activate: async () => {
        const target = await result.activate();
        if (!target) return;
        return { ...target, params: {
          ...target.params,
          line: String(reference.line),
          ...(reference.column === undefined ? {} : { column: String(reference.column) }),
        } };
      },
    });
    if (!results || results.length === 0) return null;
    return {
      panelId: panel.id,
      panelTitle: resolveLocalizedText(panel.title, language),
      results: [...results].sort((a, b) => Number(b.exact === true) - Number(a.exact === true)).slice(0, RAIL_SEARCH_PROVIDER_LIMIT),
    };
  }));
  return groups.filter((group): group is RailSearchGroup => group !== null);
}

async function searchRailPanel(
  panel: PaletteSearchPanel,
  query: string,
  theaterId: string,
  parentSignal: AbortSignal,
  language: ConsoleLocale,
  commodoreId?: string | null,
): Promise<readonly PaneSearchResult[] | null> {
  if (!panel.search || parentSignal.aborted) return null;
  const controller = new AbortController();
  let stopSearch: (() => void) | null = null;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  try {
    const stopped = new Promise<null>((resolve) => {
      stopSearch = () => {
        controller.abort();
        resolve(null);
      };
      parentSignal.addEventListener("abort", stopSearch, { once: true });
      timeoutId = setTimeout(stopSearch, RAIL_SEARCH_PROVIDER_TIMEOUT_MS);
    });
    const request = Promise.resolve()
      .then(() => panel.search!({
        query,
        theaterId,
        limit: RAIL_SEARCH_PROVIDER_LIMIT,
        signal: controller.signal,
        language,
        ...(commodoreId ? { commodoreId } : {}),
      }))
      .then((results) => results, () => null);
    return await Promise.race([request, stopped]);
  } finally {
    if (timeoutId !== null) clearTimeout(timeoutId);
    if (stopSearch) parentSignal.removeEventListener("abort", stopSearch);
  }
}

export interface CommodorePaletteSource {
  readonly commodoreId: string;
  readonly alias?: string;
  readonly label: string;
  /** 그 사령관이 사는 머신. */
  readonly server: ServerStore;
  /** 이름 말고도 그 사령관을 찾는 말. 머신이 여럿이면 머신 이름이다. */
  readonly keyword?: string | null;
}

export interface CommodorePaletteRow {
  readonly server: ServerStore;
  readonly commodoreId: string;
  /** 표시 이름 — 별칭, 없으면 목록 라벨. */
  readonly label: string;
}

/**
 * 팔레트의 사령관 행. 빈 질의에서는 모두, 질의가 있으면 별칭·라벨·머신 이름이 맞은 사령관만 세운다.
 * 순서는 보고 있는 사령관 먼저, 이후 받은 목록 순서다.
 */
export function buildCommodorePaletteRows(
  commodores: readonly CommodorePaletteSource[],
  query: string,
  viewedCommodoreId: string | null,
): readonly CommodorePaletteRow[] {
  const hasQuery = searchTokens(query).length > 0;
  return [
    ...commodores.filter((row) => row.commodoreId === viewedCommodoreId),
    ...commodores.filter((row) => row.commodoreId !== viewedCommodoreId),
  ]
    .filter((row) => !hasQuery || fuzzyMatchPaletteLabel([row.alias, row.label, row.keyword].filter(Boolean).join(" "), query))
    .map(({ server, commodoreId, alias, label }) => ({ server, commodoreId, label: alias || label }));
}

/**
 * Theater × Inbox 섹션마다 `available` 이고 칸이 있을 때만 행을 만든다. 한 섹션의 실패가 팔레트를 비우지 않도록
 * 호출마다 감싼다(Theater 머리 기여와 같은 규칙).
 */
export function buildTheaterSectionSearchEntries(
  theaters: readonly Pick<TheaterInfo, "id" | "label">[],
  sections: readonly TheaterInboxSectionDescriptor[],
  language: ConsoleLocale,
): readonly TheaterSectionSearchEntry[] {
  const rows: TheaterSectionSearchEntry[] = [];
  for (const theater of theaters) {
    const summary = { id: theater.id, label: theater.label };
    for (const section of sections) {
      try {
        const page = section.pages[0];
        if (!page) continue;
        const status = section.read(summary, language);
        if (status.availability !== "available") continue;
        const titles = { ko: section.title("ko", theater.id), en: section.title("en", theater.id) };
        rows.push({
          key: `${section.id}@${theater.id}`,
          theaterId: theater.id,
          theaterLabel: theater.label,
          sectionId: section.id,
          pageId: page.id,
          title: section.title(language, theater.id),
          titles,
          caption: status.scope,
          // 표시 언어와 무관하게 두 언어 제목·Theater 이름 어느 것으로도 찾아진다.
          searchText: [titles.ko, titles.en, section.title("ko"), section.title("en"), theater.label].filter(Boolean).join(" "),
          icon: section.icon({ theater: summary }),
        });
      } catch {
        continue;
      }
    }
  }
  return rows;
}
