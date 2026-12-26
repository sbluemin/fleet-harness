import { useRef, useState } from "react";
import type { ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import { readFlushedCommodoreComposerText, useCommodoreComposerText } from "../../../../../features/commodore/client/commodore-inbox-section.js";
import { commodoreSectionLabel } from "../../../../../features/commodore/client/commodore-list.js";
import { objectivesApi, post } from "../../../../../features/objectives/client/objectives-state.js";
import { useConsoleLocale, useT } from "../../i18n/index.js";
import { MobileIcon } from "./mobile-icons.js";
import { MobileSheet } from "./mobile-sheet.js";
import { registerCopy } from "./mobile-register-copy.js";
import "./mobile-register.css";

/**
 * 사령관 채팅에서 바로 목표 등록(#4012) — 0.31.0 시트 문법(MobileSheet + mobile-field)으로 렌더한다.
 * 초안이 있으면 입력창 위 알약 단추로 바로 목표 제목·브리핑을 채워 올릴 수 있다.
 */
export function MobileRegister({ owner, openObjective }: {
  readonly owner: ConsoleCommodoreSummary;
  readonly openObjective: (id: string) => void;
}) {
  const t = useT();
  const copy = registerCopy[useConsoleLocale()];
  const draft = useCommodoreComposerText(owner.commodoreId).trim();
  const retry = useRef<{ body: string; requestId: string } | null>(null);
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [briefing, setBriefing] = useState("");
  const [folder, setFolder] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"failed" | "changed" | "conflict" | null>(null);

  const folders = owner.theaters.filter((item) => item.status === "available");
  const theaterId = folders.length > 1
    ? folders.find((item) => item.theaterId === folder)?.theaterId
    : folders[0]?.theaterId;
  const count = Array.from(title.trim()).length;
  const disabled = busy || !count || count > 20 || briefing.length > 20000 || (folders.length > 1 && !theaterId);

  function showForm() {
    const latest = readFlushedCommodoreComposerText(owner.commodoreId).trim();
    const short = Array.from(latest).length <= 20;
    setTitle(short ? latest : "");
    setBriefing(short ? "" : latest);
    setFolder("");
    setError(null);
    setOpen(true);
  }

  async function register() {
    if (disabled) return;
    setBusy(true);
    setError(null);
    try {
      const api = objectivesApi();
      if (!api) throw new Error("objectives_unavailable");
      const input = { commodoreId: owner.commodoreId, title: title.trim(), briefing, theaterId };
      const body = JSON.stringify(input);
      if (retry.current?.body !== body) {
        retry.current = { body, requestId: crypto.getRandomValues(new Uint32Array(4)).join("-") };
      }
      const result = await post<{ objectiveId: string }>(api, "/objective/create", { ...input, requestId: retry.current.requestId });
      setOpen(false);
      setTitle("");
      setBriefing("");
      setFolder("");
      retry.current = null;
      openObjective(result.objectiveId);
    } catch (cause) {
      const code = cause instanceof Error ? cause.message : "";
      setError(code === "theater_not_owned" || code === "theater_required" ? "changed" : code === "request_conflict" ? "conflict" : "failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {draft ? (
        <div className="mobile-register-bar">
          <button
            type="button"
            data-press="r1"
            className="mobile-register-pill"
            onMouseDown={(event) => { if (event.button === 0) event.preventDefault(); }}
            onClick={showForm}
          >
            <MobileIcon name="target" size={15} />
            <span>{copy.register}</span>
          </button>
        </div>
      ) : null}
      {open ? (
        <MobileSheet
          title={copy.register}
          onClose={() => { if (!busy) setOpen(false); }}
          dismissible={!busy}
          className="mobile-register-sheet"
          footer={
            <>
              <button type="button" className="mobile-pill-secondary" disabled={busy} onClick={() => setOpen(false)}>
                {copy.cancel}
              </button>
              <button type="button" className="mobile-pill-secondary is-inverse" disabled={disabled} onClick={() => { void register(); }}>
                {busy ? copy.saving : copy.submit}
              </button>
            </>
          }
        >
          <form className="mobile-register-form" onSubmit={(event) => { event.preventDefault(); void register(); }}>
            <p className="mobile-register-owner">
              {copy.owner} · <strong>{commodoreSectionLabel(owner, t("sidebar.commodore.fallback"))}</strong>
            </p>
            <label className="mobile-register-label">
              <span className="mobile-register-label-head">
                <span>{copy.title}</span>
                <span className={`mobile-register-count${count > 20 ? " is-over" : ""}`} aria-live="polite">{count}/20</span>
              </span>
              <input
                className="mobile-field"
                required
                disabled={busy}
                value={title}
                aria-invalid={count > 20}
                onChange={(event) => setTitle(event.target.value)}
              />
            </label>
            {folders.length > 1 ? (
              <fieldset className="mobile-register-folders" disabled={busy}>
                <legend className="mobile-register-label-head">{copy.folder}</legend>
                {folders.map((item) => (
                  <label key={item.theaterId} className={`mobile-register-folder${theaterId === item.theaterId ? " is-selected" : ""}`}>
                    <input
                      type="radio"
                      name="mobile-register-folder"
                      required
                      checked={theaterId === item.theaterId}
                      onChange={() => setFolder(item.theaterId)}
                    />
                    <span>{item.label || item.theaterId}</span>
                  </label>
                ))}
              </fieldset>
            ) : null}
            <label className="mobile-register-label">
              <span className="mobile-register-label-head">{copy.brief}</span>
              <textarea
                className="mobile-field mobile-register-textarea"
                rows={4}
                disabled={busy}
                maxLength={20000}
                value={briefing}
                onChange={(event) => setBriefing(event.target.value)}
              />
            </label>
            {briefing.length > 20000 ? <p className="mobile-register-error" role="alert">{briefing.length}/20000</p> : null}
            <p className="mobile-register-hint">{copy.hint}</p>
            {error ? <p className="mobile-register-error" role="alert">{copy[error]}</p> : null}
          </form>
        </MobileSheet>
      ) : null}
    </>
  );
}
