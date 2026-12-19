import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { Translate } from "@fleet-console/i18n";
import type {
  CliRuntimeActionKind,
  CliRuntimeId,
  CliRuntimeItemDto,
  CliRuntimeManualCommands,
} from "@fleet-console/protocol/features/models/shared/cli-runtimes";

import { useConsoleLocale } from "../../../core/client/src/i18n/index.js";
import { ProviderMark } from "../../commodore/client/commodore-routing-pool.js";
import {
  CLI_RUNTIME_PROGRESS_PHASES,
  isCliRuntimeInProgress,
  useCliRuntimesCommands,
  useCliRuntimesLive,
  useCliRuntimesState,
  type CliRuntimeClientErrorCode,
  type CliRuntimesStoreState,
} from "./cli-runtimes-store.js";
import { getModelsT, type ModelsMessageKey } from "./i18n.js";
import "./cli-runtimes.css";

type MT = Translate<ModelsMessageKey>;
type ProgressPhase = "starting" | "downloading" | "installing" | "verifying";
type CommandKey = keyof CliRuntimeManualCommands;

const RUNTIME_NAME: Readonly<Record<CliRuntimeId, string>> = {
  claude: "Claude Code",
  codex: "Codex CLI",
  antigravity: "Antigravity CLI",
};

const ROLE_KEY: Readonly<Record<CliRuntimeId, ModelsMessageKey>> = {
  claude: "runtimes.role.claude",
  codex: "runtimes.role.codex",
  antigravity: "runtimes.role.antigravity",
};

/** 완료 체크를 그린 뒤 평상 상태로 내려앉기까지. */
const SETTLE_MS = 1_800;
const COPIED_MS = 1_600;

export function cliRuntimeMatches(item: CliRuntimeItemDto, query: string): boolean {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const text = `${item.id} ${item.command} ${RUNTIME_NAME[item.id]}`.toLowerCase();
  return words.every((word) => text.includes(word));
}

/** 탭 머리 숫자(`installed/total`)와 도구줄 요약. 페이지가 열릴 때 비어 있으면 GET 한 번만 부른다. */
export function useCliRuntimesTabSummary(t: MT): { readonly count: string; readonly summary: string | null } {
  const { snapshot } = useCliRuntimesState();
  if (!snapshot) return { count: "–", summary: null };
  const installed = snapshot.runtimes.filter((item) => item.status !== "missing").length;
  const updates = snapshot.runtimes.filter((item) => item.status === "update_available" || item.status === "unsupported").length;
  return {
    count: `${installed}/${snapshot.runtimes.length}`,
    summary: t("runtimes.summary", { installed, total: snapshot.runtimes.length, updates }),
  };
}

/** 도구줄의 「다시 확인」 — GET `?refresh=1`만 부른다. */
export function CliRuntimesRecheck({ t }: { readonly t: MT }): ReactNode {
  const { loading } = useCliRuntimesState();
  const { recheck } = useCliRuntimesCommands();
  return (
    <button type="button" className={`cli-runtimes-recheck${loading ? " is-busy" : ""}`} disabled={loading} onClick={recheck} aria-busy={loading}>
      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9" /><path d="M12.5 1.8v2.7H9.8" /></svg>
      <span>{t(loading ? "runtimes.rechecking" : "runtimes.recheck")}</span>
    </button>
  );
}

/** 모델 페이지 「CLI 런타임」 탭 본문 — 공급자 연결과 이어지는 한 장의 표면. */
export function CliRuntimesPanel({ query = "" }: { readonly query?: string }): ReactNode {
  const locale = useConsoleLocale();
  const t = getModelsT(locale);
  const state = useCliRuntimesLive();
  const headId = useId();
  const { snapshot } = state;

  if (!snapshot) {
    return state.unavailable
      ? <p className="models-note" role="alert">{t("runtimes.unavailable")}</p>
      : <p className="models-note cli-runtimes-loading" role="status">{t("runtimes.loading")}</p>;
  }
  const rows = snapshot.runtimes.filter((item) => cliRuntimeMatches(item, query));
  const checked = new Date(snapshot.checkedAt).toLocaleTimeString(locale === "ko" ? "ko-KR" : "en-US", { hour: "2-digit", minute: "2-digit" });
  return (
    <section className="cli-runtimes" aria-labelledby={headId}>
      <header className="models-section-head">
        <h2 id={headId}>{t("runtimes.head")}</h2>
        <span className="cli-runtimes-checked">{t("runtimes.checkedAt", { time: checked })}</span>
      </header>
      <p className="cli-runtimes-note">{t("runtimes.note")}</p>
      {!snapshot.canManage && <p className="cli-runtimes-remote" role="note">{t("runtimes.remote")}</p>}
      {rows.length === 0 ? <p className="models-note">{t("runtimes.empty")}</p> : (
        <ul className="cli-runtimes-list" aria-label={t("runtimes.listAria")}>
          {rows.map((item) => <CliRuntimeRow key={item.id} t={t} item={item} canManage={snapshot.canManage} state={state} />)}
        </ul>
      )}
    </section>
  );
}

function progressPhase(item: CliRuntimeItemDto, pending: CliRuntimeActionKind | undefined): ProgressPhase | null {
  if (isCliRuntimeInProgress(item)) return item.action.phase as ProgressPhase;
  return pending ? "starting" : null;
}

/** 진행 → 끝으로 넘어간 순간만 잡아 체크를 그린다. 처음 그릴 때의 `done`은 조용히 안착한다. */
function useJustFinished(phase: ProgressPhase | null, failed: boolean): boolean {
  const wasRunning = useRef(phase !== null);
  const [finished, setFinished] = useState(false);
  useEffect(() => {
    const running = phase !== null;
    if (wasRunning.current && !running && !failed) setFinished(true);
    wasRunning.current = running;
  }, [phase, failed]);
  useEffect(() => {
    if (!finished) return;
    const timer = window.setTimeout(() => setFinished(false), SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [finished]);
  return finished && phase === null;
}

function versionLine(item: CliRuntimeItemDto, t: MT): ReactNode {
  const installed = item.installedVersion ? `v${item.installedVersion}` : null;
  const latest = item.latestVersion ? `v${item.latestVersion}` : null;
  if ((item.status === "update_available" || item.status === "unsupported") && installed && latest && latest !== installed) {
    return <><span>{installed}</span><span className="cli-runtime-arrow" aria-hidden="true">→</span><span className="cli-runtime-next">{latest}</span></>;
  }
  if (installed) return <span>{installed}</span>;
  if (item.latestVersion) return <span className="cli-runtime-next">{t("runtimes.latestAvailable", { version: item.latestVersion })}</span>;
  return <span aria-hidden="true">—</span>;
}

function commandsFor(item: CliRuntimeItemDto, kind: CliRuntimeActionKind | null): readonly CommandKey[] {
  const commands = item.manualCommands;
  if (!commands) return [];
  const keys: CommandKey[] = kind === "install" || (kind === null && item.status === "missing") ? ["install"] : ["update"];
  if (commands.altInstall) keys.push("altInstall");
  return keys;
}

function CliRuntimeRow({ t, item, canManage, state }: {
  readonly t: MT;
  readonly item: CliRuntimeItemDto;
  readonly canManage: boolean;
  readonly state: CliRuntimesStoreState;
}): ReactNode {
  const { run } = useCliRuntimesCommands();
  const name = RUNTIME_NAME[item.id];
  const pending = state.pending[item.id];
  const phase = progressPhase(item, pending);
  const requestError = state.requestErrors[item.id];
  const finished = useJustFinished(phase, Boolean(requestError) || item.action.phase === "error");
  const error: { readonly kind: CliRuntimeActionKind; readonly code: CliRuntimeClientErrorCode } | null = phase ? null
    : requestError ?? (item.action.phase === "error" ? { kind: item.action.kind, code: item.action.errorCode } : null);
  const [showCommands, setShowCommands] = useState(false);
  const commandsId = useId();
  const needsWork = item.status !== "installed";
  const manualKeys = commandsFor(item, null);
  const canToggle = !error && !phase && manualKeys.length > 0 && (needsWork || !canManage);
  useEffect(() => { if (!canToggle) setShowCommands(false); }, [canToggle]);

  const tone = error ? "error" : phase ? "busy" : item.status;
  const statusText = error ? t("runtimes.status.error")
    : item.status === "installed" && !item.latestVersion ? t("runtimes.status.installedUnknown")
    : t(`runtimes.status.${item.status}`);
  const step = phase ? CLI_RUNTIME_PROGRESS_PHASES.indexOf(phase) + 1 : 0;
  const phaseText = phase ? t(`runtimes.phase.${phase}`) : "";
  const actionKind: CliRuntimeActionKind | null = item.status === "missing" ? "install"
    : item.status === "update_available" || item.status === "unsupported" ? "update" : null;

  let action: ReactNode = null;
  if (phase) {
    action = <span className="cli-runtime-phase" aria-hidden="true">{t("runtimes.phaseStep", { step })}</span>;
  } else if (finished) {
    action = <span className="cli-runtime-latest is-fresh"><CheckMark draw />{t("runtimes.done")}</span>;
  } else if (!error && actionKind && canManage) {
    action = (
      <button type="button" className="models-add-button cli-runtime-run" aria-label={t(actionKind === "install" ? "runtimes.installAria" : "runtimes.updateAria", { name })}
        onClick={() => run(item.id, actionKind)}>
        {t(actionKind === "install" ? "runtimes.install" : "runtimes.update")}
      </button>
    );
  } else if (!error && item.status === "installed") {
    action = <span className="cli-runtime-latest"><CheckMark />{t(item.latestVersion ? "runtimes.latest" : "runtimes.status.installedUnknown")}</span>;
  }

  return (
    <li className={`cli-runtime-row is-${tone}`} data-runtime={item.id}>
      <div className="cli-runtime-main">
        <ProviderMark provider={item.id} />
        <div className="cli-runtime-ident">
          <div className="cli-runtime-title">
            <b>{name}</b>
            <code className="cli-runtime-command">{item.command}</code>
          </div>
          <p className="cli-runtime-role">
            {t(ROLE_KEY[item.id])}
            {item.id === "claude" && <span className="cli-runtime-role-sub">{t("runtimes.role.claudeSub")}</span>}
          </p>
        </div>
        <div className="cli-runtime-state">
          <span className="cli-runtime-version">{versionLine(item, t)}</span>
          <span className="cli-runtime-status" role="status">
            <span className="cli-runtime-dot" aria-hidden="true" />
            <span key={tone}>{phase ? phaseText : statusText}</span>
          </span>
        </div>
        <div className="cli-runtime-actions">
          {canToggle && (
            <button type="button" className="cli-runtime-toggle" aria-expanded={showCommands} aria-controls={commandsId}
              aria-label={t("runtimes.commandsAria", { name })} onClick={() => setShowCommands(!showCommands)}>
              <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 5l3 3-3 3" /><path d="M8 11h5" /></svg>
              <span>{t("runtimes.commands")}</span>
            </button>
          )}
          {action}
        </div>
      </div>
      {phase && (
        <div className="cli-runtime-track" role="progressbar" aria-label={t("runtimes.progressAria", { name, phase: phaseText })}
          aria-valuemin={0} aria-valuemax={4} aria-valuenow={step} aria-valuetext={phaseText}>
          <span className="cli-runtime-track-fill" style={{ inlineSize: `${(step / 4) * 100}%` }} />
          <span className="cli-runtime-track-flow" />
        </div>
      )}
      {error && (
        <div className="cli-runtime-fold is-open">
          <div className="cli-runtime-recover" role="alert">
            <div className="cli-runtime-recover-head">
              <div className="cli-runtime-recover-text">
                <b>{t(error.kind === "install" ? "runtimes.error.installTitle" : "runtimes.error.updateTitle")}</b>
                <span>{t(`runtimes.error.${error.code}`)}</span>
              </div>
              {canManage && error.code !== "local_only" && error.code !== "unsupported_platform" && error.code !== "forbidden" && (
                <button type="button" className="models-add-button cli-runtime-retry"
                  onClick={() => run(item.id, error.code === "missing" ? "install" : error.kind)}>
                  {t("runtimes.retry")}
                </button>
              )}
            </div>
            <CommandList t={t} commands={item.manualCommands} keys={commandsFor(item, error.code === "missing" ? "install" : error.kind)} />
          </div>
        </div>
      )}
      {canToggle && (
        <div id={commandsId} className={`cli-runtime-fold${showCommands ? " is-open" : ""}`} inert={!showCommands} aria-hidden={!showCommands}>
          <div className="cli-runtime-fold-inner">
            <CommandList t={t} commands={item.manualCommands} keys={manualKeys} />
          </div>
        </div>
      )}
    </li>
  );
}

function CommandList({ t, commands, keys }: { readonly t: MT; readonly commands: CliRuntimeManualCommands | null; readonly keys: readonly CommandKey[] }): ReactNode {
  if (!commands || keys.length === 0) return null;
  return (
    <ul className="cli-runtime-commands">
      {keys.map((key) => {
        const command = commands[key];
        return command ? <CommandLine key={key} t={t} label={t(`runtimes.command.${key}`)} command={command} /> : null;
      })}
    </ul>
  );
}

function CommandLine({ t, label, command }: { readonly t: MT; readonly label: string; readonly command: string }): ReactNode {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), COPIED_MS);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = () => {
    void navigator.clipboard?.writeText(command).then(() => setCopied(true), () => undefined);
  };
  return (
    <li className="cli-runtime-command-line">
      <span className="cli-runtime-command-label">{label}</span>
      <code className="cli-runtime-command-text">{command}</code>
      <button type="button" className={`cli-runtime-copy${copied ? " is-copied" : ""}`} aria-label={t("runtimes.copyAria", { label })} onClick={copy}>
        {copied ? <CheckMark draw /> : (
          <svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.6" /><path d="M10.5 3.2V3a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 3v5A1.5 1.5 0 0 0 4 9.5h.3" /></svg>
        )}
        <span aria-live="polite">{t(copied ? "runtimes.copied" : "runtimes.copy")}</span>
      </button>
    </li>
  );
}

function CheckMark({ draw = false }: { readonly draw?: boolean }): ReactNode {
  return (
    <svg className={`cli-runtime-check${draw ? " is-draw" : ""}`} viewBox="0 0 16 16" aria-hidden="true">
      <path pathLength={1} d="M3.5 8.4l3 3 6-6.4" />
    </svg>
  );
}
