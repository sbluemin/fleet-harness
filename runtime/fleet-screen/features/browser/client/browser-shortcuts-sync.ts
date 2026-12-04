import * as React from "react";
import type { CompanionPanelDescriptor } from "../../execution/shared/client-contract.js";

import { useOptionalScreenSlots } from "../../../core/client/src/runtime/screen-context.js";
import { useFeatureRegistry } from "../../../core/client/src/integration/feature-registry-context.js";
import {
  companionDefaultChord,
  companionShortcutCommandId,
  CORE_SHORTCUT_COMMANDS,
  parseChord,
  resolveShortcutChords,
  useShortcutOverrides,
} from "../../../core/client/src/integration/shortcut-bindings.js";
import { usableCompanionShortcuts } from "../../../core/client/src/integration/shortcuts.js";
import { usePageShortcutsSync } from "./browser-page-slot.js";

/**
 * 네이티브 페이지 뷰 단축키 중계 동기화(계약 6.4).
 *
 * 네이티브 뷰에 포커스가 있으면 Console 단축키가 화면 문서에 닿지 않으므로,
 * 현재 유효 조합(사용자 재배정 반영, `shortcut-bindings` 단일 출처)을
 * `slots.pages.setForwardedShortcuts(chords)`로 런타임에 전달한다.
 *
 * companion 토글도 선언된 전부를 푼다(설정 화면의 행과 같은 열거 — 코어 +
 * 플러그인 objectiveRecord kind). Objective 브라우저를 재배정해도 뷰 포커스 중
 * 중계가 따라간다.
 */

/** 페이지 입력을 빼앗지 않는 조합만 넘긴다 — Mod·Ctrl·Alt 중 하나를 쥐어야 한다(Shift만이면 글자 입력이다). */
function forwardableChord(chord: string): boolean {
  const parsed = parseChord(chord);
  if (!parsed) return false;
  return parsed.modifiers.has("Mod") || parsed.modifiers.has("Ctrl") || parsed.modifiers.has("Alt");
}

const EMPTY_CHORDS: readonly string[] = [];

export function useBrowserShortcutsSync(active: boolean): void {
  const overrides = useShortcutOverrides();
  const registry = useFeatureRegistry();
  const slots = useOptionalScreenSlots();
  const pages = active ? (slots?.pages ?? null) : null;
  const chords = React.useMemo<readonly string[]>(() => {
    if (pages === null) return EMPTY_CHORDS;
    const collected = new Set<string>();
    // 뷰에서 가로챈 키는 페이지가 받지 못한다. 그래서 어디서 눌러도 Console이 맡는 전역 명령만 넘긴다:
    // 지도 맥락 명령(objectiveRecords 묶음 — Shift+1은 「!」 입력이다)과 닫기 되돌리기(⌘Z — 페이지의 실행 취소)는 빼고,
    // 수식키(Mod·Ctrl·Alt) 없이 글자를 내는 조합도 뺀다.
    for (const command of CORE_SHORTCUT_COMMANDS) {
      if (command.group !== "console" || command.id === "console.undo-close") continue;
      for (const chord of resolveShortcutChords(command.id)) if (forwardableChord(chord)) collected.add(chord);
    }
    for (const kind of registry.objectiveRecordKinds) {
      for (const companion of usableCompanionShortcuts(kind.companions ?? []) as readonly CompanionPanelDescriptor[]) {
        if (!companion.shortcut) continue;
        const commandId = companionShortcutCommandId(kind.pluginId, companion.id);
        for (const chord of resolveShortcutChords(commandId, [companionDefaultChord(companion.shortcut.code)])) {
          if (forwardableChord(chord)) collected.add(chord);
        }
      }
    }
    return [...collected];
  }, [pages, overrides, registry.objectiveRecordKinds]);

  usePageShortcutsSync(pages, chords);
}
