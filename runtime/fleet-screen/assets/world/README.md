# The World 전용 모델과 그림

더 월드 장면에서만 쓰는 파일입니다. 배포한 앱에는 들어가지 않고, 월드에 들어갈 때 이 컴퓨터의 콘솔이 월드 릴리스(`world-vN`)에서 `<콘솔 데이터>/the-world/assets/`로 내려받습니다. 의상·소품은 `../character/`, 메뉴에 뜨는 작은 그림은 `../icons/`에 두며 둘은 앱에 들어갑니다.

- 코드에서는 `worldAsset("regions/maple/flora.glb.gz")`나 `worldAssets("landmarks/")`로 주소를 얻습니다(`features/the-world/client/world-assets.ts`). `new URL(…, import.meta.url)`이나 `import.meta.glob`으로 묶으면 앱에 들어갑니다.
- 이름은 소문자로 쓰고 `.glb`, `.glb.gz`, `.webp`, `.jpg`만 둡니다. 코드가 직접 읽는 모양 데이터(`.json`)는 쓰는 코드 옆에 둡니다.
- 개발 실행에서는 내려받지 않고 이 폴더의 파일을 바로 읽습니다.
- 다음 main 릴리스가 바뀐 파일만 새 월드 릴리스로 올립니다(`scripts/world-release.mjs`).

| 폴더 | 내용 |
|---|---|
| `regions/` | 지역 모델과 표면 그림. 지역별 나무는 `regions/trees/` |
| `landmarks/` | 지역 상징물. 지역마다 한 파일 |
| `common/` | 여러 곳에 서는 건물·나무·소품. 파일 이름이 `world-asset-registry.ts`의 슬롯 이름 |
| `scene/` | 땅·지평선·하늘과 떠다니는 것 |
| `activities/` | 놀이별 모델 |
| `pickups/` | 줍는 것과 보급 상자 |

## `common/` 슬롯

| 파일명 | 대상 | 권장 높이(기준 스케일) | 선택 Empty 앵커 |
|---|---|---|---|
| `guild-hall.glb` | 본부 길드 회관 | 약 `4.8m` (폭 `5.4m`) | `smoke_anchor` (굴뚝 연기 위치) |
| `windmill.glb` | 풍차 시계탑 | 약 `5.4m` | `blade_pivot` 또는 `blades` (자동 회전) |
| `well.glb` | 중앙 광장 석조 우물 (`Part_Water`는 셰이더가 노드 원점과 크기를 읽으므로 그대로 둔다) | 약 `2.4m` | — |
| `signpost.glb` | 광장·갈림길 방향 이정표 (글자판은 코드가 두 화살표 판 앞뒤에 붙임) | `1.92m` | — |
| `bridge.glb` | 시냇물 아치 목교 | 길이 약 `10.5m`, 폭 `2.5m` | — |
| `pavilion.glb` | 동쪽 벚꽃 정원 파빌리온 | 약 `3.8m` (지름 `5.0m`) | — |
| `cottage.glb` | Objective 공방 오두막 | 약 `3.4m` | — |
| `tree-oak.glb` | 참나무 | 약 `3.0m` (스케일 배율 자동 적용) | — |
| `tree-pine.glb` | 소나무 | 약 `3.5m` (스케일 배율 자동 적용) | — |
| `tree-blossom.glb` | 벚나무 | 약 `3.0m` (스케일 배율 자동 적용) | — |
| `bush.glb` | 수풀/바위 클러스터 | 약 `0.9m` | — |
| `bench.glb` | 나무 벤치 (좌판 윗면 `0.38m`) | `0.71m` | — |
| `streetlamp.glb` | 가로등 | `3.05m` (기둥이 원점, 등은 `z 0.5m`) | — |
| `plaza-pergola.glb` | 중앙 광장 목조 등나무 파고라 (기둥 X ±1.21, Z ±0.64) | 약 `3.2m` (폭 `3.1m`) | — |
| `road-milestone.glb` | 이끼 낀 석조 길가 이정표 | `1.42m` | — |
| `village-signpost.glb` | 마을 입구 지붕 달린 푯말 (글자판은 `(0.01, 1.11, 0.132)`에 붙음) | `1.88m` | — |
| `lantern-arch.glb` | 업적 등불 아치의 주춧돌·기둥·횡보 (꽃·등불·눈은 `lantern-arch-prop.ts`) | `2.94m` (기둥 간격 `2.24m`) | — |
| `tree-birch.glb` | 자작나무 | 약 `3.3m` (스케일 배율 자동 적용) | — |
| `tree-cypress.glb` | 측백나무 | 약 `3.8m` (스케일 배율 자동 적용) | — |
| `mossy-boulder.glb` | 이끼·고사리 초원 바위 군집 | 약 `1.2m` | — |
| `wildflower-cluster.glb` | 크림·연보라·연노랑 들꽃 군락 | 약 `0.55m` | — |
| `tree-willow.glb` | 수변 수양버들 | 약 `3.5m` (스케일 배율 자동 적용) | — |
| `foothill-crag.glb` | 산기슭 층상 암반 | 약 `3.4m` (폭 `4.2m`) | — |
| `ruin-arch.glb` | 담쟁이가 덮인 고대 석조 아치 (기둥 중심 X ±1.23) | 약 `3.2m` (폭 `3.4m`) | — |
| `fallen-log.glb` | 이끼·버섯 쓰러진 고목 | 약 `0.8m` (길이 `2.76m`) | — |
| `fern-cluster.glb` | 숲속·바위 옆 양치·고사리 군락 | 약 `0.72m` (폭 `1.33m`) | — |
| `hay-bale.glb` | 외곽 목초지 건초 더미 묶음 | 약 `0.95m` (폭 `1.43m`) | — |
| `village-*.glb` (정문·푯말 제외) | 사령관 마을의 담·기둥·울타리·디딤돌·메달리온·화단·텃밭·소품 | 원본 크기와 원점을 그대로 사용 (`+Z`가 길이 또는 마을 안쪽) | — |
| `brook/brook-life.glb` | 오리·새·물고기·낚시 도구·얼음 구멍 | 부위마다 노드 하나, 원점은 관절, 색은 `COLOR_0` (`brook-life-models.ts`가 읽음) | — |

가로등·벤치·이정표·푯말·아치는 원본 크기와 원점을 그대로 씁니다. 나무는 `Wood`, 돌은 `Plaster`, 식물은 `Leaf`, 쇠는 `Metal` 재질 이름과 정점 색으로 칠합니다.

### 공용 아틀라스와 거리별 장식

- `road-milestone.glb`처럼 `material.extras.storybook`을 `true`로 두면 월드가 `scene/storybook.jpg`를 한 번 불러와 정점 색에 곱합니다. GLB에는 `COLOR_0`와 `TEXCOORD_0`를 넣고 이미지는 빼세요. 1024×1024 그림의 왼쪽 위를 기준으로 칸 가장자리에서 8px 이상 띄웁니다.
- 마을 벽체처럼 여러 재질을 한 묶음으로 그릴 때는 묶을 모든 면에 UV를 넣고 각 `primitive.extras.storybook`을 `true`로 둡니다. 합친 뒤에 그림 한 장을 연결합니다. 따로 그리는 `RoofTint` 지붕에는 `material.extras.storybook`을 쓰고, 코드에서 차양을 만드는 천막과 야간 발광창은 원래 셰이더를 유지합니다.
- 인스턴싱한 소품에서 먼 곳에도 보일 삼각형을 인덱스 버퍼 앞에 두고, 가까이에서만 보일 작은 장식을 뒤에 둡니다. `primitive.extras.farIndexCount`에는 앞부분의 인덱스 개수(삼각형 수 × 3)를 적습니다. 인덱스를 재정렬하는 최적화는 이 구분 전에 끝내세요. 같은 슬롯의 배치가 모두 34m 밖이면 앞부분만 그리고 하나라도 30m 안에 들어오면 전체를 그립니다.

## Blender 내보내기 규칙 (glTF 2.0 `.glb`)
1. **축 & 정면:** `+Y Up` (Blender glTF 기본 체크), 정면이 `+Z`를 향하도록 정렬합니다.
2. **피벗(바닥 정렬):** 로더가 모델 바운딩 박스의 최하단(`min.y`)을 자동으로 지면(`y = 0`)에 맞추며 X/Z 중심을 정렬합니다.
3. **머티리얼:** `Principled BSDF` 기반 PBR 텍스처(`Base Color`, `Roughness`, `Normal`, `Emission`)를 사용하세요. Blender 전용 절차적 셰이더 노드는 내보내기 전 이미지 텍스처로 **Bake** 해야 반영됩니다.
4. **애니메이션:** `.glb`에 포함된 키프레임 애니메이션은 로더의 `AnimationMixer`가 자동으로 반복 재생합니다.
5. **용량 팁:** 텍스처는 `512px ~ 1024px` WebP/PNG로 유지하면 60fps 및 빠른 콘솔 로딩을 유지할 수 있습니다.

### 꽃과 잎 사이에 틈을 내는 나무

`scene/sprays.webp`는 1024×1024 한 장입니다. 왼쪽 위는 벚꽃, 오른쪽 위는 활엽, 왼쪽 아래는 침엽이고 오른쪽 아래에는 기존 `storybook.jpg`가 들어 있습니다. 가지 그림은 아래에서 위로 자랍니다. 줄기와 불투명한 속잎의 기존 UV는 두 축 모두 절반으로 줄이고 0.5를 더합니다.

공용 나무는 `material.extras`에 `storybook`과 `sprays`를 함께 켜고 `meadow-tree-models.ts`의 `SPRAY_TREES`에도 넣습니다. 한 재질을 공유하는 수종은 같은 아틀라스를 써야 합니다. 가장자리에는 양면에서 같은 방향으로 빛을 받는 휜 면을 쓰고, 원경에는 불투명한 윤곽만 남깁니다.
