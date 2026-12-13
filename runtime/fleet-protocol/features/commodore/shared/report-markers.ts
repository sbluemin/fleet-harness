import { MAX_SCOPE_ITEMS } from "./contracts/types.js";

/** 사령관 목표 보고 예약 표식 접두. */
export const REPORT_MARKER_PREFIX = "[[report:";

/** id(최대 128자)·구분자·양쪽 표식을 합친 단일 표식 상한. */
export const MAX_REPORT_MARKER_LENGTH = REPORT_MARKER_PREFIX.length + MAX_SCOPE_ITEMS * 130 + 2;

export type ReportMarkerEvent<R = string> =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "report"; readonly report: R | undefined };

export interface ReportMarkerParser<R = string> {
  push(delta: string): readonly ReportMarkerEvent<R>[];
  finish(steering?: boolean): readonly ReportMarkerEvent<R>[];
}

export interface ReportMarkerParserOptions<R = string> {
  /**
   * 독립행 `^[ \t]*[[report:<payload>]][ \t]*\r?\n`의 payload를 검증해 보고 대상으로 변환한다.
   * `undefined`를 돌려주면 블록을 분할하지 않고 표식만 제거한다.
   */
  readonly resolveReport?: (payload: string) => R | undefined;
}

const isHorizSpace = (ch: string): boolean => ch === " " || ch === "\t";

/**
 * 사령관 응답 스트림에서 내부 `[[report:...]]` 표식을 임의 청크 경계에 걸쳐 파싱·제거한다.
 *
 * - 마크다운 인라인 코드(`` `...` ``)와 펜스 코드 블록(```` ``` ```` / `~~~` 3자 이상) 내부의 표식은
 *   손상 없이 그대로 통과시킨다.
 * - 코드 바깥의 `[[report:...]]` 표식은 턴 종류·위치·청크 분할과 무관하게 항상 제거한다.
 * - `resolveReport`가 보고 대상을 반환하는 **독립행** 표식만 `report` 이벤트를 방출해 블록 경계를 연다.
 * - 인라인 표식(`[[report:id]] 그리고 ...`, 문장 중간 표식)과 미연결/잘린 표식은 본문과 문단 구분을
 *   보존한 채 표식만 제거한다.
 */
export function createReportMarkerParser<R = string>(
  options: ReportMarkerParserOptions<R> = {},
): ReportMarkerParser<R> {
  let mode: "normal" | "fence-open-check" | "fenced" | "inline-code" = "normal";

  // 펜스 코드 블록 추적
  let fenceChar: "`" | "~" = "`";
  let fenceLen = 0;
  let fenceAtLineStart = false;
  let fenceCloseSpaces = 0;
  let fenceCloseCount = 0;
  let fenceCloseInvalid = false;
  let fenceCloseAfterChars = false;
  let pendingFenceChars = "";

  // 인라인 코드 스팬 추적
  let inlineCodeTicks = 0;
  let inlineTickRun = 0;
  let inlineLineBlank = false;
  let inlineSawNewline = false;
  let inlinePendingBreak = "";
  let openTickRun = 0;

  // 일반 텍스트·줄 경계·공백 보류 추적
  let hasBody = false;
  let atLineStart = true;
  let lineIndent = "";
  let heldBreaks = "";
  let strippedAtEnd = false;
  let skipLeadingBlankLines = false;
  let skipExtraBlankLine = false;
  let pendingMidSpace = false;
  let lastEmittedChar = "";
  let escaped = false;

  // `[[report:...]]` 표식 추적
  let markerPhase: "none" | "prefix" | "inside" | "after-close" = "none";
  let markerBuf = "";
  let markerPayload = "";
  let markerAtLineStart = false;
  let markerIndent = "";
  let markerOversized = false;
  let markerSeenCloseBracket = false;
  let markerSeenCR = false;

  // 중도 steer(`input-started`)가 미완성 표식을 갈랐을 때 다음 블록 첫 줄의 잔여 `]]`만 안전 제거
  let interrupted = false;
  let interruptBuf = "";

  const resetBlockState = () => {
    mode = "normal";
    fenceLen = 0;
    fenceAtLineStart = false;
    fenceCloseSpaces = 0;
    fenceCloseCount = 0;
    fenceCloseInvalid = false;
    fenceCloseAfterChars = false;
    pendingFenceChars = "";
    inlineCodeTicks = 0;
    inlineTickRun = 0;
    inlineLineBlank = false;
    inlineSawNewline = false;
    inlinePendingBreak = "";
    openTickRun = 0;
    hasBody = false;
    atLineStart = true;
    lineIndent = "";
    heldBreaks = "";
    strippedAtEnd = false;
    skipLeadingBlankLines = false;
    skipExtraBlankLine = false;
    pendingMidSpace = false;
    lastEmittedChar = "";
    escaped = false;
    markerPhase = "none";
    markerBuf = "";
    markerPayload = "";
    markerAtLineStart = false;
    markerIndent = "";
    markerOversized = false;
    markerSeenCloseBracket = false;
    markerSeenCR = false;
  };

  let out: ReportMarkerEvent<R>[] = [];

  const emitText = (text: string) => {
    if (!text) return;
    const last = out.at(-1);
    if (last?.kind === "text") out[out.length - 1] = { kind: "text", text: last.text + text };
    else out.push({ kind: "text", text });
    hasBody = true;
    strippedAtEnd = false;
    skipLeadingBlankLines = false;
    skipExtraBlankLine = false;
    lastEmittedChar = text[text.length - 1]!;
  };

  const flushHeld = (includeIndent = true) => {
    if (heldBreaks) {
      if (hasBody) emitText(heldBreaks);
      heldBreaks = "";
    }
    if (includeIndent && lineIndent) {
      emitText(lineIndent);
      lineIndent = "";
    }
  };

  const flushPendingTicks = () => {
    if (openTickRun <= 0) return;
    inlineCodeTicks = openTickRun;
    openTickRun = 0;
    inlineTickRun = 0;
    inlineLineBlank = false;
    inlineSawNewline = false;
    mode = "inline-code";
  };

  const resetFenceCloseTrack = () => {
    fenceAtLineStart = true;
    fenceCloseSpaces = 0;
    fenceCloseCount = 0;
    fenceCloseInvalid = false;
    fenceCloseAfterChars = false;
  };

  const processChar = (ch: string): void => {
    // 1) 중도 steer 직후 미완성 표식 잔여부(`]]\n...` 또는 `]] ...`) 판정
    if (interrupted) {
      if (interruptBuf === "" && ch === "[") {
        // 새 `[[`로 시작하면 이전 잔여부가 아니라 새 표식(또는 링크)으로 일반 처리한다.
        interrupted = false;
      } else {
        interruptBuf += ch;
        const close = interruptBuf.indexOf("]]");
        if (close >= 0) {
          interrupted = false;
          const tail = interruptBuf.slice(close + 2);
          interruptBuf = "";
          // 잔여 `]]` 뒤는 독립행 종료 또는 인라인 시작과 동일하게 공백·개행을 정리한다.
          markerPhase = "after-close";
          markerAtLineStart = true;
          markerPayload = "";
          markerOversized = true;
          markerSeenCR = false;
          for (const restCh of tail) processChar(restCh);
          return;
        }
        if (ch === "\n" || interruptBuf.length > MAX_REPORT_MARKER_LENGTH) {
          // 닫힘 `]]` 없이 줄이 끝났으면 새 일반 본문이다 — 손상 없이 일반 파서로 되돌린다.
          interrupted = false;
          const replay = interruptBuf;
          interruptBuf = "";
          for (const replayCh of replay) processChar(replayCh);
          return;
        }
        return;
      }
    }

    // 2) 펜스 코드 블록 내부 — 모든 문자를 버퍼링 없이 즉시 방출하되 닫는 펜스 줄의 끝 개행은 다음 블록 분할 여부에 따라 보류한다.
    if (mode === "fenced") {
      if (ch === "\n") {
        if (!fenceCloseInvalid && fenceCloseCount >= fenceLen) {
          mode = "normal";
          atLineStart = true;
          lineIndent = "";
          heldBreaks += "\n";
          escaped = false;
        } else {
          emitText(ch);
          resetFenceCloseTrack();
        }
        return;
      }
      if (ch === "\r") {
        if (!fenceCloseInvalid && fenceCloseCount >= fenceLen) heldBreaks += "\r";
        else emitText(ch);
        return;
      }
      if (heldBreaks) { emitText(heldBreaks); heldBreaks = ""; }
      emitText(ch);
      if (!fenceAtLineStart || fenceCloseInvalid) return;
      if (fenceCloseCount === 0 && ch === " " && fenceCloseSpaces < 3) {
        fenceCloseSpaces += 1;
      } else if (!fenceCloseAfterChars && ch === fenceChar) {
        fenceCloseCount += 1;
      } else if (fenceCloseCount >= fenceLen && isHorizSpace(ch)) {
        fenceCloseAfterChars = true;
      } else {
        fenceCloseInvalid = true;
      }
      return;
    }

    // 3) 백틱 3+ 개로 열린 줄의 info string 확인 — `\n`까지 백틱이 없으면 펜스, 백틱이 나오면 인라인 코드 스팬
    if (mode === "fence-open-check") {
      if (ch === "`") {
        mode = "inline-code";
        inlineCodeTicks = fenceLen;
        inlineTickRun = 1;
        inlineLineBlank = false;
        inlineSawNewline = false;
        emitText(ch);
        return;
      }
      emitText(ch);
      if (ch === "\n") {
        mode = "fenced";
        resetFenceCloseTrack();
      }
      return;
    }

    // 4) 인라인 코드 스팬 내부 — 매칭 길이 백틱 런이 끝날 때까지 문자를 통과시키되 빈 줄 후보 개행만 잠깐 보류한다.
    if (mode === "inline-code") {
      if (ch === "`") {
        if (inlinePendingBreak) { emitText(inlinePendingBreak); inlinePendingBreak = ""; }
        inlineTickRun += 1;
        inlineLineBlank = false;
        inlineSawNewline = false;
        emitText(ch);
        return;
      }
      if (inlineTickRun === inlineCodeTicks) {
        // 직전 백틱 런으로 인라인 코드가 닫혔다 — 현재 문자는 일반 모드로 처리한다.
        mode = "normal";
        inlineCodeTicks = 0;
        inlineTickRun = 0;
        inlinePendingBreak = "";
        atLineStart = false;
        escaped = false;
        processChar(ch);
        return;
      }
      inlineTickRun = 0;
      if (ch === "\n") {
        if (inlineSawNewline && inlineLineBlank) {
          // 빈 줄(문단 경계)에서는 미닫힘 백틱이 다음 문단의 표식 차단을 무력화하지 못하게 초기화한다.
          mode = "normal";
          inlineCodeTicks = 0;
          inlineLineBlank = false;
          inlineSawNewline = false;
          atLineStart = true;
          lineIndent = "";
          heldBreaks = `${inlinePendingBreak}\n`;
          inlinePendingBreak = "";
          escaped = false;
          return;
        }
        inlineSawNewline = true;
        inlineLineBlank = true;
        inlinePendingBreak += "\n";
        return;
      }
      if (ch === "\r" || (inlineSawNewline && isHorizSpace(ch))) {
        inlinePendingBreak += ch;
        return;
      }
      if (inlinePendingBreak) { emitText(inlinePendingBreak); inlinePendingBreak = ""; }
      inlineLineBlank = false;
      inlineSawNewline = false;
      emitText(ch);
      return;
    }

    // 5) 일반 모드 — 먼저 진행 중인 표식 하위 상태 처리
    if (markerPhase === "prefix") {
      const next = markerBuf + ch;
      if (REPORT_MARKER_PREFIX.startsWith(next)) {
        markerBuf = next;
        if (markerBuf === REPORT_MARKER_PREFIX) {
          markerPhase = "inside";
          markerBuf = "";
          markerPayload = "";
          markerOversized = false;
          markerSeenCloseBracket = false;
        }
        return;
      }
      // `[[[report:...` 처럼 여는 대괄호가 겹치는 경우 앞 `[` 하나만 방출하고 `[[`를 유지한다.
      if (markerBuf === "[[" && ch === "[") {
        flushHeld(false);
        if (markerIndent) { emitText(markerIndent); markerIndent = ""; }
        emitText("[");
        atLineStart = false;
        markerAtLineStart = false;
        return;
      }
      // 표식 접두 불일치 — 보류했던 문단 경계·들여쓰기·접두를 즉시 방출하고 현재 문자를 재처리한다.
      const replayPrefix = markerBuf;
      const replayIndent = markerIndent;
      markerPhase = "none";
      markerBuf = "";
      markerIndent = "";
      markerAtLineStart = false;
      flushHeld(false);
      if (replayIndent) emitText(replayIndent);
      emitText(replayPrefix);
      atLineStart = false;
      escaped = false;
      processChar(ch);
      return;
    }

    if (markerPhase === "inside") {
      if (ch === "\n") {
        // 닫히지 않은 표식 — `[[report:...` 구간을 폐기하고 다음 줄부터 정상 재개한다.
        const wasLineStart = markerAtLineStart;
        markerPhase = "none";
        markerPayload = "";
        markerIndent = "";
        markerAtLineStart = false;
        markerOversized = false;
        markerSeenCloseBracket = false;
        if (wasLineStart) {
          strippedAtEnd = true;
          atLineStart = true;
          lineIndent = "";
          if (!hasBody) heldBreaks = "";
        } else {
          strippedAtEnd = true;
          processChar("\n");
        }
        return;
      }
      if (markerSeenCloseBracket && ch === "]") {
        markerSeenCloseBracket = false;
        if (markerAtLineStart) {
          markerPhase = "after-close";
          markerSeenCR = false;
        } else {
          // 문장 중간 인라인 표식 — 표식만 제거하고 앞 공백이 있었다면 뒤 중복 공백을 접는다.
          markerPhase = "none";
          markerPayload = "";
          markerOversized = false;
          if (lastEmittedChar === " " || lastEmittedChar === "\t") pendingMidSpace = true;
          strippedAtEnd = true;
        }
        return;
      }
      if (markerSeenCloseBracket) {
        markerSeenCloseBracket = false;
        if (!markerOversized) {
          if (REPORT_MARKER_PREFIX.length + markerPayload.length + 3 > MAX_REPORT_MARKER_LENGTH) {
            markerOversized = true;
            markerPayload = "";
          } else {
            markerPayload += "]";
          }
        }
      }
      if (ch === "]") {
        markerSeenCloseBracket = true;
        return;
      }
      if (ch === "\r") return;
      if (!markerOversized) {
        if (REPORT_MARKER_PREFIX.length + markerPayload.length + 3 > MAX_REPORT_MARKER_LENGTH) {
          markerOversized = true;
          markerPayload = "";
        } else {
          markerPayload += ch;
        }
      }
      return;
    }

    if (markerPhase === "after-close") {
      if (isHorizSpace(ch)) return;
      if (ch === "\r") {
        markerSeenCR = true;
        return;
      }
      if (ch === "\n") {
        const payload = markerPayload;
        const oversized = markerOversized;
        markerPhase = "none";
        markerPayload = "";
        markerIndent = "";
        markerAtLineStart = false;
        markerOversized = false;
        markerSeenCR = false;
        atLineStart = true;
        lineIndent = "";
        const resolved = !oversized ? options.resolveReport?.(payload) : undefined;
        if (resolved !== undefined) {
          // 유효한 독립행 보고 표식 — 보류한 후행 빈 줄을 폐기하고 새 보고 블록을 연다.
          heldBreaks = "";
          out.push({ kind: "report", report: resolved });
          hasBody = false;
          strippedAtEnd = false;
          skipLeadingBlankLines = true;
          skipExtraBlankLine = false;
          lastEmittedChar = "";
          escaped = false;
        } else {
          // 미연결 독립행 표식 — 블록을 분할하지 않고 선행 문단 구분만 보존한다.
          // 직전에 본문 없이 대기하던 보고 대상이 있었다면 잘못 이어붙지 않게 비운다.
          if (!hasBody) {
            heldBreaks = "";
            if (options.resolveReport) out.push({ kind: "report", report: undefined });
          } else if (heldBreaks.endsWith("\n\n")) {
            skipExtraBlankLine = true;
          }
          strippedAtEnd = true;
        }
        return;
      }
      // 행 시작 인라인 표식(`[[report:id]] 그리고 ...`) — 표식과 뒤 공백을 제거하고 본문을 이어간다.
      markerPhase = "none";
      markerPayload = "";
      markerIndent = "";
      markerAtLineStart = false;
      markerOversized = false;
      markerSeenCR = false;
      if (!hasBody) heldBreaks = "";
      atLineStart = true;
      lineIndent = "";
      strippedAtEnd = true;
      processChar(ch);
      return;
    }

    // 6) 줄 시작 펜스 후보(`` ` `` 또는 `~` 연속) 확정
    if (pendingFenceChars) {
      const expected = pendingFenceChars[0]!;
      if (ch === expected) {
        pendingFenceChars += ch;
        return;
      }
      const run = pendingFenceChars;
      pendingFenceChars = "";
      if (run.length >= 3) {
        flushHeld(true);
        emitText(run);
        fenceChar = expected as "`" | "~";
        fenceLen = run.length;
        atLineStart = false;
        if (expected === "~") {
          mode = "fenced";
          // 여는 틸드 펜스 줄의 info string 끝(`\n`)을 만난 뒤부터 닫는 펜스를 찾는다.
          fenceAtLineStart = false;
          fenceCloseInvalid = true;
          processChar(ch);
        } else {
          mode = "fence-open-check";
          processChar(ch);
        }
        return;
      }
      if (expected === "`") {
        // 1~2개 백틱은 펜스가 아니라 인라인 코드 스팬이다.
        flushHeld(true);
        emitText(run);
        atLineStart = false;
        inlineCodeTicks = run.length;
        inlineTickRun = 0;
        inlineLineBlank = false;
        inlineSawNewline = false;
        mode = "inline-code";
        processChar(ch);
        return;
      }
      // 1~2개 틸드는 일반 텍스트(`~`, `~~취소선~~`)다.
      flushHeld(true);
      emitText(run);
      atLineStart = false;
      processChar(ch);
      return;
    }

    // 7) 일반 텍스트 내 백틱 런 확정
    if (openTickRun > 0) {
      if (ch === "`") {
        openTickRun += 1;
        emitText(ch);
        return;
      }
      flushPendingTicks();
      processChar(ch);
      return;
    }

    // 8) 문장 중간 표식 제거 직후 중복 공백 접기
    if (pendingMidSpace) {
      if (isHorizSpace(ch)) return;
      pendingMidSpace = false;
    }

    // 9) 줄바꿈 및 줄 시작 들여쓰기 보류
    if (ch === "\r") {
      if (atLineStart && !hasBody && skipLeadingBlankLines) return;
      if (atLineStart && hasBody && skipExtraBlankLine) return;
      if (atLineStart && lineIndent) {
        if (hasBody) heldBreaks += lineIndent;
        lineIndent = "";
      }
      if (hasBody) heldBreaks += "\r";
      atLineStart = true;
      escaped = false;
      return;
    }
    if (ch === "\n") {
      if (atLineStart && !hasBody && skipLeadingBlankLines) {
        lineIndent = "";
        return;
      }
      if (atLineStart && hasBody && skipExtraBlankLine) {
        lineIndent = "";
        skipExtraBlankLine = false;
        return;
      }
      if (atLineStart && lineIndent) {
        // 빈 줄의 공백은 본문 뒤 보류 버퍼에 합친다.
        if (hasBody) heldBreaks += lineIndent;
        lineIndent = "";
      }
      if (hasBody) heldBreaks += "\n";
      atLineStart = true;
      escaped = false;
      return;
    }
    if (atLineStart && isHorizSpace(ch)) {
      lineIndent += ch;
      if (lineIndent.length > 64) {
        flushHeld(true);
        atLineStart = false;
      }
      return;
    }

    // 10) 줄 시작 펜스 후보 시작 (CommonMark: 0~3 공백 뒤 `` ` `` 또는 `~`)
    if (atLineStart && !escaped && (ch === "`" || ch === "~") && lineIndent.length <= 3 && !lineIndent.includes("\t")) {
      pendingFenceChars = ch;
      return;
    }

    // 11) 비이스케이프 백틱 -> 인라인 코드 시작
    if (ch === "`" && !escaped) {
      flushHeld(true);
      emitText(ch);
      atLineStart = false;
      openTickRun = 1;
      return;
    }

    // 12) `[[report:` 후보 시작
    if (ch === "[" && !escaped) {
      markerPhase = "prefix";
      markerBuf = "[";
      markerAtLineStart = atLineStart;
      markerIndent = atLineStart ? lineIndent : "";
      lineIndent = "";
      atLineStart = false;
      return;
    }

    // 13) 일반 문자
    flushHeld(true);
    emitText(ch);
    atLineStart = false;
    escaped = ch === "\\" ? !escaped : false;
  };

  return {
    push(delta) {
      if (!delta) return [];
      out = [];
      for (const ch of delta) processChar(ch);
      return out;
    },

    finish(steering = false) {
      out = [];
      // 중도 steer 직후 버퍼에 남은 일반 문장은 그대로 복구한다.
      if (interrupted && interruptBuf) {
        const replay = interruptBuf;
        interrupted = false;
        interruptBuf = "";
        for (const ch of replay) processChar(ch);
      }

      if (pendingFenceChars) {
        flushHeld(true);
        emitText(pendingFenceChars);
        pendingFenceChars = "";
      }
      if (inlinePendingBreak) {
        emitText(inlinePendingBreak);
        inlinePendingBreak = "";
      }

      let nextInterrupted = false;
      if (markerPhase === "prefix") {
        // 중도 steer 시 `[[...` 잔여부는 다음 입력과 이어질 수 있어 기억한다.
        if (steering && markerBuf.length >= 2) {
          nextInterrupted = true;
        } else if (markerBuf.length < 3) {
          // `[` 또는 `[[`로 끝나는 일반 문장은 보존한다.
          flushHeld(false);
          if (markerIndent) emitText(markerIndent);
          emitText(markerBuf);
        }
        // `[[r...` 같은 미완성 보고 표식 접두는 노출하지 않고 버린다.
      } else if (markerPhase === "inside") {
        // 닫히지 않은 `[[report:...`은 절대 노출하지 않는다.
        if (steering) nextInterrupted = true;
      } else if (markerPhase === "after-close") {
        // EOF에서 끝난 단독 표식(`[[report:...]]`)은 이미 제거됐으므로 그대로 닫는다.
      } else if (hasBody && !strippedAtEnd) {
        flushHeld(true);
      }

      const result = out;
      resetBlockState();
      interrupted = nextInterrupted;
      interruptBuf = "";
      return result;
    },
  };
}

/**
 * 저장된 기록·미리보기·화면 투영용 방어 정제기.
 * 인라인·펜스 코드 블록 밖의 `[[report:...]]` 표식을 제거하며 권한 없는 보고 연결은 만들지 않는다.
 */
export function stripCommodoreReportMarkers(text: string): string {
  if (!text.includes(REPORT_MARKER_PREFIX)) return text;
  const parser = createReportMarkerParser();
  let cleaned = "";
  for (const event of parser.push(text)) {
    if (event.kind === "text") cleaned += event.text;
  }
  for (const event of parser.finish(false)) {
    if (event.kind === "text") cleaned += event.text;
  }
  return cleaned;
}
