import { fromAntigravityModelId, isAntigravityModelId, toAntigravityModelId } from "@fleet-console/ai-gateway/model-family";
import { z } from "zod";
import { canonicalModelId } from "../../ai-gateway/shared/models.js";
import type { RuntimeId } from "../../execution/shared/role-model.js";

export const objectiveModelSchema = z.string().trim().min(1).max(141).refine((id) => isAntigravityModelId(id) ? fromAntigravityModelId(id) !== undefined : id.length <= 128 && !isAntigravityModelId(canonicalModelId(id)));

// Effort IDs come from the selected model's catalog; keep their exact wire value.
export const objectiveEffortSchema = z.string().min(1);

/** 실행 레코드의 구형 runtime 태그는 모델이 공급자 원문임을 뜻한다. */
export const roleModelId = (value: string, runtime?: RuntimeId): string => runtime === "antigravity" ? toAntigravityModelId(value) : isAntigravityModelId(value) ? value : canonicalModelId(value);
