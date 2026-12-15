import { useState } from "react";
import { PlusGlyph } from "@fleet-console/ui/react";

import { useT } from "../../../core/client/src/i18n/index.js";
import { DirectoryBrowserModal } from "../../../core/client/src/chrome/components/directory-browser-modal.js";
import { describeTheaterRegistrationError } from "../../../core/client/src/integration/failure-notices.js";
import { getActiveServer } from "../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { addCommodoreTheaterFromPath, removeCommodoreTheater } from "./theaters-api.js";
import { refreshCommodoreList, useCommodoreList } from "./commodore-list.js";

/**
 * 설정 맨 위의 「Theater」 — 이 사령관이 가진 Theater 목록이다. 다른 사령관과 나누는 목록에서 골라 잇지 않는다:
 * 「+ Theater 추가」는 곧바로 폴더를 고르고 그 폴더를 이 사령관에 더하며, 행의 「제거」는 이 사령관에서만 뺀다.
 */
export function CommodoreTheaters({ commodoreId }: { readonly commodoreId: string }) {
  const t = useT();
  const commodore = useCommodoreList().find((item) => item.commodoreId === commodoreId) ?? null;
  const [browserOpen, setBrowserOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failureMessage, setFailureMessage] = useState<string | null>(null);
  const theaters = commodore?.theaters ?? [];

  const run = (work: (originServer: ServerStore | null) => Promise<void>) => {
    if (busy) return;
    const originServer = getActiveServer();
    setBusy(true);
    setFailureMessage(null);
    void work(originServer)
      .catch((error) => {
        if (originServer === null || getActiveServer() === originServer) {
          setFailureMessage(describeTheaterRegistrationError(error, t));
        }
      })
      .finally(() => setBusy(false));
  };
  const doRemove = (theaterId: string) => {
    void run(async (originServer) => {
      await removeCommodoreTheater({ commodoreId, theaterId }, undefined, originServer);
      await refreshCommodoreList(originServer);
    });
  };
  const remove = (theaterId: string) => {
    if (busy) return;
    doRemove(theaterId);
  };
  const addFolder = (path: string) => run(async (originServer) => {
    await addCommodoreTheaterFromPath(commodoreId, path, originServer);
    await refreshCommodoreList(originServer);
  });
  const pickFolder = () => {
    if (busy) return;
    setBrowserOpen(true);
  };
  const failure = failureMessage ? <p className="objectives-commodore-hint is-error" role="alert">{failureMessage}</p> : null;
  if (!commodoreId) return null;
  const note = theaters.length === 0 ? t("theaterInbox.theaters.empty") : t("theaterInbox.theaters.applies");

  return (
    <section className="objectives-commodore-section commodore-theaters" aria-label={t("theaterInbox.theaters.page")}>
      <p className="objectives-commodore-section-title">{t("theaterInbox.theaters.page")}</p>
      {theaters.length > 0 ? (
        <ul className="commodore-theaters-list">
          {theaters.map((theater) => (
            <li key={theater.theaterId} className={theater.status === "missing" ? "is-missing" : undefined}>
              <span className="commodore-theaters-name" title={theater.label}>{theater.label}</span>
              {theater.status === "missing" ? <span className="commodore-theaters-missing">{t("theaterInbox.theaters.missing")}</span> : null}
              <button type="button" className="objectives-commodore-text-button" aria-label={t("theaterInbox.theaters.removeAria", { theater: theater.label })} disabled={busy} onClick={() => remove(theater.theaterId)}>{t("theaterInbox.theaters.remove")}</button>
            </li>
          ))}
        </ul>
      ) : null}
      <button type="button" className="commodore-theaters-add" disabled={busy} onClick={pickFolder}>
        <span className="objectives-row-ic objectives-plus" aria-hidden="true"><PlusGlyph /></span>
        <span>{t("theaterInbox.theaters.add")}</span>
      </button>
      {failure}
      <p className="objectives-commodore-hint">{note}</p>
      <DirectoryBrowserModal open={browserOpen} onCancel={() => setBrowserOpen(false)} onConfirm={(path) => { setBrowserOpen(false); addFolder(path); }} />
    </section>
  );
}
