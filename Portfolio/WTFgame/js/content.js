// 디자이너가 만질 노브는 전부 여기. 물리 수치의 근거는 spike/FINDINGS.md.
(function (root) {
  'use strict';
  var WTF = root.WTF = root.WTF || {};

  WTF.Content = {
    // noodleSmooth: 그리기 전에 가닥의 잔 꺾임을 펴는 횟수(물리는 그대로), brothDrop: 국물을 실제보다 낮게 그리는 높이(면이 더 드러난다).
    // envTint: 환경광의 색 보정(빨강·초록·파랑 배수). 식당 조명이 주황이라 그대로 쓰면 흰 그릇이 누렇게 떴다.
    // 화면 분위기. envRoll: 식당 환경을 가로로 돌리는 양(0~1), envGain: 환경광 밝기, bgBlur/bgGain: 배경의 흐림과 밝기.
    // pip: 먹을 때 옆모습을 작게 보여 주는 화면. 사용자가 "없는 게 낫다"고 해서 껐다.
    ART: { pip: false, envRoll: 0.0, noodleSmooth: 3, brothDrop: 0.005, envGain: 0.26, envTint: [0.9, 1.0, 1.15], envSat: 0.4, bgBlur: 0.28, bgGain: 1.6, woodTint: 0xc9bcb0, woodRough: 1.0, linenTint: 0x4c5270, keyLight: 1.3 },
    BOWL: { R: 0.10, rim: 0.075 },         // 국물 높이는 그릇마다 다르다 (LEVELS.broth)
    STICK: { len: 0.22, r: 0.003 },
    FORK: { len: 0.05, r: 0.003, gap: 0.014, handle: 0.17 },

    // 면: 물리 크기(마디 간격 6mm, 반지름 3mm)는 전 종 공통. drawW/drawT 는 보이는 단면의 반폭·반두께.
    // 면은 매끈한 원통 한 가닥이다. 여러 올(ply)과 구불거림(curl)은 켜지 않는다: 두 번 시도했고 두 번 다 "콩 같다"는 말을 들었다.
    // 실제 화면을 확대해 보니 물결치는 면이 국물에 들락날락하며 짧고 통통한 토막으로 끊겨 보였다. 매끈함은 render.js 의 smooth 값들이 정한다.
    // ply: 물리 가닥 하나를 가는 면 몇 올로 그리는가, plyR: 올이 중심선에서 떨어진 거리, curl/curlFreq: 구불거림의 폭과 잦기.
    NOODLES: {
      ramen:    { name: '라면',          mass: 4.0e-5, bend: 0.15, mu: 0.45, breakN: 0.50, buoy: 0.85, color: 0xf1d996, drawW: 0.0017, drawT: 0.0017 },
      somen:    { name: '잔치국수',      mass: 2.5e-5, bend: 0.05, mu: 0.22, breakN: 0.18, buoy: 0.85, color: 0xf6f1e4, drawW: 0.0012, drawT: 0.0012 },
      // 파스타 굽힘 0.35 는 스파이크에서 더미가 1.3배 늘어난 채 끼었다 → 0.2.
      pasta:    { name: '토마토 파스타', mass: 5.0e-5, bend: 0.20, mu: 0.18, breakN: 0.80, buoy: 0.0,  color: 0xecc56a, drawW: 0.0015, drawT: 0.0015 },
      // 짜장면: 소스가 끈적해 잘 붙지만 무겁다. 칼국수: 넓적하고 물러서 세게 쥐면 끊어진다. 냉면: 질겨서 안 끊어지지만 아주 미끄럽다.
      jjajang:  { name: '짜장면',        mass: 9.5e-5, bend: 0.18, mu: 0.55, breakN: 0.70, buoy: 0.0,  color: 0xb98a52, drawW: 0.0019, drawT: 0.0019 },
      kalguksu: { name: '칼국수',        mass: 9.0e-5, bend: 0.10, mu: 0.33, breakN: 0.28, buoy: 0.80, color: 0xf4ecd6, drawW: 0.0034, drawT: 0.0012 },
      naeng:    { name: '물냉면',        mass: 3.5e-5, bend: 0.07, mu: 0.15, breakN: 2.20, buoy: 0.85, color: 0x94836a, drawW: 0.0011, drawT: 0.0011 },
      himokawa: { name: '히모카와 우동', mass: 1.6e-4, bend: 0.10, mu: 0.30, breakN: 0.60, buoy: 0.80, color: 0xf3ecd9, drawW: 0.0075, drawT: 0.0012 }
    },

    // 2026-11-24 다시 잼(끊김이 잔토막을 안 만들고, 입에서 남은 토막을 같이 삼키게 한 뒤. 봇, 벌점 포함, 12종 / 9종 / 맨손):
    // 라면 1:20 / 1:58 / 3:05, 잔치국수 1:20 / 1:53 / 5:24, 파스타 1:24 / 2:01 / 6:07, 히모카와 1:03 / 1:24 / 4:03. 아래 grades 는 이 값 기준이고, 위쪽 옛 기록은 경과로만 남긴다.
    // 2026-11-28 조작을 바꾼 뒤 다시 잼(누르고 있으면 집히고 힘은 손이 맞춤. 봇, 벌점 포함, 12종 / 9종 / 맨손):
    // 라면 1:17 / 1:46 / 4:29, 잔치국수 1:34 / 2:24 / 5:45, 파스타 1:35 / 2:21 / 6:11, 히모카와 1:41~1:55 / 1:33 / 3:53.
    // 히모카와는 12종이 9종보다 빠르지 않다(넓적 도구·큰 손이 넓은 면에서는 이득이 없다). 사람 기록은 아직 없다.
    // B 는 맨손 봇 기록의 1.25배로 넉넉히 잡는다: 봇은 시작 자세 같은 작은 차이에도 맨손 라면이 4:29 ↔ 5:01 로 흔들렸다.
    // 2026-11-28 저녁: 누르면 손이 내려가 집고, 가닥을 29cm 로 늘린 뒤 다시 잼(봇, 벌점 포함, 12종 / 9종 / 맨손):
    // 라면 0:45 / 0:53 / 2:49, 잔치국수 0:55 / 1:11 / 3:05, 파스타 1:08 / 2:03 / 7:02, 히모카와 1:09 / 1:01 / 4:50.
    // 봇은 겨냥이 정확하고 쉬지 않는다. 사람은 느릴 것으로 보고 S·A 는 봇 기준의 1.4배, B 는 맨손 봇의 1.5배로 잡았다(추정, 사람 기록 없음).
    // 2026-11-28 새벽: 키보드 조작, 삼키는 속도 75, 맨손 손떨림·출렁임을 키운 뒤(봇, 벌점 포함, 12종 / 맨손):
    // 라면 0:18 / 2:07, 잔치국수 0:18 / 1:50, 파스타 0:21 / 2:24, 히모카와 0:11 / 1:37. 9종은 재지 않았다. 아래 기준은 어림값이다.
    // 2026-11-29 레벨 설계(봇 42판 측정 후): 뒤쪽 그릇일수록 면이 빨리 붇는다(다 붇고 1.25배 지나면 실패, 칼국수는 1.05배).
    //   실패 시각 ≈ 맨손 봇 기록의 4배(라면) → 1.5배(히모카와). 봇은 흘리지도 데지도 않아 이 시간 압박이 유일하게 걸리는 관문이다.
    //   S = 어울리는 물건 넷을 쓴 봇 기록의 1.15배(물건이나 솜씨가 있어야 닿는다), A = 맨손 봇 기록, B = 맨손 봇의 1.6배.
    //   측정(맨손 / 물건 넷): 라면 1:07 / 0:49, 짜장면 1:12 / 0:43, 잔치국수 1:13 / 0:47, 칼국수 1:28 / 0:57, 파스타 1:58 / 0:56, 물냉면 1:05 / 0:38, 히모카와 1:37 / 0:38
    // 등급 뜻: S = 집는 양 아이템까지 써야 닿는다(12종 봇 기록과 9종 봇 기록의 중간), A = 처음 9종으로 닿는다(9종 봇 기록의 1.25~1.4배),
    //          B = 맨손으로 무난히 깬다(맨손 봇 기록의 가장 느린 값 + 조금). 벌점이 더해진 시간으로 판정한다.
    // 등급 기준(초)은 사람 기록 없이 잡은 임시값이다. 기준은 자동 플레이 기록에서 잡았다(맨손 → 아이템 전부):
    // 라면 5:23 → 2:47, 잔치국수 6:33 → 2:27, 파스타 7:24 → 2:47, 히모카와 4:33 → 2:04 (벌점 전 시간). S 는 아이템을 써야 닿는 선.
    // 집는 양 아이템(wide, span, power)까지 전부 쓰면 라면 1:20, 잔치국수 1:31, 파스타 1:58, 히모카와 1:20.
    // 맨손 라면은 같은 설정으로 다시 돌려도 4:23~5:23 으로 흔들린다(원인 미확인). 한 번 잰 값으로 기준을 좁게 잡지 말 것.
    // 아이템 수치가 약했을 때(마찰 1.6, 끊김 1.6, 삼킴 1.7 등)는 전부 써도 1.4~1.9배였다 → 지금 수치로 1.9~2.7배.
    // 완주 기준(done)이 0.92 일 때는 마지막 5% 를 건지는 데 전체 시간의 절반이 들었다 → 0.88. index.html?demo=fast&level=이름 으로 자동 플레이 기록을 다시 잴 수 있다.
    // 가닥은 29cm(48마디)로 길게, 대신 수를 줄였다(마디 수는 비슷). 긴 한 줄기가 젓가락에 잘 걸리고 포크에 잘 감긴다.
    ORDER: ['ramen', 'jjajang', 'somen', 'kalguksu', 'pasta', 'naeng', 'himokawa'],
    LEVELS: {
      ramen: {
        gate: '뜨겁다. 불어서 먹자', pool: ['heat', 'oil', 'firm', 'portion'], fail: {},
        tier: 0, tips: ['fan', 'water', 'glove', 'gulp'],
        title: '라면', blurb: '탄력이 있어 잘 잡힌다. 대신 아주 뜨겁다.', type: 'ramen', tool: 'sticks',
        soggy: [100, 216], strands: 40, nodes: 48, broth: 0.032, brothTemp: 88, done: 0.88, pay: 1.0,
        bowl: 'raimon', soup: { c0: '#c8701f', c1: '#8a3a10', rim: '#e2a04a', oil: 'rgba(255,170,70,', oilN: 520, fleck: '150,30,14', opacity: 0.7 }, garnish: { color: 0x6fa83a, count: 46 },
        grades: [['S', 50], ['A', 59], ['B', 95], ['C', 1e9]]
      },
      jjajang: {
        gate: '무겁다. 흘리면 끝', pool: ['visc', 'oil', 'portion', 'topping'], fail: { spillPct: 11 },
        tier: 1, tips: ['power', 'span', 'glove', 'gulp'],
        title: '짜장면', blurb: '끈적해서 잘 붙는다. 무거워서 욕심내면 주르륵 흘린다.', type: 'jjajang', tool: 'sticks',
        soggy: [90, 200], strands: 40, nodes: 48, broth: 0.016, brothTemp: 70, done: 0.88, pay: 1.2,
        bowl: 'blue', soup: { c0: '#3b2414', c1: '#1c0f08', rim: '#4a2e18', oil: 'rgba(120,80,40,', oilN: 160, opacity: 0.96 },
        grades: [['S', 44], ['A', 64], ['B', 101], ['C', 1e9]]
      },
      somen: {
        gate: '미끄럽다. 쥐어도 빠진다', pool: ['oil', 'firm', 'portion', 'topping'], fail: { spillPct: 14 },
        tier: 2, tips: ['grip', 'tip', 'band', 'fan'],
        title: '잔치국수', blurb: '가늘고 미끄럽다. 조금만 세게 쥐어도 끊어진다.', type: 'somen', tool: 'sticks',
        soggy: [85, 184], strands: 40, nodes: 48, broth: 0.034, brothTemp: 80, done: 0.88, pay: 1.3,
        bowl: 'celadon', soup: { c0: '#dcbd72', c1: '#a8853c', rim: '#f0dca0', oil: 'rgba(255,240,190,', oilN: 260, fleck: '236,222,180', opacity: 0.5 }, garnish: { color: 0x5f9a34, count: 60 },
        grades: [['S', 47], ['A', 64], ['B', 103], ['C', 1e9]]
      },
      kalguksu: {
        gate: '금방 붇는다. 서둘러라', pool: ['heat', 'firm', 'visc', 'portion'], fail: { soggyOver: 1.05 },
        tier: 3, tips: ['fan', 'water', 'tip', 'gulp'],
        title: '칼국수', blurb: '넓적하고 물렀다. 꽉 쥐면 끊어지고, 국물은 펄펄 끓는다.', type: 'kalguksu', tool: 'sticks',
        soggy: [70, 152], strands: 28, nodes: 48, broth: 0.030, brothTemp: 93, done: 0.88, pay: 1.5,
        bowl: 'onggi', soup: { c0: '#e6dcc0', c1: '#b9a67c', rim: '#f2ead2', oil: 'rgba(255,248,220,', oilN: 200, fleck: '40,60,36', opacity: 0.8 }, garnish: { color: 0x6aa23c, count: 30 },
        grades: [['S', 58], ['A', 77], ['B', 123], ['C', 1e9]]
      },
      pasta: {
        gate: '포크로 감아야 든다', pool: ['oil', 'visc', 'portion', 'topping'], fail: {},
        tier: 4, tips: ['wide', 'grip', 'band', 'gulp'],
        title: '토마토 파스타', blurb: '젓가락 대신 포크. 꽂고, 돌려 감아서, 든다.', type: 'pasta', tool: 'fork',
        soggy: [90, 192], strands: 34, nodes: 48, broth: 0.018, brothTemp: 72, done: 0.88, pay: 1.6,
        bowl: 'plain', soup: { c0: '#b3261a', c1: '#8a1812', rim: '#c8452a', oil: 'rgba(255,140,60,', oilN: 300, fleck: '60,90,40', opacity: 0.92 },
        grades: [['S', 56], ['A', 88], ['B', 158], ['C', 1e9]]
      },
      naeng: {
        gate: '얼음 녹기 전에', pool: ['heat', 'oil', 'firm', 'portion'], fail: { warmFail: 17 },
        tier: 5, tips: ['grip', 'power', 'gulp', 'lungs'],
        title: '물냉면', blurb: '질기고 미끄럽다. 차가울 때 먹어야 맛있다. 얼음이 녹기 전에.', type: 'naeng', tool: 'sticks', cold: true,
        soggy: [200, 400], strands: 40, nodes: 48, broth: 0.034, brothTemp: 3, done: 0.88, pay: 1.8,
        tauK: 0.4, bowl: 'steel', soup: { c0: '#cdbb8a', c1: '#a08a56', rim: '#e0d2a6', oil: 'rgba(255,250,230,', oilN: 60, opacity: 0.55 },
        grades: [['S', 38], ['A', 70], ['B', 110], ['C', 1e9]]
      },
      himokawa: {
        gate: '넓고 무겁다. 꽉 쥐어라', pool: ['visc', 'firm', 'portion', 'oil'], fail: { spillPct: 15 },
        tier: 6, tips: ['power', 'span', 'grip', 'gulp'],
        title: '히모카와 우동', blurb: '손바닥만큼 넓고 무겁다. 꽉 쥐지 않으면 주르륵 흘러내린다.', type: 'himokawa', tool: 'sticks',
        soggy: [62, 136], strands: 20, nodes: 48, broth: 0.024, brothTemp: 85, done: 0.88, pay: 2.0,
        bowl: 'tenmoku', soup: { c0: '#86602f', c1: '#4a3018', rim: '#b08a4a', oil: 'rgba(240,200,140,', oilN: 240, opacity: 0.72 }, garnish: { color: 0x79ad45, count: 34 },
        grades: [['S', 38], ['A', 86], ['B', 132], ['C', 1e9]]
      }
    },

    // 아이템은 게임을 건너뛰지 않는다. 법칙의 변수 하나만 바꾼다.
    // mod 키: mu 마찰, tremor 손 떨림, steady 손 관성 제거, breakN 끊김 한계, air 식는 속도,
    //         mouth 입 크기, rate 삼키는 속도, breath 숨 소모, noSpill 흘림 벌점 없음,
    //         wide 도구 폭, span 벌어지는 너비, power 조임력 한계와 차오르는 속도
    // 한 번에 집는 양은 (도구 폭 × 벌린 너비 × 잠긴 길이) 안의 면이고, 그걸 들고 버티는 건 조임력이다.
    // 앞의 일곱 가지만으로는 한 번에 두 가닥 분량(약 56마디)만 입에 들어갔다 → wide, span, power 를 추가.
    KINDS: [['tool', '도구'], ['body', '몸'], ['etc', '그 밖']],   // 가게에서 묶어 보여 주는 갈래
    ITEMS: [
      { id: 'grip', at: 2, kind: 'tool',  name: '홈 파인 젓가락', desc: '잘 안 미끄러진다',         price: 150, mod: { mu: 2.5 } },
      { id: 'band', at: 1, kind: 'body',  name: '손목 안정 밴드', desc: '손이 안 떨린다',               price: 120, mod: { tremor: 0.1 } },
      { id: 'glove', at: 2, kind: 'body', name: '가벼운 장갑',    desc: '손이 안 출렁인다', price: 180, mod: { steady: 1 } },
      { id: 'tip', at: 3, kind: 'tool',   name: '고무 손끝',      desc: '잘 안 끊어진다',           price: 130, mod: { breakN: 2.5 } },
      { id: 'fan', at: 1, kind: 'etc',   name: '탁상 선풍기',    desc: '빨리 식는다',     price: 140, mod: { air: 8 } },
      { id: 'mouth', at: 3, kind: 'body', name: '큰 입',          desc: '멀리서도 빨린다',          price: 200, mod: { mouth: 1.7 } },
      { id: 'gulp', at: 5, kind: 'body',  name: '빠른 목넘김',    desc: '빨리 삼킨다',                    price: 220, mod: { rate: 3 } },
      { id: 'lungs', at: 2, kind: 'body', name: '긴 숨',          desc: '숨이 덜 찬다',     price: 160, mod: { breath: 0.35 } },
      { id: 'wide', at: 5, kind: 'tool',  name: '넓적 도구',      desc: '넓게 집는다',        price: 240, mod: { wide: 2.5 } },
      { id: 'span', at: 5, kind: 'body',  name: '큰 손',          desc: '크게 벌린다',        price: 200, mod: { span: 1.75 } },
      { id: 'power', at: 5, kind: 'body', name: '악력기',         desc: '세게 쥔다',    price: 180, mod: { power: 2.5 } },
      { id: 'water', at: 3, kind: 'etc', name: '물 한 잔',   desc: '데거나 막히면 마신다 (3번)',  price: 90, mod: { water: 3 } },
      { id: 'apron', at: 1, kind: 'etc', name: '앞치마',         desc: '흘려도 버틴다',       price: 100, mod: { noSpill: 1 } }
    ],

    PAY: { S: 130, A: 100, B: 70, C: 45, pure: 1.5 },   // 등급별 보수. pure: 아이템 없이 깼을 때 배수.

    HAND: {
      // 손은 커서를 조금 늦게 따라온다. 처음 값(60, 7)은 크게 지나쳐 출렁였고, 사람이 해 보니 "적당히 어려워야지"라는 말을 들었다.
      // 맨손은 조금 출렁인다(가벼운 장갑을 사면 잡힌다). 85 / 10.5 는 "조작이 너무 답답하다"는 말을 들었다.
      spring: 140, damp: 17,
      steadySpring: 160, steadyDamp: 26,  // 가벼운 장갑: 임계 감쇠에 가깝게
      // 떨림: 스파이크의 3.5mm·5~10Hz 는 "손이 너무 떨린다"는 의견을 받았다 → 1.2mm·1~3Hz.
      tremor: 0.0012, tremorFreq:      // 0.002 로 올려 어렵게 했더니 불편하기만 했다. 어려움은 판을 거듭하며 쌓이는 쪽으로 만든다
       [7, 17, 6, 15, 11],
      restY: 0.055,                       // 다 먹고 나면 젓가락이 돌아가는 높이(국물 위로)
      // 키보드로 움직이는 빠르기(m/s). 처음엔 느리게 움직이다가 누르고 있으면 빨라진다(slow → fast, ramp 초에 걸쳐).
      // 고정 0.17 / 0.13 은 답답했다: 조금씩 맞추기는 좋은데 입까지 올리는 데 1.4초가 걸렸다.
      keySpeed: [0.10, 0.32], liftSpeed: [0.08, 0.30], ramp: 0.35,
      assistRaise: false,                 // true 면 면을 문 채 Space/F 를 누를 때 손이 입까지 올라온다(너무 쉽다는 말을 듣고 껐다)
      wheel: 0.014, liftEase: 9,          // 휠 한 칸에 1.4cm. (처음에는 휠이 속도를 줘서 멈추려면 반대로 굴려야 했다)
      // 집기: base 최소 힘, margin 무게 대비 여유, safe 끊김 한계 대비 상한, up/down/release 힘이 변하는 빠르기(N/s)
      // sink: 누른 채 면을 찾아 내려가는 빠르기(m/s), catchMin: 이만큼 마디가 사이에 들어오면 오므린다
      grip: { base: 0.2, margin: 1.5, safe: 0.85, up: 3.0, down: 1.5, release: 6, sink: 0, catchMin: 6 },      // sink 0: 누른다고 손이 내려가지 않는다. 높이는 Q 로 직접 맞춘다
      pinLen: 0.032,                      // 젓가락이 면을 무는 길이(끝에서부터)
      catchZone: 1.25,                    // 젓가락이 면을 무는 폭의 배수. 1 이면 가닥에 정확히 맞춰야 걸린다
      // 젓가락은 오른손에 쥔 것처럼 화면 오른쪽 아래에서 들어온다(yaw0). 정면에서 곧게 세웠을 때(yaw 0, 50도)는
      // 입 앞에서 자루가 눈 옆으로 빠져 보이지 않아, 면이 젓가락 없이 허공에 뭉친 것처럼 보였다.
      yawRate: 1.6, pitch: 56 * Math.PI / 180, pitchUp: 12 * Math.PI / 180, yaw0: 0.95,
      gapOpen: 0.02, closeRate: 0.14, openRate: 0.16,
      forceRate: 0.7, forceMax: 2.0,      // 조임력은 누르고 있는 동안 차오른다
      spinRate: 7, windForce: 0.35, forkPitch: 50 * Math.PI / 180,   // 포크: 한 바퀴 감을 때마다 0.35 N
      xRange: 0.30, zMin: -0.20, zMax: 0.22, yMax: 0.34
    },

    HEAD: {
      // 허리를 편 자세 → 그릇에 다가간 자세. 다가간 자세의 입은 그릇 안쪽 위(z 0.07)여야 한다:
      // close 가 [0,0.25,0.17] 일 때는 입이 그릇 밖에 있어 봇 시험에서 놓친 면의 17% 가 식탁에 떨어졌다.
      // close: 먹는 자세의 눈 위치. [0,0.27,0.06] 은 너무 가까워 젓가락이 화면을 가렸다 → 더 높이서 내려다본다.
      up: [0, 0.50, 0.42], close: [0, 0.385, 0.105], start: 1.0,   // start: 처음 자세(1 = 그릇에 다가간 자세). 0.6 에서는 입이 그릇 밖이라 옮기다 흘린 면이 전부 식탁에 떨어졌다
      leanRate: 0.9, sideRate: 0.14, sideMax: 0.08, smooth: 5,
      mouthLocal: [0, -0.022, -0.17],     // 카메라 기준 입 위치: 화면 아래쪽 가운데로 보인다. 그릇 위(z 0.07 안쪽)에 와야 한다
      // 시작 연출: 앉아 있는 사람의 등 뒤에서 보다가 그 사람의 눈으로 들어간다
      intro: { from: [0.24, 0.86, 1.30], hold: 0.9, fly: 1.8 }
    },

    // rate 40 일 때는 "먹는 속도가 너무 느리다"는 말을 들었다 → 75. 끌어당기는 힘도 올렸다.
    MOUTH: { pullR: 0.125, eatR: 0.032, pull: 170, rate: 130 },      // 75 도 "좀 빨리 먹게 해 달라"는 말을 들었다 → 130   // 입 판정이 좁다는 말을 듣고 넓혔다(0.09, 0.02 → 0.125, 0.032)   // rate: 초당 삼키는 마디 수

    HEAT: {
      // 국물 밖 공기 중에서 식는 빠르기. 0.12 일 때는 국물에 잠긴 꼬리가 88도 그대로 입에 들어와, 맨손 라면은 봇도 매번 데어 실패했다.
      ambient: 25, air: 0.18, blowK: 1.2, suckCool: 0.1,       // 0.3 은 "빨아 먹을 때 너무 빨리 식는다"는 말을 들었다      // 0.28 / 2.2 로 올렸을 때는 반대로 먹는 순간 30도까지 식어 모든 한 입이 "식었다"였다   // 88도 면이 그냥 두면 4초쯤, 불면 0.5초쯤에 먹을 만해진다
      burnTemp: 62, perDegree: 0.0018,      // 뜨거운 마디 하나가 화상 게이지에 주는 양(1도당)
      decay: 0.15, stun: 1.5, after: 0.4
    },

    // 숨이 바닥나면 사레가 든다. 처음 값(빨기 0.22, 불기 0.30)은 사레가 너무 잦았다.
    BREATH: { suck: 0.10, blow: 0.16, regen: 0.5, stun: 1.5, after: 0.45 },

    SPILL: { grace: 1.0, failBelow: 0.6 },     // failBelow: 먹은 양이 이 비율에 못 미치면(나머지는 흘림) 그릇을 비워도 실패다                  // 식탁에 닿은 면은 1초 뒤 버려진다

    // 맛: 국물은 시간이 갈수록 식고(tau 초에 37%로), 면은 soggy[0]초부터 붇기 시작해 soggy[1]초에 가장 맛없어진다.
    // 먹는 순간의 면 온도가 warm[1]도 이상이면 제맛, warm[0]도 아래면 cold 배. 맛은 받는 돈에 곱해진다(pay[0]~pay[1]배).
    TASTE: { tau: 330, warm: [32, 46], chill: [12, 21],      // chill: 찬 음식은 chill[0]도 아래면 제맛, chill[1]도 위면 cold 배
             cold: 0.45, soggyMin: 0.55, pay: [0.6, 1.25] },

    // ---------- 목숨은 하나: 아래 가운데 하나라도 걸리면 그 그릇은 실패다(돈을 못 받는다) ----------
    //   혀: 화상 게이지가 가득 차면 burnWindow 초 안에 단무지나 물로 식혀야 한다. 못 하면 끝.
    //   목: 목 게이지가 가득 차면 chokeWindow 초 안에 물을 마셔야 한다. 물이 없으면 끝(그러니 쉬어 가며 삼킨다).
    //   흘림: 흘린 면이 spillPct % 를 넘으면 끝(앞치마를 쓰면 apronPct).
    //   붇기: 면이 다 붇고도(soggy[1]) soggyOver 배가 지나면 못 먹게 된다.
    //   그릇이 비었는데 먹은 양이 SPILL.failBelow 에 못 미쳐도 실패다.
    //   그릇마다 LEVELS.fail 로 덮어쓴다(짜장면은 흘림에 엄하고, 칼국수는 빨리 붇고, 물냉면은 국물이 warmFail 도를 넘으면 끝).
    // 상처: 한 판(로그라이크)에서 데거나 목이 막혔다 살아날 때마다 하나씩 남는다. 그 판 동안 같은 위기가
    //   gain 만큼 더 빨리 차오르고(상처 하나당 +25%), 수습할 시간이 window 초씩 짧아진다(minWindow 아래로는 안 내려간다).
    //   첫 위기는 예전과 같다. 연습 모드에서는 그릇마다 새로 센다. 게이지 이름 옆 막대(|)가 상처 수다.
    //   기본은 꺼 둔다(on: false). 첫 사람 시험에서는 끄자는 권고(2026-11-30 토론)에 따랐다.
    SCAR: { on: false, gain: 0.25, window: 0.6, minWindow: 1.7 },
    // 2026-12-01 개발자 원칙: 클리어와 실패는 일상에서 비슷한 일을 겪을 때의 보통 판단을 따른다.
    //   데거나 목이 막혀도 식사는 끝나지 않는다 → 수습 못 하면 hurtStun 초 동안 못 먹는다(혀·목은 hurtAfter 로 남는다).
    //   흘려도 식사는 끝나지 않는다 → 먹은 양이 줄어 점수로 갚는다. 반도 못 먹었다는 실패도 없앴다(같은 벌을 두 번 줌).
    //   면이 다 불면(냉면은 얼음이 다 녹으면) 그릇을 내려놓는다 → 그릇의 시계. 한 판에서는 목표 점수 미달일 때만 진다.
    //   위 줄의 '목숨은 하나' 설명은 이전 규칙이다. spillPct·apronPct 는 이제 실패에 쓰지 않는다.
    FAIL: { burnWindow: 3.5, chokeWindow: 3.5, spillPct: 18, apronPct: 35, soggyOver: 1.25, hurtStun: 2.5, hurtAfter: 0.6 },
    // ---------- 솜씨: 잘해질 수 있어야 계속 한다 ----------
    // 한 입마다 평가한다. 완벽한 한 입 = 알맞은 온도(뜨거운 음식 perfectTemp 도 이상에 데지 않게, 찬 음식은 차갑게) + 넉넉한 양(전체의 biteBig) + 흘리지 않기.
    // 연달아 잘 먹으면 연속이 쌓이고, 완벽한 비율만큼 받는 돈이 는다(최대 payBonus). 도장 셋은 그릇마다의 숙련 목표다.
    BITE: { min: 8, biteBig: 0.03, perfectTemp: 48, okHeat: 0.3, perfectHeat: 0.08, payBonus: 0.4, starPerfect: 0.5 },
    // ---------- 돌발 상황: 먹는 도중 어이없는 일이 끼어든다 ----------
    // 한 판의 2번째 그릇부터, every[0]~every[1] 초마다 하나. 뒤 그릇일수록 자주(stage 마다 faster 초씩 당겨진다).
    // 버티면 bonus 점. 각 상황의 dur 초 동안 효과가 이어진다.
    CHAOS: { every: [16, 26], faster: 2, minGap: 9, bonus: 25,
      list: [
        { id: 'cat',     title: '고양이가 식탁에 뛰어올랐다!', say: '야옹', dur: 2.5 },
        { id: 'boss',    title: '사장님: "많이 먹어!" (등짝 퍽)', say: '컥!', dur: 1.2 },
        { id: 'sneeze',  title: '에, 에, 에취!!!',             say: '에취!', dur: 0.6 },
        { id: 'quake',   title: '지진이다?!',                  say: '어어어', dur: 3.5 },
        { id: 'blackout',title: '정전',                        say: '뭐야?', dur: 3.0 },
        { id: 'phone',   title: '엄마한테 전화 왔다 (클릭해서 끊기)', say: '아 엄마...', dur: 6.0 },
        { id: 'greasy',  title: '손에 기름이 묻었다',           say: '미끌', dur: 6.0 },
        { id: 'alive',   title: '면이... 꿈틀거린다?',          say: '으악', dur: 4.0 },
        { id: 'boil',    title: '국물이 다시 끓기 시작했다',     say: '보글보글', dur: 5.0 },
        { id: 'fly',     title: '파리가 면에 앉았다! (F로 쫓기)', say: '저리 가!', dur: 4.0 },
        { id: 'hiccup',  title: '딸꾹질이 시작됐다',             say: '딸꾹!', dur: 6.0 },
        { id: 'mirror',  title: '젓가락을 거꾸로 쥐었다?! (좌우가 바뀐다)', say: '어라?', dur: 6.0 },
        { id: 'tiny',    title: '젓가락이 줄어들었다',           say: '이게 뭐야', dur: 7.0 },
        { id: 'wind',    title: '선풍기가 고개를 돌렸다',         say: '으으 시원', dur: 6.0 },
        { id: 'flip',    title: '옆 손님이 테이블을 쳤다!',       say: '꺅!', dur: 0.8 }
      ] },
    // ---------- 변종 면: 같은 그릇이라도 판마다 면 자체가 다르게 나온다 ----------
    // 2번째 그릇부터 chance 확률로 하나가 붙는다(카드에 금색으로 보인다). 눈에 띄게 다르고, 점수 배수가 붙는다.
    // 바꾸는 값: drawW 굵기 배수, mass 무게, bend 뻣뻣함, mu 미끄러움(작을수록 미끄럽다), breakN 끊김 한계, strands 가닥 수, curl 곱슬,
    //            rainbow 무지개 색, color 색, spicy 혀가 빨리 덴다(대신 뜨끈 점수 2배), score 점수 배수
    MUTATE: { chance: 0.55, list: [
      { id: 'giant',   name: '왕굵은 면',   desc: '한 가닥이 손가락만 하다',     m: { drawW: 2.6, mass: 3.2, strands: 0.45, bend: 1.6 }, score: 1.2 },
      { id: 'thread',  name: '실국수',      desc: '머리카락처럼 가늘고 많다',     m: { drawW: 0.45, mass: 0.4, strands: 1.6, breakN: 0.55 }, score: 1.25 },
      { id: 'bouncy',  name: '탱탱볼 면',   desc: '튕긴다. 아주 많이',            m: { bend: 3.0, mu: 0.75 }, score: 1.2 },
      { id: 'rainbow', name: '무지개 면',   desc: '왜 무지개색인지는 모른다',     m: { rainbow: 1 }, score: 1.3 },
      { id: 'spicy',   name: '불닭 면',     desc: '혀가 빨리 덴다. 뜨끈 점수 2배', m: { color: 0xd8502a, spicy: 1 }, score: 1.15 },
      { id: 'curly',   name: '라면땅 면',   desc: '꼬불꼬불 서로 엉킨다',         m: { curl: 0.0018, mu: 1.25, mass: 1.3 }, score: 1.15 },
      { id: 'slippery',name: '올리브유 면', desc: '미끌미끌 반짝반짝',            m: { mu: 0.5, gloss: 1 }, score: 1.35 },
      { id: 'chewy',   name: '고무줄 면',   desc: '절대 안 끊긴다. 대신 무겁다',   m: { breakN: 4, mass: 1.8 }, score: 1.1 }
    ] },
    // ---------- 구경꾼: 옆 테이블 사람들이 한마디씩 던진다(방송 채팅처럼) ----------
    CROWD: {
      names: ['국물러버', '면치기장인', '단무지셔틀', '후루룩맨', '젓가락요정', '야식왕', '불닭중독', '사장님아들', '옆테이블', '배고픈학생', '칼국수할매', '라면박사', '흘림방지위원회', '면발수호자'],
      lines: {
        start:   ['오늘은 몇 그릇 가냐', '시작부터 긴장되네', '젓가락 잡는 법 보소', '배고파서 들어옴'],
        burn:    ['ㅋㅋㅋㅋ 혀 데었다', '불어 먹으라고 했잖아', '아 뜨거 ㅋㅋㅋ', '물! 물 줘!'],
        cough:   ['사레 ㅋㅋㅋㅋ', '천천히 좀 먹어', '켁켁 소리 리얼하네', '숨은 쉬면서 먹자'],
        choke:   ['어어 목 막힘', '119 불러야 하나', '물 없음? 큰일났다'],
        spill:   ['아까운 면 ㅠㅠ', '식탁이 먹고 있음', '흘림방지위원회 출동', '바닥이 배부르겠다'],
        perfect: ['오 깔끔', '이게 면치기지', '장인이네', '와 완벽'],
        combo:   ['멈추지 않는 젓가락', '폼 미쳤다', '연속 가즈아'],
        chaos:   ['이게 뭔데 ㅋㅋㅋ', '하필 지금?', '방송사고 각', '아 이건 억까지'],
        boss:    ['보스 왔다', '저걸 다 먹는다고?', '그릇 크기 실화냐'],
        mut:     ['면 상태가 왜 저래', '저거 먹는 거 맞음?', '오늘 면 특이하네'],
        clear:   ['다 먹었다!', 'GG', '배 안 터짐?'],
        fail:    ['아이고...', '여기까지인가', '다음 판엔 간다', '수고했다 ㅠ'],
        hot:     ['아슬아슬하다', '그걸 그냥 먹네', '혀 강철인가']
      } },
    // 판 칭호: 판이 끝나면 그 판에서 가장 눈에 띈 걸로 붙는다. 모은 칭호는 차림표에 쌓인다.
    TITLES: [
      { id: 'tongue',  name: '혀를 바친 자',     test: 'burns>=3' },
      { id: 'cough',   name: '사레의 신',        test: 'coughs>=4' },
      { id: 'flood',   name: '식탁에게 양보한 자', test: 'spillPct>=10' },
      { id: 'chaos',   name: '억까를 버틴 자',    test: 'chaos>=4' },
      { id: 'perfect', name: '면치기 장인',      test: 'perfect>=12' },
      { id: 'hot',     name: '강철 혀',          test: 'hot>=400' },
      { id: 'boss',    name: '보스 사냥꾼',      test: 'boss>=1' },
      { id: 'lap',     name: '한 바퀴 더',       test: 'stage>=8' },
      { id: 'mut',     name: '이상한 면 미식가', test: 'muts>=3' },
      { id: 'speedy',  name: '광속 흡입',        test: 'avgTime<=35' },
      { id: 'bare',    name: '맨손 고수',        test: 'bare&&stage>=4' },
      { id: 'early',   name: '라면에서 끝난 자', test: 'stage<=1' },
      { id: 'plain',   name: '평범한 손님',      test: 'true' }
    ],
    // ---------- 단골 혜택: 판이 끝나도 남는 영구 강화. 돈이 남아돌지 않게 하는 곳이자, 판마다 조금씩 더 멀리 가게 하는 사다리 ----------
    // cost 첫 단계 값, grow 단계마다 곱해지는 배수, max 최대 단계, at 열리는 단계(가 본 가장 먼 그릇)
    PERKS: [
      // 비상 물병(끝날 위기에서 살아난다)은 뺐다: 2026-12-01 규칙에서 위기·흘림·붇기로 판이 바로 끝나지 않는다
      { id: 'reroll', name: '다시 뽑기',     desc: '보상 고르기에서 한 번 더 뽑는다',       cost: 150, grow: 1.8, max: 3, at: 2 },
      { id: 'cards',  name: '넓은 쟁반',     desc: '보상 카드가 한 장 더 나온다',          cost: 300, grow: 2.5, max: 1, at: 3 },
      { id: 'pickle', name: '단무지 리필',   desc: '그릇마다 단무지 +1',                   cost: 80,  grow: 1.6, max: 4, at: 1 },
      { id: 'soggy',  name: '덜 붇는 비법',  desc: '면이 6% 늦게 붇는다',                  cost: 120, grow: 1.6, max: 5, at: 2 },
      { id: 'coin',   name: '단골 장부',     desc: '판 끝 돈 +10%',                        cost: 200, grow: 1.7, max: 5, at: 1 }
    ],
    LOADOUT: 4,
    // 시작 도구(판을 시작하기 전에 차림표에서 고른다). 첫 시험판은 무는 폭만 바꾼다. 대가(판 끝 보상)는 아직 없다.
    TOOLS: { sticks: { name: '쇠젓가락', zone: 1 }, tongs: { name: '집게', zone: 2 } },
    ICE: { drop: 20, reach: 1.3 },     // 얼음: 입 앞(빨려 오는 범위의 reach 배) 면 온도를 drop 도 낮춘다
    MAX_STRANDS: 72,          // 한 그릇 가닥 수 상한. 72 x 48마디에서 물리 약 9ms(이 데스크톱 CPU), 84 는 11ms. 보스 라면(64)은 그대로 들어간다
    // ---------- 해금: 처음엔 거의 아무것도 안 보인다 ----------
    // 화면이 처음부터 다 보이면 부담스럽다는 말을 듣고, 판을 거듭하며 하나씩 열리게 했다.
    // 기준은 '가 본 가장 먼 그릇'(bestRun.stage, 0 = 한 판도 안 함). 물건·보상의 at 이 그 값 이하이면 열린다.
    //   1: 가게(물건 셋)와 도전 과제   2: 물건 셋 더, 대가 있는 보상   3: 연습, 물건 셋 더   5: 나머지 물건
    // 한 번에 쓸 수 있는 물건 칸도 늘어난다: 1칸 → 3번째 그릇 2칸 → 5번째 3칸 → 완주 4칸.
    UNLOCK: { shop: 1, goals: 1, practice: 3, slots: [[0, 1], [3, 2], [5, 3], [7, 4]] },

    // ---------- 한 판(로그라이크) ----------
    // 그릇 일곱 개를 차례로 먹는다. 목숨은 하나. 그릇마다 점수가 쌓이고, 누적 점수가 quota[n] 을 넘어야 다음 그릇으로 간다.
    // 그릇 사이에 셋 중 하나를 고른다(이번 판에만 쓰는 물건). 판이 끝나면 점수 coinPer 점마다 1냥, 완주하면 clearBonus 냥을 더 받는다.
    // 가게 물건은 계속 남는다: 돈을 모아 사면 다음 판을 더 멀리 간다. 이것이 계속할 이유다.
    RUN: { quota: [150, 350, 690, 1000, 1300, 1625, 2125], coinPer: 6, clearBonus: 300, choices: 3,
           // 일곱 그릇을 비우면 끝나지 않고 '한 바퀴 더'로 이어진다: 그릇마다 목표가 lapStep 씩 더 오르고, 실패할 때까지 간다(점수 경쟁).
           lapStep: 700,
           // 보스 그릇: 4번째와 7번째(그 뒤로 매 3그릇). 양이 boss.portion 배, 돌발 상황이 boss.chaos 배 잦고, 점수는 boss.score 배.
           boss: { at: [3, 6], every: 3, portion: 1.6, chaos: 2, score: 1.5, names: ['왕사발', '대왕 곱빼기', '사장님 특선', '산더미'] } },      // 뜨끈 점수(그릇당 봇 약 100점)를 넣으며 1.25배로
    // 목표는 봇(흘리지도 데지도 않는 맨손)의 누적 점수의 약 70%: 봇 그릇별 202 271 342 323 352 375 569 → 누적 202 473 815 1138 1490 1865 2434.
    //   사람은 처음에 두세 그릇에서 끝나고, 돈을 모아 물건을 사며 한 그릇씩 더 간다. 맨손 봇이 완주하면 705냥.
    // 도전 과제: 언제 해도 남는 장기 목표. 이루면 돈을 준다. 차림표에 다음 셋이 보인다.
    GOALS: [
      { id: 'first',    text: '한 판을 끝낸다',                 coins: 30 },
      { id: 'reach3',   text: '3번째 그릇까지 간다',             coins: 60 },
      { id: 'perfect5', text: '한 그릇에서 완벽 5번',            coins: 60 },
      { id: 'fast',     text: '라면을 40초 안에',                coins: 80 },
      { id: 'combo6',   text: '6연속 좋은 한 입',                coins: 80 },
      { id: 'risky',    text: '대가 있는 보상 둘을 들고 3번째 그릇', coins: 100 },
      { id: 'reach5',   text: '5번째 그릇까지 간다',             coins: 120 },
      { id: 'nodmg',    text: '한 번도 안 데고 4번째 그릇',       coins: 120 },
      { id: 'bare3',    text: '물건 없이 3번째 그릇',            coins: 150 },
      { id: 'clear',    text: '일곱 그릇을 다 비운다',           coins: 250 },
      { id: 'clearbare',text: '물건 없이 완주',                  coins: 500 }
    ],
    // 그릇 점수: base + perTier*단계 + 빠르기(A 기준보다 1초 빠를 때마다 speed) + 완벽한 한 입·좋은 한 입·최고 연속 + 맛
    SCORE: { base: 100, perTier: 40, speed: 2.5, perfect: 15, good: 5, combo: 6, taste: 60 },
    // 뜨끈함: 데기 직전(HEAT.burnTemp)에 가까울수록 한 입에 점수를 더 준다. 식혀서 안전하게 먹으면 0, 아슬아슬하면 최대 max 점.
    //   from 도 아래는 0, burnTemp 에서 최대. 넘으면 데는 게이지가 찬다(위험). 찬 음식은 거꾸로(차가울수록).
    HOT: { from: 44, max: 30, curve: 1.6 },
    // 판 중에만 나오는 보상(가게 물건과 함께 후보가 된다)
    BOONS: [
      { id: 'pickle3', at: 0, name: '단무지 한 접시', desc: '단무지 +3', mod: { pickles: 3 } },
      { id: 'slow', at: 0,    name: '천천히 붇는 면', desc: '면이 늦게 붇는다', mod: { soggy: 1.3 } },
      // 2026-12-01 첫 아이템 묶음(두 번째 AI 안): 뜨거움 계열 하나를 끝까지 + 사용형 하나. 첫 시험판은 후보마다 변수 하나만 바꾼다.
      { id: 'ice', at: 0,     name: '얼음 한 조각',   desc: '4: 입 앞의 면을 한 번에 식힌다 (그릇마다 2번)', mod: { ice: 2 } },
      { id: 'sauce', at: 1,   name: '불닭 소스',      desc: '면이 10도 더 뜨겁다', mod: { hot: 10 } },
      { id: 'pickler', at: 1, name: '단무지 장인',    desc: '단무지를 먹은 다음 한 입은 뜨끈 점수 2배', mod: { pickleHot: 1 } },
      // 대가가 있는 보상: 판을 위험하게 만드는 대신 점수나 돈을 더 준다(cost 는 카드에 붉게 보인다)
      { id: 'double', at: 2,  name: '곱빼기',         desc: '점수 1.3배',      cost: '양 1.3배',          mod: { portion: 1.3, scoreMul: 1.3 } },
      { id: 'spicy', at: 2,   name: '불맛 추가',      desc: '점수 1.25배',     cost: '국물 +7도',         mod: { hot: 7, scoreMul: 1.25 } },
      { id: 'rush', at: 4,    name: '빨리빨리',       desc: '빠르기 점수 2배', cost: '면이 빨리 붇는다',  mod: { soggy: 0.8, speedMul: 2 } },
      { id: 'artisan', at: 4, name: '한 입 장인',     desc: '완벽 점수 2배',   cost: '좋다는 0점',        mod: { perfectMul: 2, goodMul: 0 } },
      { id: 'regular', at: 3, name: '단골 할인',      desc: '판 끝 돈 1.5배',  cost: '점수 0.9배',        mod: { coinMul: 1.5, scoreMul: 0.9 } },
      { id: 'lava', at: 2,    name: '용암 면치기',    desc: '데도록 뜨겁게 먹어도 뜨끈 점수를 2배로 준다', cost: '혀는 그대로 찬다', mod: { lava: 1 } },
      { id: 'lazy', at: 3,    name: '느긋하게',       desc: '면이 아주 늦게 붇는다', cost: '점수 0.85배', mod: { soggy: 1.5, scoreMul: 0.85 } }
    ],          // 한 번에 쓸 수 있는 물건 수. 그릇과 그날 상태를 보고 골라야 한다

    // ---------- 그날의 상태: 같은 음식도 시도마다 다르게 나온다 ----------
    // 그릇마다 나올 수 있는 상태가 다르다(LEVELS.pool). 시작할 때 둘을 뽑는다. 뒤쪽 그릇일수록 세게, 나쁜 쪽으로 나올 확률이 높다(k = 0.6 + tier*0.12, 나쁜 쪽 확률 0.35 + tier*0.07).
    // hard/easy: [꼬리표, 바뀌는 값]. mu 마찰, mass 무게, breakN 끊김 한계, soggy 붇는 때, tau 식는 빠르기, temp 국물 온도(도),
    //            strands 양, garnish 고명 수, gloss 윤기(보이는 것)
    VARIANTS: [
      { id: 'oil',     hard: ['기름 넉넉', { mu: -0.16, gloss: 0.5 }],            easy: ['담백하다', { mu: 0.12, gloss: -0.3 }] },
      { id: 'visc',    hard: ['국물 걸쭉', { mass: 0.18, tau: 0.25 }],            easy: ['국물 맑다', { mass: -0.08, tau: -0.1 }] },
      { id: 'firm',    hard: ['푹 익은 면', { breakN: -0.2, soggy: -0.15 }],      easy: ['꼬들한 면', { breakN: 0.25, soggy: 0.15 }] },
      { id: 'heat',    hard: ['펄펄 끓는다', { temp: 5 }],                         easy: ['한 김 식었다', { temp: -6 }] },
      { id: 'portion', hard: ['양이 많다', { strands: 0.14 }],                     easy: ['양이 적다', { strands: -0.1 }] },
      { id: 'topping', hard: ['고명 듬뿍', { garnish: 1.0, mass: 0.05 }],          easy: ['고명 조금', { garnish: -0.5 }] }
    ],

    PENALTY: { spillPct: 5, burn: 3, cough: 3, choke: 4 },

    // 목: 삼킬 때마다 차고(마디당 perNode) 쉬면 내려간다. 가득 차면 목에 걸려 stun 초 동안 아무것도 못 한다.
    THROAT: { perNode: 0.005, decay: 0.55, stun: 2.2, after: 0.35 },      // 삼키는 속도를 올린 만큼 마디당 덜 찬다(초당 차는 양은 그대로)

    // 대회는 차림표에 없다. 몇 그릇 비우고 나면 어느 날 초대장이 온다(after 그릇 수, need 먼저 비웠어야 하는 그릇).
    // 한 번 거절하거나 다녀오면 네 그릇 뒤에 다시 온다. prize 등수별 상금, rivals [이름, 다 먹는 데 걸리는 초],
    // over 그릇 설정 덮어쓰기, noBlow 불어서 식히기 금지, limit 제한 시간(초, 넘기면 실패)
    EVENTS: [
      { id: 'race', title: '동네 빨리 먹기 대회', from: '상가 번영회', blurb: '라면 빨리 먹기. 셋을 이겨라.', level: 'ramen', after: 2, prize: [260, 140, 70],
        rivals: [['먹보 최', 100], ['박 대리', 135], ['김 사장', 185]] },
      { id: 'fire', title: '불라면 대회', from: '불맛 분식', blurb: '끓는 라면. 불기 금지.', level: 'ramen', after: 5, need: 'ramen', prize: [380, 200, 100], over: { brothTemp: 97 }, noBlow: true,
        rivals: [['무쇠 혀 정', 150], ['참을성 윤', 205], ['울보 한', 280]] },
      { id: 'double', title: '곱빼기 도전', from: '시장 국숫집', blurb: '곱빼기를 5분 안에.', level: 'somen', after: 7, need: 'somen', prize: [300], over: { strands: 56 }, limit: 300 }
    ],

    // 곁들임: 단무지는 기본으로 네 쪽 나온다(혀와 목을 조금 달랜다). 물은 가게에서 사야 나온다(데었을 때 바로 가라앉힌다).
    // 국물(3): 한 모금 마시면 목이 풀리고 맛이 오른다. 뜨거우면(burnFrom 도 이상) 혀를 덴다. 그릇마다 sips 모금(파스타는 국물이 없다).
    BROTH: { sips: 6, dur: 0.9, throat: 0.55, burnFrom: 66, burnPer: 0.025, taste: 24, drop: 0.0016 },
    // ---------- 사람 시험(?test=A|B): 같은 라면에서 한 입 방식 둘을 비교한다 ----------
    // A: 지금 방식(식혀서 먹고, 한 입마다 완벽/좋다 평가). B: 후~ 후루룩 끊기(리부트 기획서 0단계 시제품).
    // B 규칙: 폐(0~1)는 F 로 불면 비고 Space 로 빨면 찬다. 한 번 빠는 동안 들어간 면 길이(cm)가 점수가 되고,
    //   오른쪽 클릭으로 끊어야 확정된다. 폐가 넘치면 콜록 하며 그 면치기 점수를 잃는다. 면 끝까지 다 빨면 저절로 확정되고 완면 보너스.
    //   점수 = cm x (1 + 뜨끈함 0~1) x (1 + cm / lenK). 오래 빨수록 크게 늘지만 그만큼 폐가 찬다(내기).
    //   폐는 들어간 면 길이만큼 찬다(perCm): 다 비우면 약 80cm, 보통 숨(0.5)이면 약 40cm 에서 넘친다. 한 가닥은 29cm.
    //   rateK: B 는 빠는 빠르기를 A 의 0.45배로 늦춘다(130마디/초면 49cm 가 0.7초에 들어가 고를 틈이 없었다).
    SLURP: { rateK: 0.45, perCm: 0.011, lungStart: 0.5, blow: 0.55, suck: 0.04, idle: 0.08, rest: 0.4, segCm: 0.6, lenK: 30, fullBonus: 0.25, coughStun: 1.2, coughLung: 0.55, minCm: 1.2, lostAfter: 1.0 },
    SIDE: { pickle: { x: -0.26, z: -0.10, r: 0.06, n: 4, burn: 0.35, throat: 0.4 }, water: { x: 0.27, z: -0.15, r: 0.055 } }
  };
})(typeof self !== 'undefined' ? self : this);
