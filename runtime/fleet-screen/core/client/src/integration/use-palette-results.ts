import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useConsoleLocale, useT } from "../i18n/index.js";
import { useOptionalActiveServerStore } from "../runtime/screen-context.js";
import { useObjectiveArchive, observeArchiveSection } from "./objective-archive.js";
import { searchPaletteHistory, type HistoryHit } from "./palette-history.js";
import type { RailSearchGroup } from "./objective-search.js";
import { searchDestinations } from "../../../../features/settings/client/search-destinations.js";
import { matchSettingsSearchItems } from "../../../../features/settings/client/settings-search-index.js";
import { openSettingsSurface } from "../../../../features/settings/client/settings-door.js";
import { useCommodoreList } from "../../../../features/commodore/client/commodore-list.js";

export function usePaletteResults(text: string, admiral: string) {
  const server = useOptionalActiveServerStore();
  const connected = useSyncExternalStore(
    (listener) => server?.connection.status.subscribe(listener) ?? (() => {}),
    () => server?.isOpen() ?? false, () => false,
  );
  const locale = useConsoleLocale();
  const t = useT();
  const owners = useCommodoreList();
  const archive = useObjectiveArchive();
  const query = text.trim();
  const enabled = connected && query.length > 0;
  const [result, setResult] = useState<{ server: typeof server; query: string; hits: HistoryHit[] } | null>(null);
  const [selected, setSelected] = useState<HistoryHit | null>(null);
  useEffect(() => {
    setResult(null);
    setSelected(null);
    if (!enabled || !server || query.length > 200) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void searchPaletteHistory(server, query, admiral, controller.signal, (hits) => setResult({ server, query, hits }));
    }, 330);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [server, enabled, query, admiral]);

  useEffect(() => {
    if (!enabled || !server) return;
    let release: (() => void) | undefined;
    const timer = window.setTimeout(() => { release = observeArchiveSection(server); }, 180);
    return () => { window.clearTimeout(timer); release?.(); };
  }, [enabled, server]);

  const hits = enabled && result?.server === server && result.query === query ? result.hits : null;
  const groups = useMemo(() => {
    const groups: RailSearchGroup[] = [];
    if (!query) return groups;
    const ko = locale === "ko";
    const choices = searchDestinations(locale, owners);
    const settings = matchSettingsSearchItems(choices, query);
    if (settings.length) groups.push({
      panelId: "palette-settings", panelTitle: ko ? "설정" : "Settings",
      results: settings.map((item) => ({
        id: item.id, title: item.label, subtitle: item.path,
        activate: () => choices.find((choice) => choice.id === item.id)?.open(),
      })),
    });
    const needle = query.toLowerCase().replace(/\s/g, "");
    if (enabled && archive.snapshot && !archive.error) {
      const names = new Map(owners.map((owner) => [owner.commodoreId, owner.alias || owner.label]));
      const results = [];
      for (const { objectiveRecord: row } of archive.snapshot.entries) {
        const owner = names.get(row.commodoreId) ?? "";
        if (![row.title, owner, "보관함 복원 archive restore"].some((s) => s.toLowerCase().replace(/\s/g, "").includes(needle))) continue;
        results.push({
          id: row.id, title: row.title, subtitle: [t("archive.title"), owner].filter(Boolean).join(" › "),
          activate: () => openSettingsSurface("archive", { archiveTarget: { id: row.id, title: row.title } }),
        });
        if (results.length === 12) break;
      }
      if (results.length) groups.push({ panelId: "palette-archive", panelTitle: t("archive.title"), results });
    }
    if (hits?.length) groups.push({
      panelId: "palette-history", panelTitle: ko ? "대화 내용" : "Conversations",
      results: hits.map((hit) => {
        const start = Math.max(0, hit.text.toLowerCase().indexOf(query.toLowerCase()) - 18);
        return {
          id: [hit.kind, hit.id, hit.seq].join("-"),
          title: (start ? "…" : "") + hit.text.slice(start, start + 110).replace(/\s+/g, " "),
          subtitle: hit.label, activate: () => setSelected(hit),
        };
      }),
    });
    return groups;
  }, [query, owners, archive.snapshot, archive.error, enabled, hits, locale, t]);
  return { groups, preview: selected && hits?.includes(selected) ? selected : null, back: () => setSelected(null) };
}
