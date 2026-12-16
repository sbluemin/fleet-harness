import { useConsoleLocale } from "../../../core/client/src/i18n/index.js";
import { requestModelsPage } from "../../commodore/client/commodore-conversation-nav.js";
import { launchProviderCaption, launchProviderGlyph } from "../../models/client/components/launch-provider-glyphs.js";
import type { FeatureCardContentProps, FeatureCardLinkProps } from "./feature-cards.js";

function useSignInCopy() {
  return useConsoleLocale() === "ko" ? {
    eyebrow: "새 기능",
    badge: "공급자 연결",
    title: "콘솔에서 다시 로그인해 주세요",
    reason: "이제 콘솔과 터미널의 로그인을 따로 관리해요.",
    path: "모델 › 공급자 연결",
    action: "에서 사용하는 공급자마다 한 번씩 다시 로그인해 주세요.",
    retained: "터미널 CLI 로그인과 Anthropic API 키는 그대로 유지돼요.",
    link: "공급자 연결 열기",
  } : {
    eyebrow: "New feature",
    badge: "Provider connections",
    title: "Sign in again in the Console",
    reason: "The Console now manages sign-ins separately from your terminal.",
    path: "Models › Provider connections",
    action: ": sign in again once for each provider you use.",
    retained: "Your terminal CLI sign-ins and Anthropic API key stay intact.",
    link: "Open provider connections",
  };
}

export function ProviderSignInCard({ titleId }: FeatureCardContentProps): React.JSX.Element {
  const copy = useSignInCopy();
  return (
    <>
      <div className="tfi-head">
        <span className="tfi-eyebrow">{copy.eyebrow}</span>
        <span className="tfi-chip">{copy.badge}</span>
      </div>
      <h2 id={titleId} className="tfi-title">{copy.title}</h2>
      <div className="tfi-stage" style={{ display: "flex", alignItems: "center", justifyContent: "space-evenly" }}>
        {(["claude", "codex", "antigravity"] as const).map((id) => (
          <span key={id} style={{ display: "grid", justifyItems: "center", gap: 12 }}>
            {launchProviderGlyph(id, { width: 52, height: 52 })}
            {launchProviderCaption(id)}
          </span>
        ))}
      </div>
      <p className="tfi-body">
        {copy.reason}<br />
        <strong>{copy.path}</strong>{copy.action}<br />
        {copy.retained}
      </p>
    </>
  );
}

export function ProviderSignInLink({ onLeave }: FeatureCardLinkProps): React.JSX.Element {
  const copy = useSignInCopy();
  function openProviders(): void {
    onLeave();
    requestModelsPage("providers");
  }
  return (
    <button type="button" className="tfi-link" onClick={openProviders}>
      {copy.link} <span aria-hidden="true">→</span>
    </button>
  );
}
