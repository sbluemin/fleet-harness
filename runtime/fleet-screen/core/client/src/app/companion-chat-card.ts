import { useState } from "react";
import type { AdmiralTalk } from "@fleet-console/protocol/features/workspace/shared/admiral-talk";

/** 퀵 입력에서 넓어진 채팅인가. 처음부터 채팅으로 열었으면 아니다. */
export function useWidened(form: AdmiralTalk["form"]): true | undefined {
  const [seen, setSeen] = useState({ form, widened: false });
  if (seen.form !== form) setSeen({ form, widened: seen.form === "quick" && form === "chat" });
  return seen.widened || undefined;
}
