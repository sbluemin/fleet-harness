---
branch: fix/agy-launch-catalog
---

### fleet-console
#### Fixed
- Antigravity models such as Neon can now launch Commanders and appear in the model list when only `agy` is installed, without requiring the Claude Code CLI, while unavailable runtimes report their own missing CLI.
  ko: Claude Code CLI 없이 `agy`만 설치된 환경에서도 Neon 등 Antigravity 모델이 실행 목록에 나타나고 지휘관을 실행할 수 있으며, 미설치 런타임 모델은 해당 CLI 안내와 함께 거절됩니다.
