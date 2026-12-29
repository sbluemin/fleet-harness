---
branch: refactor/unify-plugins-dir
---

### fleet-console
#### Changed
- Installed plugins and MCP logins now share one folder and stay as they are after the update. Going back to v1.388.0 hides them until you update again, which discards plugins and logins added there in the meantime. Starting v1.387.0 or earlier deletes them.
  ko: 설치한 플러그인과 MCP 로그인을 한 폴더에 모았고, 업데이트해도 그대로 쓸 수 있습니다. v1.388.0으로 되돌리면 다시 업데이트할 때까지 보이지 않고, 그사이 새로 설치하거나 로그인한 것은 다시 업데이트할 때 사라집니다. v1.387.0 이하를 켜면 지워집니다.
