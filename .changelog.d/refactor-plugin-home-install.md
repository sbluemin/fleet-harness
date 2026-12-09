---
branch: refactor/plugin-home-install
---

### fleet-console
#### Changed
- Plugins installed from Fleet now go into your own Claude Code and agy setups, so every Commodore, Commander and member session and your terminal use the same plugins; per-Commodore and objective-session plugin choices are removed. Plugins Fleet installed before are moved over automatically on the next start, and removing a plugin in Fleet also removes it from your terminal tools. agy cannot install plugins whose marketplace entry declares their components (strict: false), so those load in Claude Code only. In agy, plugin MCP servers that need a key you saved in Fleet work in Fleet sessions only; agy in your terminal does not show them.
  ko: Fleet에서 설치한 플러그인이 이제 사람의 Claude Code와 agy 설정에 직접 설치되어, 모든 사령관·지휘관·구성원 세션과 터미널이 같은 플러그인을 씁니다. 사령관별 선택과 목표 세션 제외는 없어졌습니다. 이전에 Fleet에서 설치한 플러그인은 다음 시작 때 자동으로 옮겨지고, Fleet에서 플러그인을 지우면 터미널 도구에서도 함께 지워집니다. agy는 marketplace 항목이 구성 요소를 선언하는(strict: false) 플러그인을 설치하지 못해, 그런 플러그인은 Claude Code에서만 실립니다. agy에서 Fleet에 넣은 키가 필요한 플러그인 MCP는 Fleet 세션에서만 동작하고, 터미널 agy에는 보이지 않습니다.
