<p align="center">
  <img src=".github/logo.webp" width="96" alt="Fleet 로고" />
</p>

<h1 align="center">Fleet</h1>

<p align="center">
  <b>코딩은 AI 에이전트에게 맡기고, 결과는 증거로 확인하세요.</b>
</p>

<p align="center">
  <a href="https://github.com/sbluemin/fleet-harness/releases/latest"><img src="https://img.shields.io/github/v/release/sbluemin/fleet-harness?style=flat-square&color=c9a455&label=release" alt="최신 릴리스"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-5c9e92?style=flat-square" alt="MIT 라이선스"></a>
  <a href="https://sbluemin.github.io/fleet-harness/?lang=ko"><img src="https://img.shields.io/badge/site-sbluemin.github.io-2b2f38?style=flat-square" alt="프로젝트 사이트"></a>
</p>

<p align="center">
  <a href="README.md">English</a> · <b>한국어</b>
</p>

플릿(Fleet)은 내 컴퓨터에서 Claude Code, Codex, Antigravity 에이전트에게 일을 맡기는 앱입니다. 원하는 결과를 말하면 그 프로젝트를 맡은 에이전트에게 전달하고, 끝난 일을 화면 사진이나 테스트 결과와 함께 가져옵니다.

여러 프로젝트에서 코딩 에이전트를 쓰면서 세션을 하나하나 지켜보고 싶지 않은 사람에게 맞습니다. 내가 답할 질문과 확인할 결과는 **내 차례** 한곳에 모입니다.

<p align="center">
  <picture>
    <source media="(max-width: 640px)" srcset="docs/assets/hero-ko-phone.webp">
    <img src="docs/assets/hero-ko.webp" alt="플릿에서 검토를 기다리는 목표. 두 달성 기준에 모두 증거가 있고 완료 단추가 보인다." width="100%" />
  </picture>
</p>

## 일이 흘러가는 모습

**나 → 제독 → 사령관 → 지휘관 → 사령관의 검토 → 나**

**1. 제독에게 부탁합니다.** 원하는 결과와, 끝났다고 하기 전에 보고 싶은 것을 말하세요. 제독이 내 사령관 가운데 맡길 상대를 제안하고 승인을 기다립니다.

<p align="center">
  <picture>
    <source media="(max-width: 640px)" srcset="docs/assets/ask-ko-phone.webp">
    <img src="docs/assets/ask-ko.webp" alt="제독이 CSV 내려받기를 아틀라스에게 맡기자고 제안하고 승인하고 보내기 단추를 보여 준다" width="85%" />
  </picture>
</p>

**2. 지휘관이 일합니다.** 프로젝트를 맡은 사령관이 달성 기준을 정하고 지휘관에게 일을 시작시킵니다. 지휘관은 기준마다 증거를 붙입니다.

<p align="center">
  <picture>
    <source media="(max-width: 640px)" srcset="docs/assets/work-ko-phone.webp">
    <img src="docs/assets/work-ko.webp" alt="지휘관이 화면에 버튼을 넣었다고 보고한다. 달성 기준 두 개 중 하나에 증거가 있다." width="85%" />
  </picture>
</p>

**3. 결과를 확인합니다.** 사령관이 먼저 증거를 검토하고, 직접 목표를 완료할 수도 있습니다. 마지막 결정을 내가 하고 싶다면 부탁할 때 말하세요. 그러면 결과가 내 차례에서 기다리고, 내가 완료하거나 돌려보냅니다.

<p align="center">
  <picture>
    <source media="(max-width: 640px)" srcset="docs/assets/review-ko-phone.webp">
    <img src="docs/assets/review-ko.webp" alt="CSV로 내려받기 버튼이 들어간 주문 화면을 증거 보기에서 연 모습" width="85%" />
  </picture>
</p>

### 누가 무엇을 하나

- **제독**: 어떤 부탁이든 받아 맡길 상대를 제안하고 결과를 알려 줍니다.
- **사령관**: 프로젝트 같은 분야 하나를 계속 맡습니다. 폴더와 기억이 사령관마다 따로 있습니다. 사령관에게 바로 말해도 됩니다.
- **지휘관**: 사령관 아래에서 목표 하나를 맡아 일합니다. 다른 에이전트가 구성원으로 들어와 일을 나눌 수도 있습니다.

## 시작하기

Claude, Codex, Antigravity 중 하나의 계정이 필요합니다. 하나면 충분하고, Anthropic API 키도 쓸 수 있습니다.

> [!IMPORTANT]
> 에이전트는 내가 지정한 폴더에서 매번 묻지 않고 파일을 고치고 명령을 실행합니다. Git으로 관리하는 프로젝트부터 시작하세요.

### 데스크톱 앱

1. [최신 릴리스](https://github.com/sbluemin/fleet-harness/releases/latest)를 내려받으세요. Apple 칩 Mac은 `.dmg`, Windows x64는 `.exe`입니다. Intel Mac용 앱은 없습니다.
2. 앱을 설치하고 여세요. 앱 이름은 **Fleet Console**입니다. 처음 열 때 Node.js를 비롯해 필요한 것을 알아서 준비합니다.
3. 제독의 안내를 따르세요. AI를 하나 골라 로그인하고, 첫 사령관의 이름을 짓고, 첫 부탁을 보냅니다. 고른 AI의 명령줄 도구가 없으면 플릿이 설치합니다.
4. 플릿이 물으면 프로젝트 폴더를 고르세요. 복사본이 아니라 그 폴더에서 바로 일합니다.

<p align="center">
  <img src="docs/assets/start-ko.webp" alt="처음 실행했을 때 제독이 Claude, Codex, Antigravity 중 하나를 골라 달라고 묻는 화면" width="420" />
</p>

### 터미널과 브라우저

Linux를 쓰거나 브라우저가 편할 때 쓰세요. Node.js 20.19 이상과 쓸 AI의 명령줄 도구가 필요합니다. [Claude Code](https://code.claude.com/docs/en/setup), [Codex](https://developers.openai.com/codex/cli), [Antigravity](https://antigravity.google/docs) 중 하나를 먼저 설치하세요.

```bash
npm i -g https://github.com/sbluemin/fleet-harness/releases/latest/download/fleet-console.tgz
fleet console
```

1. `fleet console`이 출력한 주소를 여세요.
2. **모델 → 공급자 연결**에서 로그인하세요.
3. **+ → 새 사령관**을 누르세요. 대화 옆의 폴더 단추를 누르고 **작전 구역 추가**에서 프로젝트 폴더를 고른 다음, 첫 부탁을 보내세요.

### 첫 부탁

“내 프로젝트 살펴봐 줘”로 시작해 보세요. 무언가를 바꿀 때는 어떤 증거를 보고 싶은지도 말하세요.

> 고객이 주문 내역을 CSV 파일로 내려받을 수 있게 해 줘. 화면에 들어간 버튼이랑 테스트 결과를 보고 확정할게.

## 더 필요할 때

- [여러 목표를 한눈에 보기](docs/guide.ko.md#진행-상황-보기), [사령관 여럿과 계획 논의하기](docs/guide.ko.md#여러-사령관과-논의하기)
- [에이전트가 브라우저나 다른 앱을 쓰게 하기](docs/guide.ko.md#브라우저와-다른-앱)
- [SSH로 연결한 서버나 WSL에서 일하기](docs/guide.ko.md#다른-컴퓨터)
- [모델과 계정 고르기](docs/guide.ko.md#모델과-계정)

## 알아 둘 점

- **내 데이터.** 대화와 기억, 설정은 플릿을 실행하는 컴퓨터의 `~/.fleet`에 저장됩니다. 에이전트가 다루는 내용은 내가 고른 AI 공급자에게 전송됩니다.
- **네트워크.** [원격 접속](docs/guide.ko.md#다른-컴퓨터)을 켜기 전에는 같은 컴퓨터에서만 접속할 수 있습니다.
- **닫기와 종료.** 브라우저 탭이나 앱 창을 닫아도 에이전트는 계속 일합니다. 앱을 종료하거나 `fleet console stop`을 실행하면 멈춥니다.
- **업데이트.** 터미널로 설치했다면 `fleet update`를 실행하세요. 데스크톱 앱은 앱 안에서 업데이트를 안내합니다.

## 문서

- [사용 안내서](docs/guide.ko.md)
- [변경 기록](CHANGELOG.ko.md)
- [문제 알리기](https://github.com/sbluemin/fleet-harness/issues)
- 개발자용(영어): [콘솔](runtime/fleet-console/README.md) · [데스크톱](runtime/fleet-desktop/README.md) · [개발 참고서](docs/fleet-development-reference.md)

<sub>화면은 모두 예시 데이터로 찍었습니다.</sub>

## 라이선스

[MIT](LICENSE)
