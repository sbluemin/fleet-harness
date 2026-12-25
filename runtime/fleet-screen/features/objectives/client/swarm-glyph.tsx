import type { ConsoleLocale } from "@fleet-console/i18n";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { useCallback, useSyncExternalStore } from "react";
import type { ExecutionMode } from "@fleet-console/protocol/features/objectives/shared/types";
import { useConsoleLocale } from "../../../core/client/src/i18n/index.js";
import { useOptionalActiveServerStore } from "../../../core/client/src/runtime/screen-context.js";
import { getT } from "./i18n/index.js";
import { TARGET_GLYPH_PATH } from "@fleet-console/markdown/target-glyph";
import { referenceModes } from "./reference-modes.js";

function isSwarm(mode: ExecutionMode | null | undefined) {
  return mode === "swarm";
}

export function swarmLabel(mode: ExecutionMode | null | undefined, language: ConsoleLocale) {
  return isSwarm(mode) ? getT(language)("objectives.swarm") : null;
}

/**
 * 목표 제목 앞 표시 — Swarm이면 Swarm 표시, 격상된 목표(solo·members)면 과녁. 수행 방식을 모르거나 없는 목표는 비워 둔다.
 * 바로 옆에 이미 과녁이 서 있는 자리는 `targetShown`으로 과녁만 생략한다.
 */
export function SwarmGlyph({ mode, referenceId, server, language, targetShown = false }: {
  readonly server?: ServerStore | null | undefined;
  readonly language?: ConsoleLocale | undefined;
  readonly mode?: ExecutionMode | undefined;
  readonly referenceId?: string | null | undefined;
  readonly targetShown?: boolean | undefined;
}) {
  if (referenceId && mode === undefined) return <ReferenceGlyph id={referenceId} server={server} language={language} targetShown={targetShown} />;
  if (isSwarm(mode)) return language ? <Glyph language={language} /> : <LocalizedGlyph />;
  return mode && !targetShown ? <TargetGlyph /> : null;
}

function ReferenceGlyph({ id, server: owner, language, targetShown }: { id: string; server: ServerStore | null | undefined; language: ConsoleLocale | undefined; targetShown: boolean }) {
  const mode = useReferenceMode(id, owner);
  return <SwarmGlyph mode={mode ?? undefined} language={language} targetShown={targetShown} />;
}

export function useReferenceMode(id?: string | null, owner?: ServerStore | null) {
  const active = useOptionalActiveServerStore();
  const server = owner === undefined ? active : owner;
  const modes = server && id ? referenceModes(server) : null;
  const subscribe = useCallback((notify: () => void) => modes?.subscribe(id!, notify) ?? (() => {}), [modes, id]);
  return useSyncExternalStore(subscribe, () => modes?.entries.get(id!)?.mode, () => undefined);
}

const GLYPH_STYLE = { display: "inline-flex", flex: "none", verticalAlign: "-0.16em", marginInlineEnd: "0.24em" } as const;

/** 보통 목표의 표시라 화면낭독기에는 따로 읽히지 않는다. 옆의 제목이 이미 목표를 말한다. */
function TargetGlyph() {
  return (
    <span className="objectives-target-glyph" aria-hidden="true" style={GLYPH_STYLE}>
      <svg width="1.12em" height="1.12em" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round">
        <path d={TARGET_GLYPH_PATH} />
      </svg>
    </span>
  );
}

function LocalizedGlyph() {
  return <Glyph language={useConsoleLocale()} />;
}

function Glyph({ language }: { language: ConsoleLocale }) {
  const label = getT(language)("objectives.swarm");
  return (
    <span className="objectives-swarm-glyph" role="img" aria-label={label} title={label} style={GLYPH_STYLE}>
      <svg width="1.12em" height="1.12em" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" aria-hidden="true">
        <path d="M10 1.5 14 8l-4-1.5L6 8zM5 10l3.6 6.5L5 15l-3.6 1.5zm10 0 3.6 6.5L15 15l-3.6 1.5z" />
      </svg>
    </span>
  );
}
