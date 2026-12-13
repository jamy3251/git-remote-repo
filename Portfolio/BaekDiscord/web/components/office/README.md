# AI 사무실 (`/control/office`)

러너가 돌리는 AI 하나하나가 3D 사무실의 캐릭터가 됩니다. 실제 상태를 읽어서 움직입니다.

| 파일 | 하는 일 |
|---|---|
| `behavior.ts` | 러너 데이터 → 캐릭터가 할 일(순수 함수, `web/test/office.test.ts`) |
| `layout.ts` | 책상·화이트보드·회의 탁자·공용 탁자·문서 벽·사람 자리 위치, 자리 예약 |
| `nav.ts` | 길 찾기(격자 A*), 가구 충돌, 캐릭터끼리 겹치지 않게 밀어내기 |
| `sim.ts` | 데모·미연결일 때 도는 연습 장면 |
| `world.ts` | three.js 장면(동적 import라 관제 화면은 three.js를 받지 않음) |
| `characters.ts` | AI 종류별 모형·색 |

## 내 캐릭터 넣기

`web/public/office/characters/<종류>.glb`에 파일을 두면 그 종류의 AI가 그 모형을 씁니다. 없으면 기본 로봇(`/office/models/robot.glb`)에 종류 색을 입혀 씁니다.

종류 이름: `claude`, `codex`, `local`(로컬 모델), `web`(웹 AI), `shell`, `custom`(기타), `boss`(총괄 AI)

- 형식: glTF 바이너리(`.glb`) 하나, 텍스처는 파일 안에 넣기(embedded). 바깥 텍스처를 쓰면 `characters/` 아래 상대 경로로 둡니다.
- 크기: 아무래도 됩니다. 불러올 때 키 1.6m로 맞추되, 옆으로 넓은 모형은 가로·깊이가 0.95m를 넘지 않게 줄입니다. 뼈대가 있는 모형(Mixamo·Meshy FBX의 0.01 축척 포함)은 뼈를 적용한 모습으로 잽니다. 발이 원점(바닥 y=0)에, 앞이 +Z를 보게 만듭니다.
- 용량: 한 파일 2MB 이하 권장(폰 터널로도 받습니다).
- 색: 직접 만든 모형은 색을 덧칠하지 않습니다.
- 애니메이션 이름(기본 로봇과 같은 이름이면 그대로 씀). 앞 이름이 없으면 다음 이름, 다 없으면 서 있기만 합니다.

| 쓰는 때 | 이름(순서대로 찾음) |
|---|---|
| 서 있기 | `idle` |
| 걷기 | `walk`, `run` |
| 책상·회의 탁자에 앉기 | `sit` |
| 화이트보드에 쓰기 | `interact-right`, `interact` |
| 문서 내려놓기·붙이기 | `pick-up`, `interact-left` |
| 검토 의견 전하기 | `emote-no` |
| 끝내고 말하기 | `emote-yes` |

기본 로봇(Kenney Mini Characters, CC0)에 든 클립: `static, idle, walk, sprint, jump, fall, crouch, sit, drive, die, pick-up, emote-yes, emote-no, holding-*, attack-*, interact-right, interact-left, wheelchair-*`.

모형 출처와 라이선스: `web/public/office/models/CREDITS.txt`, 직접 넣은 캐릭터는 `web/public/office/characters/CREDITS.txt`.

FBX(Meshy·Mixamo)는 `blender -b --factory-startup -P tools/fbx-to-glb.py -- 입력.fbx web/public/office/characters/종류.glb 12000`으로 줄여 넣습니다(삼각형 수 상한, 텍스처 1024·JPEG, 이름에 walk가 든 동작은 walk로).
