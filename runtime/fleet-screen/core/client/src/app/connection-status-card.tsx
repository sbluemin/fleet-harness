import { useEffect, useMemo, useRef, useState } from "react";
import { ConsoleManagementSurface } from "../chrome/components/console-management-surface.js";
import { useConsoleActions } from "../runtime/console-profile.js";
import type { ServerAddResult } from "../../../../slots/index.js";
import { useT } from "../i18n/index.js";
import { describeServerAddResult } from "../runtime/server-add-result.js";
import { useServerAttention } from "../runtime/server-attention.js";
import {
  emitServerAddNotice,
  serverStatusMessageKey,
  serverUrgentCount,
} from "../runtime/server-navigation.js";
import {
  useScreenSlots,
  useServerRegistry,
  useServerStores,
  useSlotValue,
} from "../runtime/screen-context.js";
import {
  judgeConnectionCompatibility,
  resolveServerMark,
  type ServerStore,
} from "../runtime/server-store.js";

const CHECK_AGAIN_COOLDOWN_MS = 1_000;

export type ServerAddFailure = Extract<ServerAddResult, { readonly ok: false }>;

export function AddServerForm({
  onAdded,
  onAddNotice,
  submitLabel,
  placeholder,
}: {
  readonly onAdded?: (id: string) => void;
  readonly onAddNotice?: (result: ServerAddFailure) => void;
  readonly submitLabel: string;
  readonly placeholder: string;
}) {
  const slots = useScreenSlots();
  const t = useT();
  const manage = slots.connections.manage;
  const picker = useRef<HTMLInputElement>(null);
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [errorState, setErrorState] = useState<ServerAddFailure | "generic" | null>(null);

  const errorMessage = useMemo(() => {
    if (errorState === null) return null;
    if (errorState === "generic") return t("screen.addError.generic");
    const outcome = describeServerAddResult(errorState, t);
    return outcome.kind === "error" || outcome.kind === "self" ? outcome.message : null;
  }, [errorState, t]);

  if (!manage) return null;

  const submit = async (raw: string | File | undefined): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setErrorState(null);
    try {
      const trimmed = typeof raw === "string" ? raw.trim() : (await manage.scanAccessLink?.(raw))?.trim();
      if (!trimmed) return;
      const result = await manage.add(trimmed);
      const outcome = describeServerAddResult(result, t);
      if (outcome.kind === "added") {
        setLink("");
        onAdded?.(outcome.id);
      } else if (outcome.kind === "canceled") {
        // 사람이 런타임 확인을 스스로 취소 — 실패 알림을 띄우지 않고 입력을 그대로 둔다.
        setErrorState(null);
      } else if (outcome.kind === "self") {
        if (slots.connections.home) {
          onAddNotice?.(result as ServerAddFailure);
          onAdded?.(slots.connections.home.id);
        } else {
          setErrorState(result as ServerAddFailure);
        }
      } else {
        setErrorState(result as ServerAddFailure);
      }
    } catch {
      console.error("[fleet-screen] Console pairing failed");
      setErrorState(raw instanceof File ? { ok: false, reason: "pairing_target_invalid" } : "generic");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="screen-server-add-form"
      data-pairing={!!manage.scanAccessLink || undefined}
      onSubmit={(event) => {
        event.preventDefault();
        void submit(link);
      }}
    >
      {manage.scanAccessLink && <>
        <button type="button" className="screen-server-btn is-primary" disabled={busy} onClick={() => void submit(undefined)}>
          {t("screen.empty.scan")}
        </button>
        <input hidden ref={picker} type="file" accept="image/*" onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void submit(file);
        }} />
        <button type="button" className="screen-server-btn" disabled={busy} onClick={() => picker.current?.click()}>
          {t("screen.empty.image")}
        </button>
      </>}
      <input
        autoComplete="off"
        spellCheck={false}
        type="text"
        className="screen-server-add-input"
        value={link}
        onChange={(event) => setLink(event.target.value)}
        placeholder={placeholder}
        disabled={busy}
      />
      <div className="screen-server-add-actions">
        <button type="submit" className="screen-server-btn is-primary" hidden={!!manage.scanAccessLink && !link.trim()} disabled={busy || link.trim().length === 0}>
          {submitLabel}
        </button>
      </div>
      {errorMessage ? <p className="screen-server-error" role="alert">{errorMessage}</p> : null}
    </form>
  );
}

export function StoppedSwitchTargetRow({
  store,
  onSelect,
}: {
  readonly store: ServerStore;
  readonly onSelect: (id: string) => void;
}) {
  const t = useT();
  const label = useSlotValue(store.connection.label);
  const status = useSlotValue(store.connection.status);
  const mark = resolveServerMark(store.connection);
  const attention = useServerAttention(status === "open" ? store : null);
  const urgent = serverUrgentCount(attention);

  return (
    <button
      type="button"
      className="screen-status-switch-btn"
      data-server-id={store.id}
      data-status={status}
      onClick={() => onSelect(store.id)}
    >
      <span className="screen-server-mark" data-tone={mark.tone} aria-hidden="true">{mark.letters}</span>
      <span className="screen-status-switch-label">{label}</span>
      <span className="screen-status-switch-status">{t(serverStatusMessageKey(status))}</span>
      {urgent > 0 ? (
        <span className="screen-attention-pill is-urgent" aria-label={t("screen.servers.attentionUrgent", { count: String(urgent) })}>
          {urgent}
        </span>
      ) : attention.unread > 0 ? (
        <span className="screen-attention-pill" aria-label={t("screen.servers.attentionUnread", { count: String(attention.unread) })}>
          {attention.unread}
        </span>
      ) : null}
      <span className="screen-server-dot" data-status={status} aria-hidden="true" />
    </button>
  );
}

export function StoppedCardServerSwitcher({ currentId }: { readonly currentId: string }) {
  const stores = useServerStores();
  const registry = useServerRegistry();
  const t = useT();
  const others = stores.filter((item) => item.id !== currentId);
  if (others.length === 0) return null;

  return (
    <nav className="screen-status-switcher" aria-label={t("screen.servers.switchOther")}>
      <p className="screen-status-switcher-title">{t("screen.servers.switchOther")}</p>
      <div className="screen-status-switcher-list">
        {others.map((other) => (
          <StoppedSwitchTargetRow
            key={other.id}
            store={other}
            onSelect={(id) => registry.select(id)}
          />
        ))}
      </div>
    </nav>
  );
}

export function StoppedConnectionCard({
  store,
  onAddNotice,
  overlay = false,
  scoped = false,
}: {
  readonly store: ServerStore;
  readonly onAddNotice?: (result: ServerAddFailure) => void;
  readonly overlay?: boolean;
  readonly scoped?: boolean;
}) {
  const slots = useScreenSlots();
  const serverRegistry = useServerRegistry();
  const t = useT();
  const label = useSlotValue(store.connection.label);
  const detail = useSlotValue(store.connection.detail);
  const status = useSlotValue(store.connection.status);
  useSlotValue(store.connection.contract);
  const mark = resolveServerMark(store.connection);
  const compatibility = judgeConnectionCompatibility(store.connection);
  const { managed } = useConsoleActions(store);
  const homeStore = slots.connections.home ? serverRegistry.get(slots.connections.home.id) : null;
  const [checkingAgain, setCheckingAgain] = useState(false);
  const [managing, setManaging] = useState(false);

  useEffect(() => {
    if (status !== "incompatible") {
      setCheckingAgain(false);
      return;
    }
    if (!checkingAgain) return;
    const timer = setTimeout(() => setCheckingAgain(false), CHECK_AGAIN_COOLDOWN_MS);
    return () => clearTimeout(timer);
  }, [checkingAgain, status]);

  const handleCheckAgain = (): void => {
    if (checkingAgain) return;
    setCheckingAgain(true);
    store.reopenByUser();
  };

  const handleAddNotice = onAddNotice ?? emitServerAddNotice;
  const isScopedManagedStopped = scoped
    && managed.isManaged
    && (managed.lifecycle === "stopped" || managed.lifecycle === "failed");
  const isScopedManagedTransitioning = scoped
    && managed.isManaged
    && (managed.lifecycle === "starting" || managed.lifecycle === "stopping");
  return (
    <div className="screen-status-card" data-scoped={scoped ? "true" : undefined}>
      <span className="screen-server-mark is-large" data-tone={mark.tone} data-fleet-brand-mark="true" aria-hidden="true">{mark.letters}</span>
      <h1>{label}</h1>
      {detail !== null ? <p className="screen-status-detail">{detail}</p> : null}

      {isScopedManagedStopped || isScopedManagedTransitioning ? (
        <p>{t(managed.statusLabel)}</p>
      ) : status === "closed" ? (
        <>
          <p>{t("screen.status.closedBody")}</p>
          <button type="button" className="screen-server-btn is-primary" onClick={() => store.reopenByUser()}>
            {t("screen.servers.reconnect")}
          </button>
        </>
      ) : status === "unauthorized" ? (
        <>
          <p>{t("screen.status.unauthorizedBody")}</p>
          <AddServerForm
            submitLabel={t("screen.status.repairSubmit")}
            placeholder={t("screen.status.repairPlaceholder")}
            onAdded={(id) => serverRegistry.select(id)}
            onAddNotice={handleAddNotice}
          />
        </>
      ) : status === "incompatible" ? (
        <>
          <p>
            {compatibility === "update-screen"
              ? t("screen.status.incompatibleUpdateScreen")
              : t("screen.status.incompatibleUpdateServer")}
          </p>
          <div className="screen-server-add-actions">
            {compatibility === "update-screen" && slots.updates ? (
              <button type="button" className="screen-server-btn is-primary" onClick={() => { void slots.updates?.install(); }}>
                {t("screen.status.updateApp")}
              </button>
            ) : null}
            <button
              type="button"
              className={`screen-server-btn${compatibility === "update-screen" && slots.updates ? "" : " is-primary"}`}
              data-action="check-again"
              disabled={checkingAgain}
              onClick={handleCheckAgain}
            >
              {t("screen.status.checkAgain")}
            </button>
          </div>
        </>
      ) : (
        <>
          <p>{t("screen.status.connectingBody")}</p>
          {overlay ? (
            <button type="button" className="screen-server-btn is-primary" disabled>
              {t("screen.status.connectingBody")}
            </button>
          ) : null}
        </>
      )}

      {scoped ? (
        <div className="screen-server-add-actions">
          {homeStore !== null && homeStore.id !== store.id ? (
            <button
              type="button"
              className="screen-server-btn"
              data-server-id={homeStore.id}
              onClick={() => serverRegistry.select(homeStore.id)}
            >
              {t("chrome.consoles.home")}
            </button>
          ) : null}
          <button type="button" className="screen-server-btn" onClick={() => setManaging(!managing)}>{t("chrome.consoles.manageThis")}</button>
        </div>
      ) : (
        <StoppedCardServerSwitcher currentId={store.id} />
      )}

      {!scoped && slots.connections.manage?.scanAccessLink && status !== "unauthorized" && (
        <AddServerForm submitLabel={t("screen.empty.addSubmit")} placeholder={t("screen.empty.addPlaceholder")}
          onAdded={id => serverRegistry.select(id)} onAddNotice={handleAddNotice} />
      )}
      {managing && <ConsoleManagementSurface key={store.id} store={store} onClose={() => setManaging(false)} />}
    </div>
  );
}
