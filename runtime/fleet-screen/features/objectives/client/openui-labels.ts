import { objectiveProgress } from "@fleet-console/protocol/features/objectives/shared/types";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function cleanLabel(value?: string | null): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && !UUID_RE.test(trimmed) ? trimmed : null;
}

export function commodoreHeading(
  ko: boolean,
  theaters: readonly { readonly label?: string | null | undefined }[],
  alias: string | null,
  fallback: string | null,
) {
  const labels = [...new Set(
    theaters.map((item) => cleanLabel(item?.label)).filter((label): label is string => label !== null),
  )];
  const defaultTitle = ko ? "사령관" : "Commodore";
  const title = alias ?? labels[0] ?? fallback ?? defaultTitle;
  const shown = alias ? labels : labels.filter((label) => label !== title);
  if (!shown.length) return { title, subtitle: title === defaultTitle ? "" : defaultTitle };
  const head = shown.slice(0, 2).join(" · ");
  const list = shown.length > 2 ? `${head} +${shown.length - 2}` : head;
  return { title, subtitle: alias ? list : `${defaultTitle} · ${list}` };
}

export function objectiveHeading(
  objective: Parameters<typeof objectiveProgress>[0] & { readonly title: string },
  ko: boolean,
) {
  const defaultTitle = ko ? "목표" : "Objective";
  const title = cleanLabel(objective.title) ?? defaultTitle;
  const { done, total } = objectiveProgress(objective);
  const countWord = objective.executionMode === "voyage" ? (ko ? "기준" : "criteria") : ko ? "임무" : "missions";
  const subtitle = total > 0
    ? (ko ? `목표 · ${countWord} ${done}/${total}` : `Objective · ${done}/${total} ${countWord}`)
    : (title === defaultTitle ? "" : defaultTitle);
  return { title, subtitle };
}
