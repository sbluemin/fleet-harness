import { Group } from "three";
import type { RegionStageContext } from "../region-contract.js";
import { BARN, MILL, SILO } from "./farm-layout.js";
import { farmPart } from "./farm-model.js";

export const HUB_HEIGHT = 17;
export const HUB_OFFSET = 7.4;

type Elevation = (u: number, v: number) => number;

/** Both distances share outlines, colours and seats so the change of model stays quiet. */
export function farmBuildings(ctx: RegionStageContext, y: Elevation, far: boolean) {
  const root = new Group();
  const rotor = farmPart(ctx, "Sails", far);
  rotor.position.set(MILL.u, y(MILL.u, MILL.v) + HUB_HEIGHT, MILL.v + HUB_OFFSET);
  rotor.rotation.z = Math.PI / 4;
  root.add(rotor);
  for (const [name, { u, v }] of [["Mill", MILL], ["Barn", BARN], ["Silo", SILO]] as const) {
    const part = farmPart(ctx, name, far);
    part.position.set(u, y(u, v), v);
    root.add(part);
  }
  return { root, rotor };
}
