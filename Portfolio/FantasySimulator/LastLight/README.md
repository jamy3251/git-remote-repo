# LastLight: 관문 시제품 G0~G3

설계는 `../Emberstead/docs/20_open_world.md` 12장. 처음 화면에서 숫자로 고른다.

1. **부르기 (G0)** 어두운 길에서 아는 사람이 부른다. 진짜인지는 저녁 식탁에서 들은 이야기로만 알 수 있다. 사흘 밤.
2. **첫 불빛 (G1·G2·G3)** 사흘. 첫날 수레로 기둥 16개를 날라 800m 길에 세우고 켠다. 이튿날 기름은 세 병뿐이고, 꺼진 등 사이에 실종된 배달부의 물건을 걸친 빈것이 있다. 태우면 기름 아홉 병, 불러내면 사람 하나. 사흘째 아침에는 켜진 등 끝에 수레거미가 앉는다. 바퀴 여덟 개를 갈고리로 멈추다 보면 양쪽 어둠에서 짐꾼 둘의 방울이 울린다. 보란은 하나뿐이다. 저녁에 모든 결과를 본다.
3. **이어 하기** 첫 불빛은 이튿날 저녁 직전과 사흘째 아침에 저장된다.

사람 시험은 `docs/G0_playtest.md`, `docs/G1_playtest.md`, `docs/G3_playtest.md`. 회색 상자이고 그림은 임시다.

## 실행
```
python tools/ll.py setup     처음 한 번 (마네킹 복사, 음성 합성, 컴파일, 에셋)
python tools/ll.py play
python tools/ll.py package   Dist/ 에 실행 파일
```
Windows, UE 5.7, VS 2022, Python(numpy, scipy), ffmpeg 필요. 엔진이 다른 곳에 있으면 `UE_ROOT`.

## 조작
WASD 걷기 · 마우스 보기 · E 하기(국 들기, 건네기, 더 듣기, 손 내밀기, 수레 끌기와 놓기, 기둥 싣기·메기·세우기, 불 붙이기, 걸친 것 떼기, 바퀴에 갈고리 걸기, 방울 쪽 부르기) · F 등 높이 들기(기름을 쓴다. 빈것과 거미가 잠깐 굳는다) · 숫자 부르기, 고르기, 보란 보내기 · Q 수첩 · Esc

## 검사
```
python tools/ll.py test                      규칙, 새는 정보, 등길, 거미, 저장, 음성 빠짐
python tools/ll.py bot careful 7 --shots     부르기를 사람과 같은 조작으로 끝까지 (careful | gullible | cruel)
python tools/ll.py road burn:split 1 --shots 첫 불빛 사흘을 끝까지. 빈것 burn | call | leave | fall, 거미 chase | split | bell | both
python tools/ll.py road call:bell 2 --quit3  사흘째 아침 저장까지 하고 끝낸다. 이어서 --load 로 그 저장부터
python tools/sheet.py burn_split1 out.png     찍은 화면을 한 장으로
뒤에 --dist 를 붙이면 패키지한 실행 파일로 같은 시험을 한다.
```
모두 소리 없이, 창을 띄우지 않고 돈다.

## 구조
- `Content/Data/story.json` 부르기의 대사와 규칙 자료, `road.json` 첫 등길의 대사와 부를 말. 대사를 고치면 `python tools/gen_audio.py` 뒤 `ll.py assets`.
- `Source/LastLight/Rules` 화면과 무관한 규칙(`LLRun` 부르기, `LLLamps` 등길과 태우기, `LLRaid` 수레거미와 방울, `LLSave` 하루 단위 저장) · `Game` 세계, 사람, 화면, 봇 · `Tests`

음성은 Windows 기본 음성 하나를 높낮이만 바꾼 임시 소리다. 사람 모델은 엔진 마네킹이며 저장소에 올리지 않는다.
