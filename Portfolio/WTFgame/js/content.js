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
      { id: 'grip', kind: 'tool',  name: '홈 파인 젓가락', desc: '잘 안 미끄러진다',         price: 150, mod: { mu: 2.5 } },
      { id: 'band', kind: 'body',  name: '손목 안정 밴드', desc: '손이 안 떨린다',               price: 120, mod: { tremor: 0.1 } },
      { id: 'glove', kind: 'body', name: '가벼운 장갑',    desc: '손이 안 출렁인다', price: 180, mod: { steady: 1 } },
      { id: 'tip', kind: 'tool',   name: '고무 손끝',      desc: '잘 안 끊어진다',           price: 130, mod: { breakN: 2.5 } },
      { id: 'fan', kind: 'etc',   name: '탁상 선풍기',    desc: '빨리 식는다',     price: 140, mod: { air: 8 } },
      { id: 'mouth', kind: 'body', name: '큰 입',          desc: '멀리서도 빨린다',          price: 200, mod: { mouth: 1.7 } },
      { id: 'gulp', kind: 'body',  name: '빠른 목넘김',    desc: '빨리 삼킨다',                    price: 220, mod: { rate: 3 } },
      { id: 'lungs', kind: 'body', name: '긴 숨',          desc: '숨이 덜 찬다',     price: 160, mod: { breath: 0.35 } },
      { id: 'wide', kind: 'tool',  name: '넓적 도구',      desc: '넓게 집는다',        price: 240, mod: { wide: 2.5 } },
      { id: 'span', kind: 'body',  name: '큰 손',          desc: '크게 벌린다',        price: 200, mod: { span: 1.75 } },
      { id: 'power', kind: 'body', name: '악력기',         desc: '세게 쥔다',    price: 180, mod: { power: 2.5 } },
      { id: 'water', kind: 'etc', name: '물 한 잔',   desc: '데거나 막히면 마신다 (3번)',  price: 90, mod: { water: 3 } },
      { id: 'apron', kind: 'etc', name: '앞치마',         desc: '흘려도 버틴다',       price: 100, mod: { noSpill: 1 } }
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
    FAIL: { burnWindow: 3.5, chokeWindow: 3.5, spillPct: 18, apronPct: 35, soggyOver: 1.25 },
    // ---------- 솜씨: 잘해질 수 있어야 계속 한다 ----------
    // 한 입마다 평가한다. 완벽한 한 입 = 알맞은 온도(뜨거운 음식 perfectTemp 도 이상에 데지 않게, 찬 음식은 차갑게) + 넉넉한 양(전체의 biteBig) + 흘리지 않기.
    // 연달아 잘 먹으면 연속이 쌓이고, 완벽한 비율만큼 받는 돈이 는다(최대 payBonus). 도장 셋은 그릇마다의 숙련 목표다.
    BITE: { min: 8, biteBig: 0.03, perfectTemp: 48, okHeat: 0.3, perfectHeat: 0.08, payBonus: 0.4, starPerfect: 0.5 },
    LOADOUT: 4,

    // ---------- 한 판(로그라이크) ----------
    // 그릇 일곱 개를 차례로 먹는다. 목숨은 하나. 그릇마다 점수가 쌓이고, 누적 점수가 quota[n] 을 넘어야 다음 그릇으로 간다.
    // 그릇 사이에 셋 중 하나를 고른다(이번 판에만 쓰는 물건). 판이 끝나면 점수 coinPer 점마다 1냥, 완주하면 clearBonus 냥을 더 받는다.
    // 가게 물건은 계속 남는다: 돈을 모아 사면 다음 판을 더 멀리 간다. 이것이 계속할 이유다.
    RUN: { quota: [140, 330, 570, 800, 1040, 1300, 1700], coinPer: 6, clearBonus: 300, choices: 3 },
    // 목표는 봇(흘리지도 데지도 않는 맨손)의 누적 점수의 약 70%: 봇 그릇별 202 271 342 323 352 375 569 → 누적 202 473 815 1138 1490 1865 2434.
    //   사람은 처음에 두세 그릇에서 끝나고, 돈을 모아 물건을 사며 한 그릇씩 더 간다. 맨손 봇이 완주하면 705냥.
    // 그릇 점수: base + perTier*단계 + 빠르기(A 기준보다 1초 빠를 때마다 speed) + 완벽한 한 입·좋은 한 입·최고 연속 + 맛
    SCORE: { base: 100, perTier: 40, speed: 2.5, perfect: 15, good: 5, combo: 6, taste: 60 },
    // 판 중에만 나오는 보상(가게 물건과 함께 후보가 된다)
    BOONS: [
      { id: 'pickle3', name: '단무지 한 접시', desc: '단무지 +3', mod: { pickles: 3 } },
      { id: 'slow',    name: '천천히 붇는 면', desc: '면이 늦게 붇는다', mod: { soggy: 1.3 } },
      { id: 'cool',    name: '얼음 한 조각',   desc: '혀가 빨리 낫는다', mod: { heal: 2 } }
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
    SIDE: { pickle: { x: -0.26, z: -0.10, r: 0.06, n: 4, burn: 0.35, throat: 0.4 }, water: { x: 0.27, z: -0.15, r: 0.055 } }
  };
})(typeof self !== 'undefined' ? self : this);
