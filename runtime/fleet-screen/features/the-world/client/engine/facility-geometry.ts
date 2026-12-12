import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CylinderGeometry,
  ExtrudeGeometry,
  LatheGeometry,
  PlaneGeometry,
  RingGeometry,
  Shape,
  Vector2,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

/** 목선반·물레 단면. 회전축은 Y, 점 순서는 바닥 안쪽 → 바깥 → 위쪽. */
export function turnedProfile(segments: number, points: readonly [number, number][]): BufferGeometry {
  return new LatheGeometry(points.map(([r, y]) => new Vector2(r, y)), segments);
}

/** 같은 재료·수명·움직임을 가진 부품만 조립한다. 원본은 GPU에 올라가지 않는다. */
export function joinParts(parts: BufferGeometry[]): BufferGeometry {
  const merged = mergeGeometries(parts, false);
  if (!merged) throw new Error("Incompatible facility geometry");
  return merged;
}

/** 테두리와 중심 마루를 잇는 양각. 각 면의 독립 법선으로 금속의 절삭면을 살린다. */
export function chasedRelief(points: readonly [number, number][], depth: number): BufferGeometry {
  const vertices: number[] = [];
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i]!;
    const b = points[(i + 1) % points.length]!;
    vertices.push(0, 0, depth, a[0], a[1], 0, b[0], b[1], 0);
  }
  const geo = new BufferGeometry();
  geo.setAttribute("position", new BufferAttribute(new Float32Array(vertices), 3));
  geo.computeVertexNormals();
  return geo;
}

/** 정면과 뒷면 모두 정방향 UV. 문장과 약칭 아래의 천 끝에만 처짐을 준다. */
export function gateDrape(depth: number): BufferGeometry {
  const front = new PlaneGeometry(1, 1, 4, 2);
  const pos = front.getAttribute("position");
  for (let i = 0; i < pos.count; i += 1) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const fold = Math.abs(x) === 0.25 ? 0.015 : 0;
    if (y < 0) pos.setY(i, y + 0.132 * Math.abs(x));
    pos.setZ(i, (0.5 - y) * (0.011 + fold));
  }
  front.computeVertexNormals();
  return joinParts([front, front.clone().rotateY(Math.PI).translate(0, 0, -depth)]);
}

/** 표지판 양면의 글자 영역 바깥만 깎아낸다. */
export function directionBoard(width: number, direction: 1 | -1): BufferGeometry {
  const half = width * 0.5;
  const board = new Shape();
  board.moveTo(-half, -0.068);
  board.lineTo(-half + 0.032, -0.104);
  board.lineTo(half, -0.104);
  board.lineTo(half + 0.108, 0);
  board.lineTo(half, 0.104);
  board.lineTo(-half + 0.032, 0.104);
  board.lineTo(-half, 0.068);
  board.closePath();
  const geo = new ExtrudeGeometry(board, {
    depth: 0.042, bevelSize: 0.009, bevelThickness: 0.009, bevelSegments: 1,
  });
  geo.translate(0, 0, -0.021);
  if (direction < 0) geo.rotateY(Math.PI);
  return geo;
}

export function signPost(): BufferGeometry {
  // 표지판 관통 장부는 판 안으로 숨기고 뒷면 글자 앞에 기둥이 나오지 않게 한다.
  return joinParts([
    new CylinderGeometry(0.079, 0.099, 1.15, 8).translate(0, 0.555, 0),
    new CylinderGeometry(0.066, 0.071, 0.09, 8).translate(0, 1.36, 0.082),
    new CylinderGeometry(0.073, 0.071, 0.145, 8).translate(0, 1.664, 0.046),
  ]);
}

export function signHardware(): BufferGeometry {
  return joinParts([
    turnedProfile(8, [
      [0.072, 1.687], [0.092, 1.711], [0.092, 1.747], [0.045, 1.77],
      [0.077, 1.818], [0, 1.919],
    ]).translate(0, 0, 0.046),
    new CylinderGeometry(0.09, 0.093, 0.043, 8, 1, true).translate(0, 1.081, 0),
  ]);
}

/** 원탁·파고라 외곽 몰딩: 판재 지름에 맞춘 턱과 안쪽 장부. */
export function roundtableJoinery(): BufferGeometry {
  return joinParts([
    turnedProfile(16, [
      [0.83, 0.876], [0.91, 0.876], [0.956, 0.904], [0.956, 0.963],
      [0.924, 0.999], [0.848, 0.999], [0.83, 0.876],
    ]),
    turnedProfile(8, [
      [1.63, 2.66], [1.72, 2.594], [1.89, 2.594], [1.96, 2.64],
      [2.17, 2.64], [2.245, 2.7], [2.22, 2.755], [2.06, 2.755], [1.63, 2.66],
    ]),
  ]);
}

/** 지도의 여덟 방위와 기단 쇠붙이가 한 번에 그려진다. */
export function compassInlay(): BufferGeometry {
  const parts: BufferGeometry[] = [
    new RingGeometry(1.843, 1.881, 20).rotateX(-Math.PI / 2).translate(0, 0.255, 0),
    new RingGeometry(0.566, 0.589, 20).rotateX(-Math.PI / 2).translate(0, 1.022, 0),
    // 팔각 기와 비탈을 따라 꼭대기의 황동 마감과 처마 끝 띠를 두른다.
    turnedProfile(8, [[0.335, 3.742], [0.32, 3.77], [0.124, 3.936]]),
    turnedProfile(8, [[2.231, 2.68], [2.258, 2.697], [2.236, 2.733], [2.22, 2.737]]),
  ];
  for (let i = 0; i < 8; i += 1) {
    const spoke = new BufferGeometry();
    spoke.setAttribute("position", new BufferAttribute(new Float32Array([
      0, 0, 0.11, -0.072, 0, 0.264, 0, 0, i % 2 === 0 ? 0.55 : 0.414, 0.072, 0, 0.264,
    ]), 3));
    spoke.setAttribute("uv", new BufferAttribute(new Float32Array([0.5, 0, 0, 0.5, 0.5, 1, 1, 0.5]), 2));
    spoke.setIndex([0, 1, 2, 0, 2, 3]);
    spoke.computeVertexNormals();
    parts.push(spoke.rotateY(i * Math.PI / 4).translate(0, 1.023, 0));
  }
  return joinParts(parts);
}

/** 상하 물받이는 물 타일 가장자리까지 열고 중앙 축에서 각 사발을 받친다. */
export function fountainMasonry(): BufferGeometry {
  return joinParts([
    turnedProfile(16, [
      [1.04, -0.018], [1.06, 0.075], [0.986, 0.122], [0.986, 0.234],
      [1.051, 0.289], [1.036, 0.36], [0.927, 0.392], [0.802, 0.345], [0.802, 0.246],
    ]),
    turnedProfile(10, [
      [0.315, 0.242], [0.31, 0.378], [0.177, 0.484], [0.14, 0.87], [0.243, 0.953],
      [0.194, 0.992], [0.292, 1.052], [0.505, 1.142], [0.55, 1.258], [0.496, 1.32],
      [0.384, 1.297], [0.379, 1.203], [0, 1.203],
    ]),
  ]);
}

/** 봉투의 겹친 덮개는 봉인 아래로, 메모는 접힌 귀퉁이가 앞으로 솟는다. */
export function foldedPaper(envelope: boolean): BufferGeometry {
  const face = new Shape();
  const w = envelope ? 0.16 : 0.21;
  const h = envelope ? 0.105 : 0.24;
  const fold = envelope ? 0 : 0.127;
  face.moveTo(-w, -h);
  face.lineTo(w, -h);
  face.lineTo(w, h - fold);
  if (fold) face.lineTo(w - fold, h);
  face.lineTo(-w, h);
  face.closePath();
  const paper = new ExtrudeGeometry(face, { depth: 0.032, bevelEnabled: false });
  paper.translate(0, 0, -0.016);
  const flap = new BufferGeometry();
  flap.setAttribute("position", new BufferAttribute(new Float32Array(envelope ? [
    -w, h, 0.017, 0, -0.037, 0.037, w, h, 0.017,
  ] : [
    w - fold, h, 0.017, w - fold, h - fold, 0.078, w, h - fold, 0.017,
  ]), 3));
  flap.setAttribute("uv", new BufferAttribute(new Float32Array([0, 1, 0.5, 0, 1, 1]), 2));
  flap.computeVertexNormals();
  return joinParts([paper, flap]);
}

export function mailboxSignal(): BufferGeometry {
  const tab = new Shape();
  tab.moveTo(-0.005, 0.226);
  tab.lineTo(0.18, 0.226);
  tab.lineTo(0.142, 0.287);
  tab.lineTo(0.18, 0.35);
  tab.lineTo(-0.005, 0.35);
  tab.closePath();
  return joinParts([
    new BoxGeometry(0.032, 0.34, 0.032).translate(0, 0.17, 0).toNonIndexed(),
    new ExtrudeGeometry(tab, { depth: 0.037, bevelEnabled: false }).translate(0, 0, -0.0185).rotateY(-Math.PI / 2),
    new CylinderGeometry(0.042, 0.047, 0.086, 8).rotateZ(Math.PI / 2).toNonIndexed(),
  ]);
}
