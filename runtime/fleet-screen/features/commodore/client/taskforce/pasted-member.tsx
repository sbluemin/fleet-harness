import { CONVERSATION_REFERENCE_MARK as MARK } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import { CommodoreAvatar } from "../commodore-avatar.js";
import { commodoreSectionLabel } from "../commodore-list.js";
import type { CommodoreReferenceValue } from "../commodore-reference-input.js";
import { taskforceT } from "./i18n.js";
import { readRoomCommodores } from "./room-members.js";

export interface PastedMember {
  readonly name: string;
  readonly selected: string | null;
  readonly plain: boolean;
}

function matchingMembers(name: string, members: readonly string[]): string[] {
  const roster = readRoomCommodores();
  return members.filter((id) => {
    const row = roster.find((row) => row.commodoreId === id);
    return row && commodoreSectionLabel(row, "") === name;
  });
}

function exactToken(text: string, name: string): number {
  const token = "@" + name;
  const at = text.indexOf(token);
  if (at < 0 || at !== text.lastIndexOf(token) || (at && !/\s/u.test(text[at - 1]!))) return -1;
  return /^(?:$|[\s,!?…。:;]|\.(?:\s|$))/u.test(text.slice(at + token.length)) ? at : -1;
}

// 이름 일부나 이메일, 여러 @가 섞인 문장은 수신자를 추측하지 않는다.
export function pastedMember(text: string, before: string, after: string, members: readonly string[]): (PastedMember & { readonly ids: readonly string[] }) | null {
  const at = text.indexOf("@");
  if (at < 0 || at !== text.lastIndexOf("@")) return null;
  const full = before + text + after;
  const names = readRoomCommodores().filter((row) => members.includes(row.commodoreId))
    .map((row) => commodoreSectionLabel(row, ""))
    .filter((name) => name && text.startsWith("@" + name, at) && exactToken(full, name) === before.length + at);
  const name = names.sort((a, b) => b.length - a.length)[0];
  if (!name) return null;
  const ids = matchingMembers(name, members);
  return { name, ids, plain: false, selected: ids.length === 1 ? ids[0]! : null };
}

export function hasPastedMember(value: CommodoreReferenceValue, paste: PastedMember) {
  return paste.selected
    ? exactToken(value.text, paste.name) === -1 && value.references.some((ref) => ref.kind === "commodore" && ref.id === paste.selected)
    : exactToken(value.text, paste.name) !== -1;
}

// 다른 멘션의 순서, 편집을 이어 간 본문과 첨부는 건드리지 않는다.
export function changePastedMember(value: CommodoreReferenceValue, paste: PastedMember, id: string | null): CommodoreReferenceValue {
  const { text, references } = value;
  const token = "@" + paste.name;
  if (id) {
    const at = exactToken(text, paste.name);
    if (at === -1) return value;
    const before = text.slice(0, at);
    const index = before.split(MARK).length - 1;
    return {
      text: before + MARK + text.slice(at + token.length),
      references: [...references.slice(0, index), { kind: "commodore", id, title: paste.name }, ...references.slice(index)],
    };
  }
  const index = references.findIndex((ref) => ref.kind === "commodore" && ref.id === paste.selected);
  if (index === -1) return value;
  let current = -1;
  return {
    text: text.replaceAll(MARK, () => ++current === index ? token : MARK),
    references: references.filter((_, i) => i !== index),
  };
}

export function memberCaption(id: string, name: string, members: readonly string[], language: string) {
  if (matchingMembers(name, members).length < 2) return name;
  const area = readRoomCommodores().find((row) => row.commodoreId === id)?.theaters[0]?.label;
  const position = taskforceT(language)("taskforce.memberPosition", { n: members.indexOf(id) + 1 });
  return [name, area === name ? null : area, position].filter(Boolean).join(" · ");
}

export function PastedMemberActions({ paste, members, language, hasRecipients, choose }: {
  readonly paste: PastedMember;
  readonly members: readonly string[];
  readonly language: string;
  readonly hasRecipients: boolean;
  readonly choose: (id: string | null) => void;
}) {
  const t = taskforceT(language);
  if (paste.selected) return <button type="button" className="taskforce-tray-action" onClick={() => choose(null)}>{t("taskforce.undoRecipient")}</button>;
  const matches = matchingMembers(paste.name, members);
  if (paste.plain) {
    if (matches.length === 0) return null;
    const only = matches.length === 1 ? matches[0]! : null;
    return <button type="button" className="taskforce-tray-action" onClick={() => choose(only)}>{t(only && !hasRecipients ? "taskforce.reselectOnly" : "taskforce.reselect", { name: paste.name })}</button>;
  }
  return <div className="taskforce-name-choices">
    {matches.map((id) => <button key={id} type="button" className="taskforce-tray-action" onClick={() => choose(id)}>
      <CommodoreAvatar commodoreId={id} state="idle" size={20} label="" decorative />
      {memberCaption(id, paste.name, members, language)}
    </button>)}
    <button type="button" className="taskforce-tray-action" onClick={() => choose(null)}>{t("taskforce.keepText")}</button>
  </div>;
}
