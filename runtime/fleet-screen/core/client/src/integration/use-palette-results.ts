import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useConsoleLocale, useT } from "../i18n/index.js";
import { useFleetMachines } from "../runtime/fleet.js";
import { chooseMachine } from "../runtime/machine-choice.js";
import { machineLabelOf } from "../runtime/machine-label.js";
import type { ServerStore } from "../runtime/server-store.js";
import { fleetCommodores, subscribeMachineReach } from "./fleet-read.js";
import { getObjectiveArchiveState, observeArchiveSection, subscribeObjectiveArchive } from "./objective-archive.js";
import { searchPaletteHistory, type HistoryHit } from "./palette-history.js";
import type { PaletteResult, RailSearchGroup } from "./objective-search.js";
import { GLOBAL_PLUGINS_STAGE_ID } from "../../../../features/commodore/client/commodore-plugins.js";
import { openModelsPage } from "../../../../features/models/client/models-page-nav.js";
import { searchDestinations } from "../../../../features/settings/client/search-destinations.js";
import { makeItem, matchSettingsSearchItems } from "../../../../features/settings/client/settings-search-index.js";
import { closeSettingsModal, openSettingsSurface } from "../../../../features/settings/client/settings-door.js";
import { openStageView } from "../../../../features/workbench/client/conversation/stage-view-store.js";

const HISTORY_LIMIT = 16;
/** 머신이 여럿이면 말이 많은 머신 하나가 목록을 채우지 않게 나눈다. */
const HISTORY_LIMIT_EACH = 8;
const ARCHIVE_LIMIT = 12;

/** 머신마다 따로 있는 화면. 누르면 그 머신을 고른 채로 연다. */
function machineScreens(ko: boolean, manageLabel: string, manage: (server: ServerStore) => void) {
  const screen = (id: string, label: string, path: string, aliases: readonly string[], open: (server: ServerStore) => void) => ({ id, label, path, aliases, open });
  const models = ko ? "모델" : "Models";
  return [
    screen("models-pool", ko ? "라우팅 풀" : "Routing pool", models, ["모델", "라우팅", "routing", "model"], (server) => openModelsPage("pool", server)),
    screen("models-providers", ko ? "공급자 연결" : "Providers", models,
      ["모델", "계정", "로그인", "사용량", "account", "login", "provider", "usage", "Claude", "Codex", "Antigravity", "API key"], (server) => openModelsPage("providers", server)),
    screen("models-runtimes", ko ? "CLI 런타임" : "CLI runtimes", models, ["모델", "claude code", "codex", "cli", "runtime"], (server) => openModelsPage("runtimes", server)),
    screen("plugins", ko ? "플러그인" : "Plugins", "", ["마켓플레이스", "plugin", "marketplace", "MCP"], (server) => {
      chooseMachine(server);
      closeSettingsModal();
      openStageView(GLOBAL_PLUGINS_STAGE_ID);
    }),
    screen("manage", manageLabel, "", ["업데이트", "연결", "머신", "machine", "update", "console"], manage),
  ];
}

/** 어느 대화를 열었든 함대의 대표에서 다루는 설정. */
const FLEET_SETTINGS = [
  { id: "connectivity", ko: "원격 접속", en: "Remote access", aliases: ["원격", "포트", "휴대폰", "remote", "port", "phone"] },
  { id: "computer-use", ko: "컴퓨터 사용", en: "Computer Use", aliases: ["컴퓨터", "computer use"] },
] as const;

/** 대화 검색과 보관함은 이어져 있는 머신마다 따로 묻는다. */
const readOpen = (machines: readonly ServerStore[]) => (): string => machines.filter((server) => server.isOpen()).map(({ id }) => id).join("\n");

export function usePaletteResults(text: string, admiral: string, onManage: (server: ServerStore) => void) {
  const machines = useFleetMachines();
  const many = machines.length > 1;
  const openKey = useSyncExternalStore(subscribeMachineReach, readOpen(machines), readOpen(machines));
  const locale = useConsoleLocale();
  const t = useT();
  const crew = fleetCommodores.use();
  const readArchives = () => archivesOf(machines);
  const archives = useSyncExternalStore(subscribeObjectiveArchive, readArchives, readArchives);
  const query = text.trim();
  const [found, setFound] = useState<{ readonly query: string; readonly hits: ReadonlyMap<ServerStore, readonly HistoryHit[]> }>({ query: "", hits: new Map() });
  const [selected, setSelected] = useState<HistoryHit | null>(null);
  // 머신마다 따로 묻는다. 느리거나 끊긴 머신이 있어도 먼저 온 것부터 보인다.
  useEffect(() => {
    setFound({ query, hits: new Map() });
    setSelected(null);
    if (!query || query.length > 200) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      for (const server of machines) {
        if (!server.isOpen()) continue;
        void searchPaletteHistory(server, query, admiral, controller.signal,
          (hits) => setFound((current) => ({ query, hits: new Map(current.query === query ? current.hits : []).set(server, hits) })),
          many ? HISTORY_LIMIT_EACH : HISTORY_LIMIT);
      }
    }, 330);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [machines, many, openKey, query, admiral]);

  useEffect(() => {
    if (!query) return;
    let releases: (() => void)[] = [];
    const timer = window.setTimeout(() => { releases = machines.filter((server) => server.isOpen()).map(observeArchiveSection); }, 180);
    return () => { window.clearTimeout(timer); for (const release of releases) release(); };
  }, [machines, openKey, query !== ""]);

  const hits = useMemo(() => found.query === query ? machines.flatMap((server) => found.hits.get(server) ?? []) : [], [found, machines, query]);
  const groups = useMemo(() => {
    const groups: RailSearchGroup[] = [];
    if (!query) return groups;
    const ko = locale === "ko";
    const open = new Set(openKey.split("\n"));
    if (many) {
      const screens = machineScreens(ko, t("fleet.machines"), onManage);
      const choices = screens.flatMap((screen) => machines.map((server) => {
        const machine = machineLabelOf(server);
        const id = `${screen.id}:${server.id}`;
        return { screen, server, item: makeItem({ id, label: screen.label, path: machine, directAliases: [...screen.aliases, machine], sectionId: "advanced" }) };
      }));
      const matched = new Set(matchSettingsSearchItems(choices.map(({ item }) => item), query).map(({ id }) => id));
      const results = choices.filter(({ item }) => matched.has(item.id)).map(({ screen, server, item }): PaletteResult => ({
        id: item.id, title: screen.label, ...(screen.path ? { subtitle: screen.path } : {}), machine: { server, lead: true }, activate: () => screen.open(server),
      }));
      if (results.length) groups.push({ panelId: "palette-machines", panelTitle: ko ? "머신마다 다른 것" : "Per machine", results });
    }
    const owners = new Map(crew.map(({ server, item }) => [item.commodoreId, { server, name: item.alias || item.label }]));
    // 머신마다 다른 화면은 위에서 머신별로 세웠다.
    const choices = searchDestinations(locale, crew.map(({ item }) => item)).filter(({ id }) => !many || id.startsWith("folders-"));
    const settings: PaletteResult[] = matchSettingsSearchItems(choices, query).map((item) => {
      const owner = owners.get(item.id.slice("folders-".length));
      return {
        id: item.id, title: item.label, subtitle: item.path, ...(owner ? { machine: { server: owner.server } } : {}),
        activate: () => choices.find((choice) => choice.id === item.id)?.open(),
      };
    });
    if (many) {
      const items = FLEET_SETTINGS.map((row) => makeItem({ id: row.id, label: ko ? row.ko : row.en, path: "", directAliases: [row.ko, row.en, ...row.aliases], sectionId: row.id }));
      settings.push(...matchSettingsSearchItems(items, query).map((item): PaletteResult => ({
        id: item.id, title: item.label, activate: () => openSettingsSurface(item.id),
      })));
    }
    const needle = query.toLowerCase().replace(/\s/g, "");
    if (settings.length) {
      // 이름을 그대로 적은 설정은 머신 이름에 걸린 결과보다 앞선다(「컴퓨터 사용」과 「이 컴퓨터」).
      const named = settings.some(({ title }) => title.toLowerCase().replace(/\s/g, "") === needle);
      groups[named ? "unshift" : "push"]({ panelId: "palette-settings", panelTitle: ko ? "설정" : "Settings", results: settings });
    }
    const archived: PaletteResult[] = [];
    for (const { server, snapshot } of archives) {
      if (!open.has(server.id)) continue;
      for (const { objectiveRecord: row } of snapshot.entries) {
        const owner = owners.get(row.commodoreId)?.name ?? "";
        if (![row.title, owner, many ? machineLabelOf(server) : "", "보관함 복원 archive restore"].some((s) => s.toLowerCase().replace(/\s/g, "").includes(needle))) continue;
        archived.push({
          id: row.id, title: row.title, subtitle: [t("archive.title"), owner].filter(Boolean).join(" › "), machine: { server },
          activate: () => openSettingsSurface("archive", { archiveTarget: { id: row.id, title: row.title } }),
        });
        if (archived.length === ARCHIVE_LIMIT) break;
      }
      if (archived.length === ARCHIVE_LIMIT) break;
    }
    if (archived.length) groups.push({ panelId: "palette-archive", panelTitle: t("archive.title"), results: archived });
    if (hits.length) groups.push({
      panelId: "palette-history", panelTitle: ko ? "대화 내용" : "Conversations",
      results: hits.map((hit) => {
        const plain = stripMarkdownDecorations(hit.text);
        const start = Math.max(0, plain.toLowerCase().indexOf(query.toLowerCase()) - 18);
        return {
          id: [hit.kind, hit.id, hit.seq].join("-"),
          title: (start ? "…" : "") + plain.slice(start, start + 110),
          subtitle: hit.label, machine: { server: hit.server }, activate: () => setSelected(hit),
        };
      }),
    });
    return groups;
  }, [query, many, machines, openKey, crew, archives, hits, locale, onManage, t]);
  return { groups, preview: selected && hits.includes(selected) ? selected : null, back: () => setSelected(null) };
}

/** ⌘K 대화 미리보기에서 마크다운 꾸밈 기호(`**…**`, `` `…` ``, 링크 등)가 그대로 보이지 않게 걷는다. */
function stripMarkdownDecorations(text: string): string {
  return text
    .replace(/```[^\n]*\n?/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*#{1,6}\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/\*\*|__|~~/g, "")
    .replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=[\s).,!?:;]|$)/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
}

type ArchiveRow = { readonly server: ServerStore; readonly snapshot: NonNullable<ReturnType<typeof getObjectiveArchiveState>["snapshot"]> };
let archiveRows: readonly ArchiveRow[] = [];
/** 읽어 둔 보관함들. 그대로면 같은 배열이다. */
function archivesOf(machines: readonly ServerStore[]): readonly ArchiveRow[] {
  const next = machines.flatMap((server): ArchiveRow[] => {
    const { snapshot, error } = getObjectiveArchiveState(server);
    return snapshot && !error ? [{ server, snapshot }] : [];
  });
  const same = next.length === archiveRows.length && next.every((row, index) => row.server === archiveRows[index]!.server && row.snapshot === archiveRows[index]!.snapshot);
  return same ? archiveRows : (archiveRows = next);
}
