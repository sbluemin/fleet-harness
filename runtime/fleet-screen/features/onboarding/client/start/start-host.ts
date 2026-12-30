import { useOptionalActiveServerStore, useOptionalScreenSlots } from "../../../../core/client/src/runtime/screen-context.js";

/** 창을 가진 앱이 이 컴퓨터의 Console을 보여 줄 때만 시작 온보딩이 시작하기 카드를 대신한다. */
export function useStartOnboardingHost(): boolean {
  const slots = useOptionalScreenSlots();
  const server = useOptionalActiveServerStore();
  return slots !== null && server !== null && slots.shell.window !== null && slots.connections.home?.id === server.id;
}
