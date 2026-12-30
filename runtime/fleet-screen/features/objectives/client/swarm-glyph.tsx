import type { ConsoleLocale } from "@fleet-console/i18n";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { useCallback, useSyncExternalStore } from "react";
import type { ExecutionMode } from "@fleet-console/protocol/features/objectives/shared/types";
import { useConsoleLocale } from "../../../core/client/src/i18n/index.js";
import { useMachine } from "../../../core/client/src/runtime/machine-scope.js";
import { getT } from "./i18n/index.js";
import { TARGET_GLYPH_PATH } from "@fleet-console/markdown/target-glyph";
import { referenceModes } from "./reference-modes.js";

/** 제목 앞 표시가 있는 방식 — Swarm과 항해. 옛 목표(solo·members)는 더 만들어지지 않으므로 표시하지 않는다. */
export function modeLabel(mode: ExecutionMode | null | undefined, language: ConsoleLocale) {
  return mode === "swarm" ? getT(language)("objectives.swarm") : mode === "voyage" ? getT(language)("objectives.voyage") : null;
}

/**
 * 목표 제목 앞 표시 — Swarm이면 Swarm 표시, 항해면 과녁. 옛 목표와 방식을 모르는 목표는 비워 둔다.
 * 바로 앞에 과녁이 이미 서 있는 자리는 `targetShown`으로 항해의 과녁만 생략하고, 옛 목표면 그 과녁을 가리는 빈 칸을 세운다.
 */
export function SwarmGlyph({ mode, referenceId, server, language, targetShown = false }: {
  readonly server?: ServerStore | null | undefined;
  readonly language?: ConsoleLocale | undefined;
  readonly mode?: ExecutionMode | undefined;
  readonly referenceId?: string | null | undefined;
  readonly targetShown?: boolean | undefined;
}) {
  if (referenceId && mode === undefined) return <ReferenceGlyph id={referenceId} server={server} language={language} targetShown={targetShown} />;
  if (mode !== "swarm" && (mode !== "voyage" || targetShown)) return null;
  return language ? <Glyph mode={mode} language={language} /> : <LocalizedGlyph mode={mode} />;
}

function ReferenceGlyph({ id, server: owner, language, targetShown }: { id: string; server: ServerStore | null | undefined; language: ConsoleLocale | undefined; targetShown: boolean }) {
  const mode = useReferenceMode(id, owner);
  return <SwarmGlyph mode={mode ?? undefined} language={language} targetShown={targetShown} />;
}

export function useReferenceMode(id?: string | null, owner?: ServerStore | null) {
  const machine = useMachine();
  const server = owner === undefined ? machine : owner;
  const modes = server && id ? referenceModes(server) : null;
  const subscribe = useCallback((notify: () => void) => modes?.subscribe(id!, notify) ?? (() => {}), [modes, id]);
  return useSyncExternalStore(subscribe, () => modes?.entries.get(id!)?.mode, () => undefined);
}

/**
 * 아이콘 한 칸이 목표 표시인 자리 — Swarm이면 Swarm 표시, 항해면 과녁이고 옛 목표는 칸을 비운다(빈 칸은 부모 스타일이 접는다).
 * 칸 크기는 `className`이나 부모가 정하고 꽉 채운다. 방식을 아직 모르는 동안은 같은 크기의 빈자리를 지켜 옆 글자가 밀리지 않게 한다.
 * `targetShown`이면 과녁은 이미 있다. Swarm은 그 자리를 바꾸고, 옛 목표는 과녁을 물리는 숨은 표식만 남긴다.
 */
export function ObjectiveIcon({ referenceId, server, language, className, targetShown = false }: {
  readonly referenceId: string;
  readonly server?: ServerStore | null | undefined;
  readonly language?: ConsoleLocale | undefined;
  readonly className?: string | undefined;
  readonly targetShown?: boolean | undefined;
}) {
  const mode = useReferenceMode(referenceId, server);
  if (mode === undefined || mode === "voyage" && targetShown) return targetShown ? null : <span className={className} aria-hidden="true" />;
  if (mode !== "swarm" && mode !== "voyage") return targetShown ? <span hidden /> : null;
  return language ? <Glyph mode={mode} language={language} className={className} fill /> : <LocalizedGlyph mode={mode} className={className} fill />;
}

export const SWARM_GLYPH_PATH = "M10 1.5 14 8l-4-1.5L6 8zM5 10l3.6 6.5L5 15l-3.6 1.5zm10 0 3.6 6.5L15 15l-3.6 1.5z";

const GLYPH_STYLE = { display: "inline-flex", flex: "none", verticalAlign: "-0.16em", marginInlineEnd: "0.24em" } as const;

interface GlyphShape {
  readonly mode: "swarm" | "voyage";
  readonly className?: string | undefined;
  /** 제목 앞 글자 크기 대신 주어진 칸을 채운다. */
  readonly fill?: boolean;
}

function LocalizedGlyph(shape: GlyphShape) {
  return <Glyph language={useConsoleLocale()} {...shape} />;
}

function Glyph({ mode, language, className, fill = false }: GlyphShape & { readonly language: ConsoleLocale }) {
  const label = modeLabel(mode, language)!;
  const size = fill ? "100%" : "1.12em";
  const base = mode === "swarm" ? "objectives-swarm-glyph" : "objectives-voyage-glyph";
  return (
    <span className={className ? `${base} ${className}` : base} role="img" aria-label={label} title={label} style={fill ? undefined : GLYPH_STYLE}>
      {mode === "swarm" ? (
        <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" aria-hidden="true" style={fill ? { display: "block" } : undefined}>
          <path d={SWARM_GLYPH_PATH} />
        </svg>
      ) : (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={fill ? 1.45 : 1.35} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={fill ? { display: "block" } : undefined}>
          <path d={TARGET_GLYPH_PATH} />
        </svg>
      )}
    </span>
  );
}
