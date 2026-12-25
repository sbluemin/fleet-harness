import type { AgentChatReferenceHost } from "../../../shared/chat-renderer.js";
import { ObjectiveIcon } from "../../../../objectives/client/swarm-glyph.js";
import { ComposerRefIcon, InlineRefToken, RefEmoji, pluginRefTone } from "../../composer-primitives/inline-ref-icons.js";
import { MentionChip } from "../../composer-primitives/mention-chip.js";
import { composerT } from "../../composer-primitives/messages.js";
import { splitReferenceText, type ConversationReference } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import * as React from "react";

/**
 * 사람이 문면 속에 둔 참조를 그 자리의 토큰으로 — 플러그인 기록(SDK `ctx.chat.Conversation`)의 평문 말풍선만 쓴다.
 *
 * 무엇을 여는지와 어떤 표식을 다는지는 그 기록을 가진 플러그인이 `references` prop 으로 준다. 토큰은 문장 안에 서는 무장식 인라인
 * 표현이다. 플러그인·파일 참조는 16px 아이콘 + 이름으로, 목표·사령관 참조는 열기 가능한 멘션 토큰으로 그린다.
 */
export const ChatReferenceContext = React.createContext<AgentChatReferenceHost | null>(null);

export function ChatReferenceText({ text, references, language }: {
  readonly text: string;
  readonly references: readonly ConversationReference[] | undefined;
  /** 보는 사람의 언어 — 내장 도구 칩 이름을 이 언어로 부른다. */
  readonly language?: "en" | "ko" | undefined;
}) {
  const host = React.useContext(ChatReferenceContext);
  // 내장 도구 칩의 이름은 서버가 정본(영문)으로 기록한다 — 보는 사람의 언어로 다시 부른다(「@플릿 크롬」).
  const ct = composerT(language);
  const parts = splitReferenceText(text, references);
  return (
    <>
      {parts.map((part, index) => {
        if (typeof part === "string") return <React.Fragment key={index}>{part}</React.Fragment>;
        if (part.kind === "tab" || part.kind === "tool" || part.kind === "peerObjective") {
          const peer = part.kind === "peerObjective";
          const computer = part.kind === "tool" && part.id === "computer";
          const chrome = part.kind === "tool" && part.id === "chrome";
          const label = part.kind !== "tool" ? part.label
            : computer ? ct("composer.deck.computer")
              : chrome ? ct("composer.deck.chrome")
                : part.id === "browser" ? ct("composer.deck.browser") : part.label;
          return (
            <InlineRefToken
              key={index}
              objectiveId={peer ? part.id : undefined}
              label={label}
              title={label}
              tone={peer ? "amber" : computer ? "violet" : "blue"}
              objectiveIcon={peer && !host?.mark}
              icon={peer && host?.mark ? host.mark(part.id, part.commodoreId) : peer ? <ObjectiveIcon referenceId={part.id} /> : <ComposerRefIcon name={computer ? "desktop" : chrome ? "chrome" : "browser"} />}
            />
          );
        }
        if (part.kind === "plugin" || part.id.startsWith("plugin:")) {
          const pluginId = part.id.startsWith("plugin:") ? part.id.slice("plugin:".length) : part.id;
          return (
            <InlineRefToken
              key={index}
              label={part.label}
              tone={pluginRefTone(pluginId)}
              icon={host?.mark ? host.mark(part.id) : <ComposerRefIcon name="plugin" />}
              title={part.detail ?? part.label}
              ariaLabel={part.label}
            />
          );
        }
        if (part.kind === "file" || part.id.startsWith("file:")) {
          return (
            <InlineRefToken
              key={index}
              label={part.label}
              tone="emerald"
              icon={host?.mark ? host.mark(part.id) : <ComposerRefIcon name="folder" />}
              title={part.detail ?? part.label}
              ariaLabel={part.label}
            />
          );
        }
        const name = host?.describe?.(part) ?? part.label;
        const open = host?.open;
        return (
          <MentionChip
            objectiveId={!part.kind || part.kind === "objective" ? part.id : undefined}
            key={index}
            label={part.label}
            mark={part.emoji ? <RefEmoji emoji={part.emoji} /> : host?.mark ? host.mark(part.id) : undefined}
            ariaLabel={name}
            {...(open ? { onActivate: () => open(part.id) } : {})}
          />
        );
      })}
    </>
  );
}
