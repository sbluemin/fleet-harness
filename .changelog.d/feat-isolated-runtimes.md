---
branch: feat/isolated-runtimes
---

### fleet-console
#### Added
- Sign in to multiple Claude and Codex accounts in Console and switch accounts without changing your terminal login. Sign in again in Console after upgrading.
  ko: 콘솔에서 Claude와 Codex 계정을 여러 개 등록하고 터미널 로그인에 영향을 주지 않고 전환할 수 있습니다. 업데이트 후 콘솔에서 다시 로그인하세요.
- Run Codex models directly in Codex CLI with your existing model selections. Install Codex CLI before using these models.
  ko: 기존에 선택한 Codex 모델을 Codex CLI로 직접 실행합니다. 이 모델을 사용하려면 Codex CLI를 설치하세요.
#### Changed
- Switching providers or accounts starts a fresh CLI conversation. The objective board and Fleet conversation history stay available.
  ko: 공급자나 계정을 바꾸면 새 CLI 대화를 시작합니다. 목표 보드와 Fleet 대화 기록은 계속 볼 수 있습니다.
#### Removed
- Removed AI Gateway and the Gemini API provider. Gemini models offered by Antigravity remain available.
  ko: AI Gateway와 Gemini API 공급자를 제거했습니다. Antigravity에서 제공하는 Gemini 모델은 계속 사용할 수 있습니다.

### fleet-cli
#### Breaking Changes
- Use `fleet models` instead of `fleet gateway` to list models. Manage accounts and model choices in Console.
  ko: 모델 목록은 `fleet gateway` 대신 `fleet models`로 확인하세요. 계정 관리와 모델 선택은 콘솔에서 합니다.
