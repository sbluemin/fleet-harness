import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { commandTrust } from "../../console-use/client/person-only.js";
import type { Translate } from "@fleet-console/i18n";
import {
  MAX_CUSTOM_MCP_COMMAND,
  MAX_CUSTOM_MCP_DESCRIPTION,
  MAX_CUSTOM_MCP_NAME,
  MAX_CUSTOM_MCP_URL,
  MAX_CUSTOM_MCP_VALUE_NAME,
  MAX_CUSTOM_MCP_VALUES,
  MAX_PLUGIN_KEY_LENGTH,
  type CustomMcpCheck,
  type CustomMcpInput,
  type CustomMcpValueInput,
  type PluginCatalogEntry,
} from "@fleet-console/protocol/features/commodore/shared/contracts/plugins";
import type { CommodoreMessageKey } from "./i18n/index.js";

type T = Translate<CommodoreMessageKey>;
type Transport = "http" | "stdio";
/** 입력 형식을 보여 주는 예시 — 주소와 명령이라 번역하지 않는다. */
const URL_EXAMPLE = "https://example.com/mcp";
const COMMAND_EXAMPLE = "npx -y @example/mcp-server";
/** 헤더·환경 변수 한 줄. `saved` 면 서버가 값을 쥐고 있고, 빈 칸은 그 값을 그대로 쓴다는 뜻이다. */
interface ValueRow { readonly id: number; readonly name: string; readonly value: string; readonly saved: boolean }

let rowSeq = 0;
const rowOf = (name = "", saved = false): ValueRow => ({ id: ++rowSeq, name, value: "", saved });
const filledRow = (row: ValueRow): boolean => row.name.trim() !== "" || row.value !== "";
const rowReady = (row: ValueRow): boolean => row.name.trim() !== "" && (row.saved || row.value.trim() !== "");
const valuesOf = (rows: readonly ValueRow[]): readonly CustomMcpValueInput[] =>
  rows.filter(filledRow).map(({ name, value }) => ({ name: name.trim(), ...(value.trim() ? { value: value.trim() } : {}) }));

function validUrl(value: string): boolean {
  try {
    const url = new URL(value.trim());
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password && !url.hash;
  } catch { return false; }
}

/** 저장한 서버의 주소나 명령 한 줄 — 목록과 상세가 함께 쓴다. */
export const customMcpTarget = (custom: NonNullable<PluginCatalogEntry["custom"]>): string => custom.type === "http" ? custom.url : custom.command;

function ValueRows({ t, kind, rows, busy, onChange }: {
  readonly t: T;
  readonly kind: "header" | "env";
  readonly rows: readonly ValueRow[];
  readonly busy: boolean;
  readonly onChange: (rows: readonly ValueRow[]) => void;
}) {
  const label = t(`commodore.plugins.custom.${kind}`);
  const patch = (id: number, next: Partial<ValueRow>) => onChange(rows.map((row) => row.id === id ? { ...row, ...next } : row));
  return (
    <fieldset className="commodore-mcp-field">
      <legend>{label}</legend>
      {rows.map((row) => (
        <div key={row.id} className="commodore-mcp-value">
          <input className="commodore-plugins-field" value={row.name} placeholder={t(`commodore.plugins.custom.${kind}Name`)} aria-label={t("commodore.plugins.custom.valueNameAria", { kind: label })}
            maxLength={MAX_CUSTOM_MCP_VALUE_NAME} autoComplete="off" autoCapitalize="off" spellCheck={false} disabled={busy}
            onChange={(event) => patch(row.id, { name: event.target.value, saved: false })} />
          <input className="commodore-plugins-field" type="password" value={row.value} placeholder={t(row.saved ? "commodore.plugins.custom.savedValue" : "commodore.plugins.custom.value")}
            aria-label={t("commodore.plugins.custom.valueAria", { name: row.name || label })} maxLength={MAX_PLUGIN_KEY_LENGTH} autoComplete="new-password" spellCheck={false} disabled={busy}
            onChange={(event) => patch(row.id, { value: event.target.value })} />
          <button type="button" className="commodore-plugins-text is-danger" disabled={busy} aria-label={t("commodore.plugins.custom.dropAria", { name: row.name || label })}
            onClick={() => onChange(rows.filter((item) => item.id !== row.id))}>{t("commodore.plugins.custom.drop")}</button>
        </div>
      ))}
      {rows.length < MAX_CUSTOM_MCP_VALUES ? (
        <button type="button" className="commodore-plugins-text commodore-mcp-more" disabled={busy} onClick={() => onChange([...rows, rowOf()])}>{t(`commodore.plugins.custom.${kind}Add`)}</button>
      ) : null}
    </fieldset>
  );
}

/**
 * 사용자 지정 MCP 서버를 추가하거나 고치는 화면. 비밀 값은 서버가 돌려주지 않으므로 저장한 자리만 보이고, 비워 두면 그대로다.
 * 명령으로 여는 서버는 서버가 신뢰를 요구하면(`trust_required`) 실행할 명령을 보여 주고 확인을 받아 다시 보낸다.
 */
export function CustomMcpForm({ t, titleId, entry, errorWord, onCancel, onSave }: {
  readonly t: T;
  readonly titleId: string;
  /** 고칠 서버. 없으면 새로 추가한다. */
  readonly entry?: PluginCatalogEntry | undefined;
  readonly errorWord: (code: string) => string;
  readonly onCancel: () => void;
  /** 실패하면 오류 코드로 거절한다. */
  readonly onSave: (server: CustomMcpInput, trusted: boolean) => Promise<void>;
}): ReactNode {
  const custom = entry?.custom;
  const [name, setName] = useState(entry?.displayName ?? "");
  const [description, setDescription] = useState(entry?.description ?? "");
  const [transport, setTransport] = useState<Transport>(custom?.type ?? "http");
  const [url, setUrl] = useState(custom?.type === "http" ? custom.url : "");
  const [urlLeft, setUrlLeft] = useState(false);
  const [token, setToken] = useState("");
  const [tokenSaved, setTokenSaved] = useState(custom?.type === "http" && custom.token);
  const [headers, setHeaders] = useState<readonly ValueRow[]>(() => custom?.type === "http" ? custom.headers.map((item) => rowOf(item, true)) : []);
  const [command, setCommand] = useState(custom?.type === "stdio" ? custom.command : "");
  const [env, setEnv] = useState<readonly ValueRow[]>(() => custom?.type === "stdio" ? custom.env.map((item) => rowOf(item, true)) : []);
  const [state, setState] = useState<{ readonly phase: "idle" | "saving" | "trust" } | { readonly phase: "failed"; readonly code: string }>({ phase: "idle" });
  const id = useId();
  const first = useRef<HTMLInputElement>(null);
  const trust = useRef<HTMLButtonElement>(null);
  const live = useRef(true);
  useEffect(() => { live.current = true; first.current?.focus({ preventScroll: true }); return () => { live.current = false; }; }, []);
  useEffect(() => { if (state.phase === "trust") trust.current?.focus(); }, [state.phase]);

  const busy = state.phase === "saving" || state.phase === "trust";
  const rows = transport === "http" ? headers : env;
  const urlBad = url.trim() !== "" && urlLeft && !validUrl(url);
  const ready = name.trim() !== "" && rows.filter(filledRow).every(rowReady) && (transport === "http" ? validUrl(url) : command.trim() !== "");
  const input = (): CustomMcpInput => ({
    name: name.trim(),
    ...(description.trim() ? { description: description.trim() } : {}),
    connection: transport === "http"
      ? { type: "http", url: url.trim(), ...(token.trim() ? { token: { value: token.trim() } } : tokenSaved ? { token: {} } : {}), headers: valuesOf(headers) }
      : { type: "stdio", command: command.trim(), env: valuesOf(env) },
  });
  const save = (trusted: boolean) => {
    setState({ phase: "saving" });
    void onSave(input(), trusted).catch((error: unknown) => {
      if (!live.current) return;
      const code = error instanceof Error ? error.message : "failed";
      if (code === "trust_required" && !trusted) { setState({ phase: "trust" }); return; }
      // 저장해 둔 값을 더는 쓸 수 없다 — 「저장됨」 표시를 걷어 다시 넣게 한다.
      if (code === "custom_value_required") {
        const forget = (list: readonly ValueRow[]) => list.map((row) => ({ ...row, saved: false }));
        setTokenSaved(false); setHeaders(forget); setEnv(forget);
      }
      setState({ phase: "failed", code });
    });
  };
  const submit = (event: FormEvent) => { event.preventDefault(); if (ready && !busy) save(false); };
  const title = t(entry ? "commodore.plugins.custom.editTitle" : "commodore.plugins.custom.addTitle");

  return (
    <form className="commodore-mcp-form" onSubmit={submit} noValidate aria-labelledby={titleId}>
      <header className="commodore-stage-head-main">
        <h1 id={titleId} className="machine-stage-title">{title}</h1>
        <p className="commodore-stage-lede">{t("commodore.plugins.custom.lede")}</p>
      </header>
      <label className="commodore-mcp-field"><span>{t("commodore.plugins.custom.name")}</span>
        <input ref={first} className="commodore-plugins-field is-text" value={name} maxLength={MAX_CUSTOM_MCP_NAME} autoComplete="off" disabled={busy} onChange={(event) => setName(event.target.value)} />
      </label>
      <label className="commodore-mcp-field"><span>{t("commodore.plugins.custom.description")}</span>
        <input className="commodore-plugins-field is-text" value={description} maxLength={MAX_CUSTOM_MCP_DESCRIPTION} autoComplete="off" disabled={busy} onChange={(event) => setDescription(event.target.value)} />
      </label>
      <fieldset className="commodore-mcp-field">
        <legend>{t("commodore.plugins.custom.transport")}</legend>
        <div className="commodore-mcp-transport">
          {(["http", "stdio"] as const).map((kind) => (
            <label key={kind}>
              <input type="radio" name={`${id}-transport`} checked={transport === kind} disabled={busy} onChange={() => setTransport(kind)} />
              <span>{t(`commodore.plugins.custom.${kind}`)}</span>
            </label>
          ))}
        </div>
      </fieldset>
      {transport === "http" ? <>
        <label className="commodore-mcp-field"><span>{t("commodore.plugins.custom.url")}</span>
          <input className="commodore-plugins-field" type="url" value={url} placeholder={URL_EXAMPLE} maxLength={MAX_CUSTOM_MCP_URL} autoComplete="off" autoCapitalize="off" spellCheck={false} disabled={busy}
            aria-invalid={urlBad || undefined} aria-describedby={`${id}-url`} onBlur={() => setUrlLeft(true)} onChange={(event) => setUrl(event.target.value)} />
          <small id={`${id}-url`} className={urlBad ? "is-failed" : undefined}>{urlBad ? errorWord("custom_invalid_url") : t("commodore.plugins.custom.urlHint")}</small>
        </label>
        <div className="commodore-mcp-field">
          <label htmlFor={`${id}-token`}>{t("commodore.plugins.custom.token")}</label>
          <div className={tokenSaved ? "commodore-mcp-value is-single" : undefined}>
            <input id={`${id}-token`} className="commodore-plugins-field" type="password" value={token} placeholder={tokenSaved ? t("commodore.plugins.custom.savedValue") : ""} maxLength={MAX_PLUGIN_KEY_LENGTH} autoComplete="new-password" spellCheck={false} disabled={busy} onChange={(event) => setToken(event.target.value)} />
            {tokenSaved ? <button type="button" className="commodore-plugins-text is-danger" disabled={busy} onClick={() => { setTokenSaved(false); setToken(""); }}>{t("commodore.plugins.custom.drop")}</button> : null}
          </div>
          <small>{t("commodore.plugins.custom.tokenHint")}</small>
        </div>
        <ValueRows t={t} kind="header" rows={headers} busy={busy} onChange={setHeaders} />
      </> : <>
        <label className="commodore-mcp-field"><span>{t("commodore.plugins.custom.command")}</span>
          <input className="commodore-plugins-field" value={command} placeholder={COMMAND_EXAMPLE} maxLength={MAX_CUSTOM_MCP_COMMAND} autoComplete="off" autoCapitalize="off" spellCheck={false} disabled={busy}
            aria-describedby={`${id}-command`} onChange={(event) => setCommand(event.target.value)} />
          <small id={`${id}-command`}>{t("commodore.plugins.custom.commandHint")}</small>
        </label>
        <ValueRows t={t} kind="env" rows={env} busy={busy} onChange={setEnv} />
      </>}
      <p className="commodore-stage-session-note">{t("commodore.plugins.custom.valuesNote")}</p>
      {state.phase === "failed" ? <p className="commodore-plugin-detail-status is-failed" role="alert">{errorWord(state.code)}</p> : null}
      {state.phase === "trust" ? (
        <div className="commodore-palette-trust" role="group" aria-label={t("commodore.plugins.custom.trustTitle")}
          onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); setState({ phase: "idle" }); } }}>
          <p><strong>{t("commodore.plugins.custom.trustTitle")}</strong> {t("commodore.plugins.custom.trustBody")}</p>
          <ul><li><code>{command.trim()}</code></li></ul>
          <div className="commodore-palette-trust-actions">
            <button type="button" className="fc-btn fc-btn--secondary" onClick={() => setState({ phase: "idle" })}>{t("commodore.plugins.trust.cancel")}</button>
            <button {...commandTrust} ref={trust} type="button" className="fc-btn fc-btn--primary" onClick={() => save(true)}>{t("commodore.plugins.custom.trustConfirm")}</button>
          </div>
        </div>
      ) : (
        <div className="commodore-mcp-actions">
          <button type="button" className="fc-btn fc-btn--secondary" disabled={busy} onClick={onCancel}>{t("commodore.plugins.removeCancel")}</button>
          <button type="submit" className="fc-btn fc-btn--primary" disabled={!ready || busy}>{t(state.phase === "saving" ? "commodore.plugins.custom.saving" : entry ? "commodore.plugins.key.save" : "commodore.plugins.custom.add")}</button>
        </div>
      )}
    </form>
  );
}

export type CustomMcpCheckState = { readonly state: "checking" } | CustomMcpCheck | { readonly state: "error"; readonly code: string };

/** 실제로 붙어 본 결과와 도구 이름. */
export function CustomMcpConnection({ t, check, errorWord, disabled, onCheck }: {
  readonly t: T;
  readonly check: CustomMcpCheckState | undefined;
  readonly errorWord: (code: string) => string;
  readonly disabled: boolean;
  readonly onCheck: () => void;
}): ReactNode {
  const checking = check?.state === "checking";
  return (
    <div className="commodore-mcp-check">
      <div className="commodore-mcp-check-line">
        {!check ? null : check.state === "checking" ? <span className="commodore-plugins-state is-syncing" role="status"><span className="commodore-market-spin" aria-hidden="true" />{t("commodore.plugins.custom.checking")}</span>
          : check.state === "connected" ? <span className="commodore-auth-pill is-done" role="status">{t("commodore.plugins.custom.connected", { n: check.tools.length })}</span>
            : check.state === "needs-auth" ? <span className="commodore-plugins-state is-warn" role="status">{t("commodore.plugins.auth.needed")}</span>
              : <span className="commodore-plugins-state is-failed" role="alert">{check.state === "error" ? errorWord(check.code) : t("commodore.plugins.custom.failed")}</span>}
        <button type="button" className="commodore-plugins-text" disabled={disabled || checking} onClick={onCheck}>{t("commodore.plugins.custom.check")}</button>
      </div>
      {check?.state === "connected" && check.tools.length ? <ul className="commodore-mcp-tools" aria-label={t("commodore.plugins.custom.tools")}>{check.tools.map((tool) => <li key={tool}><code>{tool}</code></li>)}</ul> : null}
    </div>
  );
}
