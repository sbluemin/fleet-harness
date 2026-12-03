import { useEffect, useRef, useState } from "react";
import { SettingsRow, SettingsToggle } from "./preferences-context.js";

import { useT } from "../../../core/client/src/i18n/index.js";
import { useOptionalActiveServerStore } from "../../../core/client/src/runtime/screen-context.js";
import { getActiveServer, requestServer } from "../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import "./commodore-session-settings.css";

export interface CommodoreBasePromptState { readonly commodoreId: string; readonly basePromptEnabled: boolean }

async function requestCommodoreSetting<T>(
  route: string,
  commodoreId: string,
  body: unknown,
  signal?: AbortSignal,
  targetStore?: ServerStore | null,
): Promise<T> {
  const response = await requestServer(`/api/v1/agent/${route}?commodoreId=${encodeURIComponent(commodoreId)}`, {
    ...(body === undefined ? {} : { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), signal,
  }, targetStore);
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result?.error ?? "commodore_settings_failed"), { status: response.status });
  if (result?.commodoreId !== commodoreId) throw new Error("invalid_commodore_settings");
  return result as T;
}
const fetchCommodoreBasePrompt = (commodoreId: string, signal?: AbortSignal, targetStore?: ServerStore | null): Promise<CommodoreBasePromptState> => requestCommodoreSetting("commodore-system-prompt", commodoreId, undefined, signal, targetStore);
const saveCommodoreBasePrompt = (commodoreId: string, basePromptEnabled: boolean, signal?: AbortSignal, targetStore?: ServerStore | null): Promise<CommodoreBasePromptState> => requestCommodoreSetting("commodore-system-prompt", commodoreId, { basePromptEnabled }, signal, targetStore);

type CommodoreToggleState = "loading" | "ready" | "saving" | "loadFailed" | "saveFailed";

export interface CommodoreToggleController {
  readonly value: boolean | null;
  readonly state: CommodoreToggleState;
  readonly change: (next: boolean) => void;
}

/** 사령관 한 명의 켬·끔 설정 하나를 읽고 저장한다. 실패한 저장은 앞 값으로 되돌린다. */
function useCommodoreToggle(
  commodoreId: string,
  read: (id: string, signal: AbortSignal, targetStore: ServerStore | null) => Promise<boolean>,
  write: (id: string, next: boolean, targetStore: ServerStore | null) => Promise<boolean>,
): CommodoreToggleController {
  const activeServer = useOptionalActiveServerStore() ?? getActiveServer();
  const [value, setValue] = useState<boolean | null>(null);
  const [state, setState] = useState<CommodoreToggleState>("loading");
  const revisionRef = useRef(0);
  useEffect(() => {
    const controller = new AbortController();
    const originServer = activeServer;
    ++revisionRef.current;
    setValue(null);
    setState("loading");
    void read(commodoreId, controller.signal, originServer).then((result) => {
      if (controller.signal.aborted) return;
      setValue(result);
      setState("ready");
    }, () => { if (!controller.signal.aborted) setState("loadFailed"); });
    return () => {
      ++revisionRef.current;
      controller.abort();
    };
  }, [commodoreId, activeServer]); // eslint-disable-line react-hooks/exhaustive-deps
  const change = (next: boolean) => {
    const previous = value;
    const originServer = activeServer;
    const revision = ++revisionRef.current;
    setValue(next);
    setState("saving");
    void write(commodoreId, next, originServer).then((result) => {
      if (revision !== revisionRef.current) return;
      setValue(result);
      setState("ready");
    }, () => {
      if (revision !== revisionRef.current) return;
      setValue(previous);
      setState("saveFailed");
    });
  };
  return { value, state, change };
}

/** 이 사령관의 새 Claude Code 세션에 Claude Code 기본 시스템 지침을 실을지. 기본은 켬이다. */
export function useCommodoreBasePrompt(commodoreId: string): CommodoreToggleController {
  return useCommodoreToggle(
    commodoreId,
    async (id, signal, targetStore) => (await fetchCommodoreBasePrompt(id, signal, targetStore)).basePromptEnabled,
    async (id, next, targetStore) => (await saveCommodoreBasePrompt(id, next, undefined, targetStore)).basePromptEnabled,
  );
}

export function useCommanderSubagents(commodoreId: string): CommodoreToggleController {
  return useCommodoreToggle(
    commodoreId,
    async (id, signal, targetStore) => (await requestCommodoreSetting<{ subagentsKept: boolean }>("commodore-subagents", id, undefined, signal, targetStore)).subagentsKept,
    async (id, next, targetStore) => (await requestCommodoreSetting<{ subagentsKept: boolean }>("commodore-subagents", id, { subagentsKept: next }, undefined, targetStore)).subagentsKept,
  );
}

function CommodoreToggleRow({ controller, mobile, label, ariaLabel, onHint, offHint, loadFailed, saveFailed }: {
  readonly controller: CommodoreToggleController;
  readonly mobile: boolean;
  readonly label: string;
  readonly ariaLabel: string;
  readonly onHint: string;
  readonly offHint: string;
  readonly loadFailed: string;
  readonly saveFailed: string;
}) {
  const t = useT(mobile);
  const { value, state, change } = controller;
  return (
    <div className="commodore-session-setting">
      <SettingsRow label={label} hint={value === null ? undefined : value ? onHint : offHint}>
        {state === "loading" ? <span className="commodore-session-setting-status" role="status">{t("sidebar.commodore.setting.loading")}</span>
          : state === "loadFailed" ? <span className="commodore-session-setting-status is-error" role="alert">{loadFailed}</span>
            : <SettingsToggle checked={value === true} busy={state === "saving"} ariaLabel={ariaLabel} onChange={change} />}
      </SettingsRow>
      {state === "saveFailed" ? <p className="commodore-session-setting-status is-error" role="alert">{saveFailed}</p> : null}
    </div>
  );
}

/** Claude Code 기본 시스템 지침 탑재 여부. 사령관의 지휘관·구성원 모두의 새 세션에 적용된다. */
export function CommodoreBasePromptSection({ controller, mobile = false }: { readonly controller: CommodoreToggleController; readonly mobile?: boolean }) {
  const t = useT(mobile);
  return (
    <CommodoreToggleRow
      controller={controller}
      mobile={mobile}
      label={t("sidebar.commodore.basePrompt.toggle")}
      ariaLabel={t("sidebar.commodore.basePrompt.ariaLabel")}
      onHint={t("sidebar.commodore.basePrompt.onHint")}
      offHint={t("sidebar.commodore.basePrompt.offHint")}
      loadFailed={t("sidebar.commodore.basePrompt.loadFailed")}
      saveFailed={t("sidebar.commodore.setting.saveFailed")}
    />
  );
}

export function CommanderSubagentsSection({ controller, mobile = false }: { readonly controller: CommodoreToggleController; readonly mobile?: boolean }) {
  const t = useT(mobile);
  return (
    <CommodoreToggleRow
      controller={controller}
      mobile={mobile}
      label={t("sidebar.commodore.commanderSubagents.toggle")}
      ariaLabel={t("sidebar.commodore.commanderSubagents.toggle")}
      onHint={t("sidebar.commodore.commanderSubagents.allowedHint")}
      offHint={t("sidebar.commodore.commanderSubagents.blockedHint")}
      loadFailed={t("sidebar.commodore.commanderSubagents.loadFailed")}
      saveFailed={t("sidebar.commodore.setting.saveFailed")}
    />
  );
}
