# 에이전트 연결 — 외부 AI 에이전트가 DevHub를 손발로

개인 AI 에이전트(Pickle 같은 것), 다른 회사의 AI 비서, 자동화가 DevHub에 개발 일을 맡기고 결과를 받습니다. 관제 화면 **설정 → 밖의 AI가 DevHub를 쓰게 하기**에서 에이전트마다 키(`dha_…`)를 만듭니다. 키는 한 번만 보이고, 해시로만 저장되며, 하나씩 막을 수 있습니다. 에이전트 키로는 관리 API(세션 목록, 입력 등)가 열리지 않습니다.

밖의 에이전트는 원격 접속(터널) 주소로 들어옵니다.

## 세 가지 문

| 방식 | 주소 | 맞는 에이전트 |
|---|---|---|
| A2A | 카드 `/.well-known/agent-card.json`, JSON-RPC `POST /runner/a2a` (`message/send`, `tasks/get`, `tasks/cancel`) | A2A를 말하는 에이전트 |
| REST | `POST /runner/agent/ask {text, waitSeconds?, callbackUrl?}`, `GET /runner/agent/tasks/:id?waitSeconds=`, `GET /runner/agent/status`, 명세 `/runner/agent/openapi.json` | HTTP·웹훅·OpenAPI 도구를 붙일 수 있는 에이전트(GPT 액션 등) |
| MCP | 원격 접속의 MCP 주소 | MCP 클라이언트 |

## 흐름

1. 요청은 관제 AI(사람용과 따로인 대화)로 갑니다. 관제 AI는 상황을 보거나, 세션을 시작하거나, 진단합니다. 파괴적인 일은 하지 않고 확인이 필요하다고 답합니다.
2. 관제 AI가 세션을 시작했으면 작업은 그 세션들이 끝날 때까지 `working`이고, 끝나면 세션마다 결과(요약, 바뀐 파일 수)를 붙여 `completed`가 됩니다.
3. `callbackUrl`(https)을 주면 끝날 때 결과를 POST합니다. 헤더 `X-DevHub-Signature: t=<초>,v1=<hex>`, 값은 `HMAC-SHA256(sha256(키), "<t>.<본문>")`.

요청은 한 번에 하나씩 차례로 처리하고, 주소당 분당 12번까지입니다.
