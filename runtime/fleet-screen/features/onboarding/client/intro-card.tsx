import type { ReactNode } from "react";

export interface IntroCardCopy {
  readonly eyebrow: string;
  readonly title: string;
  readonly bodyPre: string;
  readonly bodyEm1: string;
  readonly bodyMid: string;
  readonly bodyEm2: string;
  readonly bodyPost: string;
  readonly link: string;
}

export function IntroCard({ titleId, copy, children }: {
  readonly titleId: string;
  readonly copy: IntroCardCopy & { readonly badge?: string };
  readonly children: ReactNode;
}) {
  return (
    <>
      <div className="tfi-head">
        <span className="tfi-eyebrow">{copy.eyebrow}</span>
        {copy.badge !== undefined ? <span className="tfi-chip">{copy.badge}</span> : null}
      </div>
      <h2 id={titleId} className="tfi-title">{copy.title}</h2>
      {children}
      <p className="tfi-body">
        {copy.bodyPre}
        <strong>{copy.bodyEm1}</strong>
        {copy.bodyMid}
        <strong>{copy.bodyEm2}</strong>
        {copy.bodyPost}
      </p>
    </>
  );
}

export function IntroLink({ label, onClick }: {
  readonly label: string;
  readonly onClick: () => void;
}) {
  return (
    <button type="button" className="tfi-link" onClick={onClick}>
      {label} <span aria-hidden="true">→</span>
    </button>
  );
}
