import { readFleetCommodores } from "./commodore-list.js";
import { getViewedCommodoreId } from "../../../core/client/src/integration/viewed-theater.js";

/**
 * 전역 Theater 등록부 없이 Theater의 주인을 찾는다. 후보 사령관을 알면(보고 있는
 * 사령관·표면의 사령관) 그 목록에 있을 때만 인정하고, 모르면 가용 목록에 든
 * 사령관이 정확히 하나일 때만 돌려준다. 여럿이 나누는 폴더는 고르지 않는다.
 */
export function resolveTheaterOwner(theaterId: string, preferredCommodoreId: string | null = getViewedCommodoreId()): string | null {
  const commodores = readFleetCommodores();
  // 사령관 UUID 자체가 들어오면(사령관 세션 목록이 여는 목적지 등) 그 사령관이다.
  if (commodores.some((row) => row.commodoreId === theaterId)) return theaterId;
  if (preferredCommodoreId) {
    const preferred = commodores.find((row) => row.commodoreId === preferredCommodoreId);
    if (preferred?.theaters.some((theater) => theater.status === "available" && theater.theaterId === theaterId)) return preferredCommodoreId;
  }
  const owners = commodores.filter((row) => row.theaters.some((theater) => theater.status === "available" && theater.theaterId === theaterId));
  return owners.length === 1 ? owners[0]!.commodoreId : null;
}

export {
  isKnownTheater,
  theaterFolderName,
  theaterLabelOf,
  theaterLabelOrNull,
  theaterOwnerParam,
} from "./theater-labels.js";
