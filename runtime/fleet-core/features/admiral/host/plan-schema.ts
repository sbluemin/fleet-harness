import { z } from "zod";
import type { AdmiralPlanShip } from "@fleet-console/protocol/features/admiral/shared/contracts";

/** 개시한 배. `deck`은 갑판에서 그 사령관과 오간 말로, 위임 글에만 싣는다. */
export type LaunchedShip = AdmiralPlanShip & { readonly deck?: string };

/** 입안과 개시한 작전의 다음 진이 함께 쓰는 배 한 척의 저장 모양. */
export const planShipsSchema = z.array(z.object({
  id: z.string().min(1), commodoreId: z.string().min(1).optional(), taskforceId: z.string().min(1).optional(), theaterId: z.string().min(1).optional(),
  goal: z.string().min(1), goalOpen: z.literal(true).optional(), how: z.enum(["hold", "drop"]).optional(), items: z.array(z.string()), personWords: z.string().optional(), constraints: z.string().optional(), why: z.string().min(1), wave: z.number().int().min(1), fallback: z.string().optional(), deck: z.string().optional(),
}).refine((ship) => !ship.commodoreId !== !ship.taskforceId));
