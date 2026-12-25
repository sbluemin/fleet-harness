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

/**
 * 아이콘 한 칸이 목표 표시인 자리 — Swarm이면 그 칸에 Swarm 표시, 아니면 과녁. 칸 크기는 `className`이나 부모가 정하고 둘 다 꽉 채워
 * 수행 방식이 늦게 와도 옆 글자가 밀리지 않는다. 모르는 동안은 과녁이다. `targetShown`이면 과녁은 이미 있으니 Swarm만 그린다.
 */
export function ObjectiveIcon({ referenceId, server, language, className, targetShown = false }: {
  readonly referenceId: string;
  readonly server?: ServerStore | null | undefined;
  readonly language?: ConsoleLocale | undefined;
  readonly className?: string | undefined;
  readonly targetShown?: boolean | undefined;
}) {
  const mode = useReferenceMode(referenceId, server);
  if (isSwarm(mode)) return language ? <Glyph language={language} className={className} fill /> : <LocalizedGlyph className={className} fill />;
  return targetShown ? null : <TargetSvg className={className} strokeWidth={1.45} />;
}

const GLYPH_STYLE = { display: "inline-flex", flex: "none", verticalAlign: "-0.16em", marginInlineEnd: "0.24em" } as const;

function TargetSvg({ size, className, strokeWidth }: { readonly size?: string; readonly className?: string | undefined; readonly strokeWidth: number }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={TARGET_GLYPH_PATH} />
    </svg>
  );
}

/** 보통 목표의 표시라 화면낭독기에는 따로 읽히지 않는다. 옆의 제목이 이미 목표를 말한다. */
function TargetGlyph() {
  return <span className="objectives-target-glyph" aria-hidden="true" style={GLYPH_STYLE}><TargetSvg size="1.12em" strokeWidth={1.35} /></span>;
}

interface GlyphShape {
  readonly className?: string | undefined;
  /** 제목 앞 글자 크기 대신 주어진 칸을 채운다. */
  readonly fill?: boolean;
}

function LocalizedGlyph(shape: GlyphShape) {
  return <Glyph language={useConsoleLocale()} {...shape} />;
}

function Glyph({ language, className, fill = false }: GlyphShape & { readonly language: ConsoleLocale }) {
  const label = getT(language)("objectives.swarm");
  const size = fill ? "100%" : "1.12em";
  return (
    <span className={className ? `objectives-swarm-glyph ${className}` : "objectives-swarm-glyph"} role="img" aria-label={label} title={label} style={fill ? undefined : GLYPH_STYLE}>
      <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" aria-hidden="true" style={fill ? { display: "block" } : undefined}>
        <path d="M10 1.5 14 8l-4-1.5L6 8zM5 10l3.6 6.5L5 15l-3.6 1.5zm10 0 3.6 6.5L15 15l-3.6 1.5z" />
      </svg>
    </span>
  );
}
