---
branch: feat/admiral-operations
---

### fleet-console
#### Added
- Plan an operation with Admiral (experimental) on a harbor stage: talk freely, see which Commodores are called and why, and hold to launch whenever you are ready. Later waves leave once the earlier ones finish.
  ko: 실험 기능인 제독과 군항 무대에서 작전을 함께 짤 수 있습니다. 자유롭게 이야기하며 어떤 사령관을 왜 부르는지 보고, 준비되면 언제든 길게 눌러 개시합니다. 앞 진이 끝나면 다음 진이 이어서 떠납니다.
- Give Admiral full command to delegate without asking, and recall an operation in one step.
  ko: 제독에게 전권을 위임하면 묻지 않고 일을 맡기며, 맡긴 작전은 한 번에 거둬들일 수 있습니다.
#### Changed
- Admiral now asks for your approval before delegating new work in ordinary chat, and calls its tasks operations.
  ko: 평소 대화에서 제독이 새 일을 맡기기 전에 먼저 승인을 청하고, 태스크를 작전이라 부릅니다.
#### Fixed
- Work that Admiral hands over again after a Commodore crash no longer runs twice.
  ko: 사령관이 비정상 종료한 뒤 제독이 다시 맡긴 일이 두 번 실행되지 않습니다.
