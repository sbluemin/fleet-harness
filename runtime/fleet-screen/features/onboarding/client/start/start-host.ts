import { useFleetLead } from "../../../../core/client/src/runtime/fleet.js";
import { useOptionalScreenSlots } from "../../../../core/client/src/runtime/screen-context.js";

/** 창을 가진 앱이 이 컴퓨터의 Console을 대표로 둔 함대를 보여 줄 때만 시작 온보딩이 시작하기 카드를 대신한다. */
export function useStartOnboardingHost(): boolean {
  const slots = useOptionalScreenSlots();
  const lead = useFleetLead();
  return slots !== null && lead !== null && slots.shell.window !== null && slots.connections.home?.id === lead.id;
}
