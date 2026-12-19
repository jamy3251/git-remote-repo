# 메신저 알림

러너가 세션의 진행을 내 메신저로 보냅니다. 관제 화면을 열어 두지 않아도 시작, 입력 대기, 완료를 알 수 있습니다.

## 언제 오나

| 일 | `NOTIFY_EVENTS` 이름 | 내용 |
|---|---|---|
| 세션 시작 | `start` | 이름, 폴더 이름, 프리셋, 목표 |
| 입력 대기, 슈퍼바이저 제안 | `wait` | 왜 멈췄는지, 제안한 답. 세션마다 1분에 한 번까지 |
| 세션 끝 | `done` | 완료/실패/중단, 걸린 시간, 바뀐 파일 수와 줄 수, 결과 |
| 교차검증 결과 | `review` | 통과, 수정 필요(P1 건수), 실패 |
| 진행 상황 요약 | `digest` | 실행 중인 세션마다 상태와 경과 시간. 실행 중인 세션이 없으면 보내지 않음 |
| 팀 브리핑 | `briefing` | 최근 24시간 인계 기록을 프로젝트별로: 누가 무엇을 했고 무엇이 남았는지. `NOTIFY_BRIEFING_AT` 시각에 하루 한 번 ([teamwork.md](teamwork.md)) |
| 터미널에서 직접 켠 대화가 멈춤 | `outside` | DevHub를 거치지 않고 켠 Claude Code가 3분 넘게 일하고 나서 멈췄을 때, 대화 이름과 마지막 말 |
| PM 제안 | `pm` | PM AI의 다음 작업 제안, 정할 것, 두 AI 의견 정리 ([pm.md](pm.md)) |

이름을 적지 않고 시작한 세션은 목표(없으면 지시)의 첫 줄을 이름으로 씁니다. "프롬프트 1회"처럼 한 번 실행하고 끝나는 세션은 답을 800자까지 그대로 넣고, 대화형 세션은 한 줄 요약을 넣습니다.

보내는 내용은 세션 이름, 상태, 파일 수, 그리고 요약이나 답입니다. 바뀐 파일의 내용(diff)은 넣지 않습니다. 다만 한 번 실행하는 세션의 답에 코드가 들어 있으면 그 부분은 같이 갑니다. API 키처럼 생긴 문자열은 가린 뒤 보냅니다.

## 아이콘 배지

메신저 설정이 없어도 앱 아이콘이 알려 줍니다(`web/lib/runner/icon-badge.ts`).

| 표시 | 뜻 | 사라지는 때 |
|---|---|---|
| 빨간 숫자 | 나를 기다리는 것: 입력 대기·오류 세션, 확인 안 한 알림, 우리 방에서 남이 한 말 | 답하거나, "확인함"을 누르거나, 방을 열면 |
| 빨간 점 | 안 보는 사이의 변화: 작업 끝, 관제 AI의 답, 친구가 들어옴 | 화면을 보면 |

브라우저 탭 아이콘과 제목, 설치한 웹 앱 아이콘, PC 앱의 작업 표시줄과 트레이에 같이 뜹니다. PC 앱은 숫자가 늘면 작업 표시줄 단추도 깜빡입니다. 친구가 여는 우리 방 탭도 안 보는 사이 온 말을 셉니다. 안드로이드 앱의 아이콘 배지는 알림을 따라가고, 앱을 열면 지워집니다.

## 설정

환경 변수를 넣고 러너를 다시 시작합니다. 채널은 여러 개를 같이 켤 수 있고, 한 채널이 실패해도 나머지는 갑니다.

| 변수 | 뜻 | 기본값 |
|---|---|---|
| `SUPERVISOR_NOTIFY_WEBHOOK` | 디스코드 웹훅 주소 | 없음 |
| `NOTIFY_TELEGRAM_TOKEN` | 텔레그램 봇 토큰 | 없음 |
| `NOTIFY_TELEGRAM_CHAT_ID` | 메시지를 받을 대화방 id | 없음 |
| `NOTIFY_KAKAO_REST_KEY` | 카카오 앱의 REST API 키 | 없음 |
| `NOTIFY_KAKAO_CLIENT_SECRET` | 카카오 앱에서 Client Secret을 켰을 때만 | 없음 |
| `NOTIFY_KAKAO_TOKEN_FILE` | 카카오 토큰 저장 위치 | `runner/.data/kakao.json` |
| `NOTIFY_DIGEST_MIN` | 진행 상황 요약 간격(분). 0이면 끔 | 30 |
| `NOTIFY_EVENTS` | 보낼 일을 쉼표로. 예: `wait,done` | 전부 |
| `NOTIFY_LINK_URL` | 카카오 메시지 버튼이 여는 주소 | `http://127.0.0.1:7331/control` |
| `NOTIFY_BRIEFING_AT` | 매일 팀 브리핑을 보낼 시각(예: `09:00`). 비우면 끔 | 없음 |
| `NOTIFY_HOOK_URL` | 서명한 JSON을 받을 주소(팀 메신저 봇, 다른 프로그램) | 없음 |
| `NOTIFY_HOOK_SECRET` | 서명 비밀값, 16자 이상. 없으면 웹훅을 켜지 않음 | 없음 |

확인은 관제 화면의 "메신저 알림" 줄에서 합니다. 켜진 채널과 보내는 일이 보이고, "시험 보내기"와 "진행 상황 보내기"를 누르면 채널별 결과가 바로 아래에 나옵니다. 채널을 켜고 끄는 것은 환경 변수로만 합니다.

터미널에서도 같은 일을 할 수 있습니다:

```
devhubctl notify status   # 켜진 채널, 보내는 일, 요약 간격
devhubctl notify test     # 채널마다 시험 메시지, 결과를 채널별로 출력
devhubctl notify now      # 지금 진행 상황을 바로 보내기
devhubctl notify briefing # 최근 24시간 인계 기록으로 팀 브리핑 보내기
```

## 텔레그램

1. 텔레그램에서 `@BotFather`에게 `/newbot`을 보내 봇을 만들고 토큰을 받습니다.
2. 만든 봇과의 대화방을 열고 아무 말이나 한 번 보냅니다. 봇은 먼저 말을 건 사람에게만 보낼 수 있습니다.
3. 브라우저에서 `https://api.telegram.org/bot<토큰>/getUpdates`를 열어 `chat.id` 값을 찾습니다.
4. `NOTIFY_TELEGRAM_TOKEN`, `NOTIFY_TELEGRAM_CHAT_ID`를 넣고 러너를 다시 시작합니다.

## 카카오톡 (나에게 보내기)

카카오톡 메시지 API의 "나에게 보내기"를 씁니다. 내 계정의 "나와의 채팅"으로 옵니다.

1. [카카오 개발자 콘솔](https://developers.kakao.com)에서 애플리케이션을 만듭니다.
2. 앱 키에서 REST API 키를 복사해 `NOTIFY_KAKAO_REST_KEY`에 넣습니다.
3. 카카오 로그인을 켜고 Redirect URI에 `http://localhost:7341/kakao/callback`을 등록합니다.
4. 동의항목에서 "카카오톡 메시지 전송"(`talk_message`)을 사용으로 바꿉니다.
5. 같은 환경 변수를 넣은 터미널에서 `devhubctl kakao login`을 실행하고, 출력된 주소를 브라우저에서 열어 동의합니다. 토큰이 `runner/.data/kakao.json`에 저장됩니다(git에 올라가지 않는 폴더).
6. 러너를 다시 시작하고 `devhubctl notify test`로 확인합니다.

알아 둘 것:

- 액세스 토큰은 러너가 알아서 갱신합니다. 리프레시 토큰까지 만료되면 알림 실패가 이벤트 로그에 남고, `devhubctl kakao login`을 다시 하면 됩니다.
- 텍스트 메시지는 200자에서 자릅니다. 진행 상황 요약처럼 긴 글은 뒤가 잘릴 수 있어, 세션이 많으면 텔레그램을 같이 쓰는 편이 낫습니다.
- "나와의 채팅"은 내가 나에게 보낸 메시지라 소리 알림이 오지 않을 수 있습니다. 자리를 비웠을 때 바로 알아야 하면 텔레그램이나 디스코드를 같이 켜 두세요.
- 포트 7341을 못 쓰면 `devhubctl kakao login --port <다른 포트>`로 바꾸고, 같은 주소를 Redirect URI에 등록합니다.

## 서명 웹훅 (다른 프로그램으로)

메신저 대신 다른 프로그램(팀 메신저 봇, 사내 도구)이 알림을 받아 처리하게 하려면 `NOTIFY_HOOK_URL`과 `NOTIFY_HOOK_SECRET`을 넣습니다. 보내는 일과 내용은 다른 채널과 같고, JSON으로 갑니다.

```
POST <NOTIFY_HOOK_URL>
content-type: application/json
x-devhub-event: done
x-devhub-delivery: 0b7c…(전달마다 하나, 다시 보내도 같음)
x-devhub-signature: t=1764400000,v1=<hex HMAC-SHA256(secret, "<t>.<본문>")>

{"source":"devhub","event":"done","delivery":"0b7c…","at":1764400000000,"text":"[DevHub] 완료: …","project":null}
```

- 서명 방식은 CaCaoTalk 웹훅(`X-CaCao-Signature`)과 같아서, 한쪽에 맞춰 쓴 검증 코드를 그대로 쓸 수 있습니다. 받는 쪽은 `t`가 5분보다 오래됐으면 거부하세요(재전송 공격). `runner/src/notify.ts`의 `verifyHook`이 예시입니다.
- `event`: `start`, `wait`, `done`, `review`, `digest`, `briefing`, `pm`, 시험은 `test`. PM 알림은 `project`에 프로젝트 이름이 들어갑니다.
- 2xx가 아니면 1분, 5분, 30분 뒤 같은 `delivery`로 다시 보내고, 그래도 안 되면 이벤트 로그에 "웹훅 전달 포기"를 남깁니다. 받는 쪽은 이미 처리한 `delivery`를 버리면 됩니다.
- CaCaoTalk 방에 카드로 넣는 입구(CaCaoTalk T18 "기록 입구")가 생기면 이 웹훅을 그대로 연결할 계획입니다. CaCaoTalk 방은 종단간 암호화라 바깥에서 방 내용을 읽는 연동은 없습니다.

## 실패했을 때

- `devhubctl notify test`가 채널별로 실패 이유를 보여 줍니다(`telegram 403`, `kakao 401` 등).
- 러너 이벤트 로그에 `알림 실패(채널): 이유`가 남습니다. 같은 실패는 1분에 한 줄까지만 적습니다.
- 알림이 실패해도 세션과 관제 화면은 그대로 동작합니다.
