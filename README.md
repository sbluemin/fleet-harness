# 더 월드 열 곳의 모델 개선 전후

사진은 왼쪽이 변경 전, 오른쪽이 변경 후입니다. 가상 사령관 18명과 맑은 낮을 설정하고 같은 구도에서 플릿 브라우저로 각각 1280×800 원본을 찍었습니다. 움직이는 인물과 환경 효과는 달라질 수 있습니다.

|번호|장면|제독 위치 → 시선|사진|
|--|--|--|--|
|01|[초원의 벚나무](01-pair.png)|(-28.18, -16.2) → (-30.38, -20.54)|[전](01-before.png) · [후](01-after.png)|
|02|[정자 뒤 단풍 숲](02-pair.png)|(373, -373) → (393, -393)|[전](02-before.png) · [후](02-after.png)|
|02|[길 가까이의 단풍 숲](02j-pair.png)|(440, -290) → (480, -315)|[전](02j-before.png) · [후](02j-after.png)|
|03|[신호 요새 화분과 덤불](03-pair.png)|(398, -90) → (409, -87)|[전](03-before.png) · [후](03-after.png)|
|04|[초원 수관](04-pair.png)|(112, 122) → (118, 132)|[전](04-before.png) · [후](04-after.png)|
|04|[유적의 숲과 탑](04b-pair.png)|(20, -330) → (0, -400)|[전](04b-before.png) · [후](04b-after.png)|
|05|[가문비와 가지 위의 눈](05j-pair.png)|(-243.6, -11.15) → (-250, -11.15)|[전](05j-before.png) · [후](05j-after.png)|
|05|[설산 들머리 바위](05h-pair.png)|(-267, -16.8) → (-268, -11)|[전](05h-before.png) · [후](05h-after.png)|
|06|[유적의 숲 덤불](06c-pair.png)|(-20, -372) → (-24.7, -372.6)|[전](06c-before.png) · [후](06c-after.png)|
|06|[가까운 잎과 고사리](06g-pair.png)|(-20, -372) → (-40, -390)|[전](06g-before.png) · [후](06g-after.png)|
|07|[풀잎과 들꽃, 꽃밭](07c-pair.png)|(92, -190) → (92, -182)|[전](07c-before.png) · [후](07c-after.png)|
|08|[초원 돌과 협곡 방향](08g-pair.png)|(-4, 232) → (0, 262)|[전](08g-before.png) · [후](08g-after.png)|
|08|[별빛 연못 둘레](08i-pair.png)|(9.2, 5.5) → (12.2, 3.2)|[전](08i-before.png) · [후](08i-after.png)|
|08|[농장 자갈](08h-pair.png)|(268, 268) → (298, 300)|[전](08h-before.png) · [후](08h-after.png)|
|09|[협곡 들머리 벽](09g-pair.png)|(0, 310) → (0, 380)|[전](09g-before.png) · [후](09g-after.png)|
|10|[온천 버섯 갓과 반점](10e-pair.png)|(-265, -268) → (-269, -274)|[전](10e-before.png) · [후](10e-after.png)|
|10|[초원 울타리](10f-pair.png)|(99, -178) → (102.8, -179.2)|[전](10f-before.png) · [후](10f-after.png)|

## 성능과 확인 범위

- 기본 세 장면은 수정 통합본에서 변경 전후를 두 번씩 번갈아 쟀습니다. 단위는 FPS이고 각 칸은 한 번의 전후입니다.

|장면|1회|2회|평균|
|---|---:|---:|---:|
|초원|66.58 → 80.48|117.60 → 119.20|92.09 → 99.84|
|유적의 숲|81.79 → 119.60|117.80 → 119.40|99.79 → 119.50|
|해군기지|89.39 → 117.59|113.80 → 114.00|101.59 → 115.79|

첫 통합본에서 초원과 유적의 숲 평균이 각각 14.60, 6.53 FPS 낮아 그림자를 그릴 때 불투명한 부분만 남기고 잎 그림 필터를 조정했습니다. 수정본의 전체 호출 중앙값은 초원에서 각각 242→241, 241→244회, 숲에서 134회, 기지에서 138회였습니다. 초원에서 늘어난 세 호출의 원인은 미확인입니다.

- 외곽 단풍 숲 평균 119.90 → 119.72 FPS, 차이 -0.18 FPS
- 외곽 단풍 숲 길가 평균 117.60 → 114.42 FPS, 차이 -3.18 FPS
- 외곽 단풍 숲 길가 보완 후 평균 119.69 → 119.79 FPS, 차이 +0.10 FPS
- 설산 들머리 평균 118.09 → 113.79 FPS, 차이 -4.30 FPS (그림자 조정 전)
- 설산 들머리 평균 96.20 → 96.72 FPS, 차이 +0.52 FPS (그림자 조정 후)

기기 부하 변동이 크고 화면이 약 120 FPS로 제한돼 성능 향상 여부는 미확인입니다. 각 표본은 해당 변경의 격리 빌드에서 측정했습니다. 여덟 건 병합 후 전체 성능과 다른 외곽 구간, 야간, 계절 장식의 접촉과 실제 보행은 미확인입니다. 경사면에서 자갈과 땅이 닿는지 미확인입니다. 외곽의 수관을 바로 밑에서 보면 단순한 부분이 남습니다. 설산의 두 사진은 동일한 삼각형을 다시 정렬하고 그림자를 줄이기 전의 모습입니다.

## canary 병합 기록

|변경|PR|필수 검사|검사한 커밋|병합 커밋|병합 시각 UTC|
|---|---|---|---|---|---|
|벚나무와 공용 잎 그림|[#4500](https://github.com/sbluemin/fleet-harness/pull/4500)|[통과](https://github.com/sbluemin/fleet-harness/actions/runs/53078883033/job/164363625118)|af0ee75189|f6681be383|2027-01-01T03:05:40Z|
|외곽 단풍 숲|[#4508](https://github.com/sbluemin/fleet-harness/pull/4508)|[통과](https://github.com/sbluemin/fleet-harness/actions/runs/53082109113/job/164374051553)|af671ef548|f98deb6ac1|2027-01-01T03:35:01Z|
|신호 요새, 바위와 협곡|[#4499](https://github.com/sbluemin/fleet-harness/pull/4499)|[통과](https://github.com/sbluemin/fleet-harness/actions/runs/53076698484/job/164356632938)|5e502a8c48|5b5a16b2d4|2027-01-01T02:45:20Z|
|초원과 유적 수관|[#4506](https://github.com/sbluemin/fleet-harness/pull/4506)|[통과](https://github.com/sbluemin/fleet-harness/actions/runs/53081250273/job/164371268504)|af907df211|3065177247|2027-01-01T03:26:30Z|
|설산 들머리|[#4510](https://github.com/sbluemin/fleet-harness/pull/4510)|[통과](https://github.com/sbluemin/fleet-harness/actions/runs/53082162003/job/164374225992)|72860c7ee3|3cb4da5665|2027-01-01T03:36:23Z|
|유적 덤불과 풀꽃|[#4509](https://github.com/sbluemin/fleet-harness/pull/4509)|[통과](https://github.com/sbluemin/fleet-harness/actions/runs/53080256035/job/164368071330)|5b7aef5c0e|e317b6e49d|2027-01-01T03:16:41Z|
|온천 버섯과 목장 울타리|[#4503](https://github.com/sbluemin/fleet-harness/pull/4503)|[통과](https://github.com/sbluemin/fleet-harness/actions/runs/53077336673/job/164358693540)|dd854d7806|1d80f712c1|2027-01-01T02:48:27Z|
|물가 돌, 농장 자갈, 협곡, 버섯과 울타리 후속|[#4505](https://github.com/sbluemin/fleet-harness/pull/4505)|[통과](https://github.com/sbluemin/fleet-harness/actions/runs/53079876686/job/164366828980)|4e951b3917|a66bf5e816|2027-01-01T03:13:03Z|
