import { useId, useRef, useState } from "react";
import type { ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import { useCommodoreComposerText } from "../../../../../features/commodore/client/commodore-inbox-section.js";
import { commodoreSectionLabel } from "../../../../../features/commodore/client/commodore-list.js";
import { objectivesApi, post } from "../../../../../features/objectives/client/objectives-state.js";
import { useConsoleLocale, useT } from "../../i18n/index.js";
import { registerCopy } from "./mobile-register-copy.js";
import "./mobile-register.css";

export function MobileRegister({ owner, openObjective }: {
  owner: ConsoleCommodoreSummary;
  openObjective: (id: string) => void;
}) {
  const t = useT();
  const copy = registerCopy[useConsoleLocale()];
  const draft = useCommodoreComposerText(owner.commodoreId).trim();
  const heading = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const retry = useRef<{ body: string; requestId: string } | null>(null);
  const [title, setTitle] = useState("");
  const [briefing, setBriefing] = useState("");
  const [folder, setFolder] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"failed" | "changed" | "conflict" | null>(null);
  const folders = owner.theaters.filter(item => item.status === "available");
  const theaterId = folders.length > 1 ? folders.find(item => item.theaterId === folder)?.theaterId : folders[0]?.theaterId;
  const count = Array.from(title.trim()).length;
  const disabled = busy || !count || count > 20 || briefing.length > 20000 || (folders.length > 1 && !theaterId);

  function showForm() {
    const short = Array.from(draft).length <= 20;
    setTitle(short ? draft : "");
    setBriefing(short ? "" : draft);
    setFolder("");
    setError(null);
    dialog.current?.showModal();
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
      if (retry.current?.body !== body) retry.current = { body, requestId: crypto.getRandomValues(new Uint32Array(4)).join("-") };
      const result = await post<{ objectiveId: string }>(api, "/objective/create", { ...input, requestId: retry.current.requestId });
      if (!dialog.current?.open) return;
      dialog.current.close();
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

  return <>
    {draft && <button type="button" className="mobile-register-open" onClick={showForm}>{copy.register}</button>}
    <dialog className="mobile-register" ref={dialog} aria-labelledby={heading} onCancel={event => { if (busy) event.preventDefault(); }}>
      <form onSubmit={event => { event.preventDefault(); void register(); }}>
        <h2 id={heading}>{copy.register}</h2>
        <p>{copy.owner} · {commodoreSectionLabel(owner, t("mobile.commodore"))}</p>
        <label>{copy.title} <span aria-live="polite">{count}/20</span>
          <input required disabled={busy} value={title} aria-invalid={count > 20} onChange={event => setTitle(event.target.value)} />
        </label>
        {folders.length > 1 && <fieldset disabled={busy}>
          <legend>{copy.folder}</legend>
          {folders.map(item => <label key={item.theaterId}>
            <input type="radio" name="folder" required checked={theaterId === item.theaterId}
              onChange={() => setFolder(item.theaterId)} />
            {item.label || item.theaterId}
          </label>)}
        </fieldset>}
        <label>{copy.brief}
          <textarea rows={3} disabled={busy} maxLength={20000} value={briefing} onChange={event => setBriefing(event.target.value)} />
        </label>
        {briefing.length > 20000 && <p role="alert">{briefing.length}/20000</p>}
        <p>{copy.hint}</p>
        {error && <p role="alert">{copy[error]}</p>}
        <div>
          <button type="button" disabled={busy} onClick={() => dialog.current?.close()}>{copy.cancel}</button>
          <button type="submit" disabled={disabled}>{busy ? copy.saving : copy.submit}</button>
        </div>
      </form>
    </dialog>
  </>;
}
