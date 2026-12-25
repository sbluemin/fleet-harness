import type { CommodoreWorldState } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import {
  isWorldVillageBiome,
  isWorldVillageEmblem,
  isWorldVillageLandmark,
  isWorldVillageSeat,
  sanitizeCommodoreDistrictNotes,
  sanitizeCommodoreDistrictStyles,
} from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import { isWorldAdmiralHat } from "@fleet-console/protocol/features/workspace/shared/avatars";

/** 손상되거나 잘못된 `world` 필드는 필드별로 안전 폴백해 기존 사령관 상태와 다른 정상 필드를 보존한다. 산타모자는 절대 허용하지 않는다. */
function sanitizeCommodoreWorld(raw: unknown): CommodoreWorldState | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const world = raw as Record<string, unknown>;
  const out: CommodoreWorldState = {};
  let hasAny = false;

  if (Object.hasOwn(world, "giftHat") && world.giftHat !== undefined) {
    if (world.giftHat === null || isWorldAdmiralHat(world.giftHat)) {
      out.giftHat = world.giftHat;
      hasAny = true;
    }
  }
  if (Object.hasOwn(world, "villageBiome") && world.villageBiome !== undefined) {
    if (world.villageBiome === null || isWorldVillageBiome(world.villageBiome)) {
      out.villageBiome = world.villageBiome;
      hasAny = true;
    }
  }
  if (Object.hasOwn(world, "villageLandmark") && world.villageLandmark !== undefined) {
    if (world.villageLandmark === null || isWorldVillageLandmark(world.villageLandmark)) {
      out.villageLandmark = world.villageLandmark;
      hasAny = true;
    }
  }
  if (Object.hasOwn(world, "villageEmblem") && world.villageEmblem !== undefined) {
    if (world.villageEmblem === null || isWorldVillageEmblem(world.villageEmblem)) {
      out.villageEmblem = world.villageEmblem;
      hasAny = true;
    }
  }
  if (Object.hasOwn(world, "districtStyle") && world.districtStyle !== undefined) {
    const sanitized = sanitizeCommodoreDistrictStyles(world.districtStyle);
    if (sanitized !== undefined) {
      out.districtStyle = sanitized;
      hasAny = true;
    }
  }
  if (Object.hasOwn(world, "districtNote") && world.districtNote !== undefined) {
    const sanitized = sanitizeCommodoreDistrictNotes(world.districtNote);
    if (sanitized !== undefined) {
      out.districtNote = sanitized;
      hasAny = true;
    }
  }
  if (isWorldVillageSeat(world.villageSeat)) {
    out.villageSeat = world.villageSeat;
    hasAny = true;
  }

  return hasAny ? out : undefined;
}

/** 옛 자동 운영·간격·종료 예약은 버린다. 옛 `directive` 키는 `description` 으로 접는다. 나머지는 각 reader의 strict 스키마가 검증한다. */
export function migrateCommodoreState(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  // 이관 D: 지휘관 라우팅(`commanderRouting`)은 판단기와 함께 사라졌다. 이관 E: 구형 `intel`·`sources`는 메모리로 이관 후 제거됐다. 선택 없음으로 읽는다(멱등).
  // 이관 F: 사령관별 도구 제한 해제(`unrestrictedTools`)는 옵션과 함께 사라졌다. 모든 사령관이 제한 도구로 연다(멱등).
  // 이관 G: 사령관별 `plugins`·`objectiveExcluded`는 전역 목록(`commodore-plugins/global.json`)으로 이관 후 제거됐다. 읽기 시 걷어낸다(멱등).
  const { autonomy: _autonomy, patrolMinutes: _patrol, stopAt: _stop, directive: _directive, description: _description, commanderRouting: _routing, intel: _intel, sources: _sources, unrestrictedTools: _unrestricted, autoMemoryEnabled: _autoMemory, plugins: _plugins, objectiveExcluded: _objectiveExcluded, routines, world: rawWorld, ...rest } = record;
  // 이관 C: 사람 요청 출처(`requestedBy`)는 보드 보관 권한과 함께 사라졌다. 옛 루틴에서 걷어낸다(멱등).
  const migratedRoutines = Array.isArray(routines) ? routines.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry) || !("requestedBy" in entry)) return entry;
    const { requestedBy: _drop, ...kept } = entry as Record<string, unknown>;
    return kept;
  }) : routines;
  const world = sanitizeCommodoreWorld(rawWorld);
  const state = {
    ...rest,
    ...(routines !== undefined ? { routines: migratedRoutines } : {}),
    ...(world !== undefined ? { world } : {}),
  };
  // 저장 이관 B: `directive` 만 있으면 `description` 으로 옮기고, 둘 다 있으면 `description` 을 지키고 `directive` 를 버린다.
  // 이미 접힌 값은 그대로다(멱등). 새 파일에는 `description` 만 남는다.
  if (_description !== undefined) return { ...state, description: _description };
  if (_directive !== undefined) return { ...state, description: _directive };
  return state;
}
