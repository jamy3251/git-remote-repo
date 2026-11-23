// 디자이너가 만질 노브는 전부 여기. 물리 수치의 근거는 spike/FINDINGS.md.
(function (root) {
  'use strict';
  var WTF = root.WTF = root.WTF || {};

  WTF.Content = {
    BOWL: { R: 0.10, rim: 0.075 },         // 국물 높이는 그릇마다 다르다 (LEVELS.broth)
    STICK: { len: 0.22, r: 0.003 },
    FORK: { len: 0.05, r: 0.003, gap: 0.014, handle: 0.17 },

    // 면: 물리 크기(마디 간격 6mm, 반지름 3mm)는 전 종 공통. drawW/drawT 는 보이는 단면의 반폭·반두께.
    NOODLES: {
      ramen:    { name: '라면',          mass: 4.0e-5, bend: 0.15, mu: 0.45, breakN: 0.50, buoy: 0.85, color: 0xf0cf7c, drawW: 0.0022, drawT: 0.0022, curl: 0.0013 },
      somen:    { name: '잔치국수',      mass: 2.5e-5, bend: 0.05, mu: 0.22, breakN: 0.18, buoy: 0.85, color: 0xf6f1e4, drawW: 0.0017, drawT: 0.0017 },
      // 파스타 굽힘 0.35 는 스파이크에서 더미가 1.3배 늘어난 채 끼었다 → 0.2.
      pasta:    { name: '토마토 파스타', mass: 5.0e-5, bend: 0.20, mu: 0.18, breakN: 0.80, buoy: 0.0,  color: 0xecc56a, drawW: 0.0019, drawT: 0.0019 },
      himokawa: { name: '히모카와 우동', mass: 1.6e-4, bend: 0.10, mu: 0.30, breakN: 0.60, buoy: 0.80, color: 0xf3ecd9, drawW: 0.0075, drawT: 0.0012 }
    },

    // 등급 뜻: S = 집는 양 아이템까지 써야 닿는다(12종 봇 기록과 9종 봇 기록의 중간), A = 처음 9종으로 닿는다(9종 봇 기록의 1.25~1.4배),
    //          B = 맨손으로 무난히 깬다(맨손 봇 기록의 가장 느린 값 + 조금). 벌점이 더해진 시간으로 판정한다.
    // 등급 기준(초)은 사람 기록 없이 잡은 임시값이다. 기준은 자동 플레이 기록에서 잡았다(맨손 → 아이템 전부):
    // 라면 5:23 → 2:47, 잔치국수 6:33 → 2:27, 파스타 7:24 → 2:47, 히모카와 4:33 → 2:04 (벌점 전 시간). S 는 아이템을 써야 닿는 선.
    // 집는 양 아이템(wide, span, power)까지 전부 쓰면 라면 1:20, 잔치국수 1:31, 파스타 1:58, 히모카와 1:20.
    // 맨손 라면은 같은 설정으로 다시 돌려도 4:23~5:23 으로 흔들린다(원인 미확인). 한 번 잰 값으로 기준을 좁게 잡지 말 것.
    // 아이템 수치가 약했을 때(마찰 1.6, 끊김 1.6, 삼킴 1.7 등)는 전부 써도 1.4~1.9배였다 → 지금 수치로 1.9~2.7배.
    // 완주 기준(done)이 0.92 일 때는 마지막 5% 를 건지는 데 전체 시간의 절반이 들었다 → 0.88. index.html?demo=fast&level=이름 으로 자동 플레이 기록을 다시 잴 수 있다.
    ORDER: ['ramen', 'somen', 'pasta', 'himokawa'],
    LEVELS: {
      ramen: {
        title: '라면', blurb: '곱슬해서 잘 잡힌다. 대신 아주 뜨겁다.', type: 'ramen', tool: 'sticks',
        strands: 60, nodes: 32, broth: 0.032, brothTemp: 88, done: 0.88, pay: 1.0,
        soup: { c0: '#c46a1e', c1: '#8f3f12', oil: 'rgba(255,190,90,', opacity: 0.7 }, garnish: { color: 0x6fa83a, count: 46 },
        grades: [['S', 120], ['A', 210], ['B', 330], ['C', 1e9]]
      },
      somen: {
        title: '잔치국수', blurb: '가늘고 미끄럽다. 조금만 세게 쥐어도 끊어진다.', type: 'somen', tool: 'sticks',
        strands: 60, nodes: 32, broth: 0.034, brothTemp: 80, done: 0.88, pay: 1.3,
        soup: { c0: '#d8b566', c1: '#a8853c', oil: 'rgba(255,240,190,', opacity: 0.5 }, garnish: { color: 0x5f9a34, count: 60 },
        grades: [['S', 130], ['A', 210], ['B', 420], ['C', 1e9]]
      },
      pasta: {
        title: '토마토 파스타', blurb: '젓가락 대신 포크. 꽂고, 돌려 감아서, 든다.', type: 'pasta', tool: 'fork',
        strands: 50, nodes: 32, broth: 0.018, brothTemp: 72, done: 0.88, pay: 1.6,
        soup: { c0: '#b3261a', c1: '#7c1410', oil: 'rgba(255,120,60,', opacity: 0.92 },
        grades: [['S', 150], ['A', 220], ['B', 470], ['C', 1e9]]
      },
      himokawa: {
        title: '히모카와 우동', blurb: '손바닥만큼 넓고 무겁다. 꽉 쥐지 않으면 주르륵 흘러내린다.', type: 'himokawa', tool: 'sticks',
        strands: 30, nodes: 32, broth: 0.024, brothTemp: 85, done: 0.88, pay: 2.0,
        soup: { c0: '#7a5630', c1: '#4a3018', oil: 'rgba(230,190,130,', opacity: 0.72 }, garnish: { color: 0x79ad45, count: 34 },
        grades: [['S', 110], ['A', 170], ['B', 290], ['C', 1e9]]
      }
    },

    // 아이템은 게임을 건너뛰지 않는다. 법칙의 변수 하나만 바꾼다.
    // mod 키: mu 마찰, tremor 손 떨림, steady 손 관성 제거, breakN 끊김 한계, air 식는 속도,
    //         mouth 입 크기, rate 삼키는 속도, breath 숨 소모, noSpill 흘림 벌점 없음,
    //         wide 도구 폭, span 벌어지는 너비, power 조임력 한계와 차오르는 속도
    // 한 번에 집는 양은 (도구 폭 × 벌린 너비 × 잠긴 길이) 안의 면이고, 그걸 들고 버티는 건 조임력이다.
    // 앞의 일곱 가지만으로는 한 번에 두 가닥 분량(약 56마디)만 입에 들어갔다 → wide, span, power 를 추가.
    ITEMS: [
      { id: 'grip',  name: '홈 파인 젓가락', desc: '젓가락과 포크의 마찰 2.5배',         price: 150, mod: { mu: 2.5 } },
      { id: 'band',  name: '손목 안정 밴드', desc: '손 떨림이 10분의 1로',               price: 120, mod: { tremor: 0.1 } },
      { id: 'glove', name: '가벼운 장갑',    desc: '손이 늦게 따라오다 지나치지 않는다', price: 180, mod: { steady: 1 } },
      { id: 'tip',   name: '고무 손끝',      desc: '면이 끊어지는 한계 2.5배',           price: 130, mod: { breakN: 2.5 } },
      { id: 'fan',   name: '탁상 선풍기',    desc: '들어 올린 면이 8배 빨리 식는다',     price: 140, mod: { air: 8 } },
      { id: 'mouth', name: '큰 입',          desc: '면이 빨려 오는 거리 1.7배',          price: 200, mod: { mouth: 1.7 } },
      { id: 'gulp',  name: '빠른 목넘김',    desc: '삼키는 속도 3배',                    price: 220, mod: { rate: 3 } },
      { id: 'lungs', name: '긴 숨',          desc: '빨고 불 때 숨이 3분의 1만 든다',     price: 160, mod: { breath: 0.35 } },
      { id: 'wide',  name: '넓적 도구',      desc: '젓가락과 포크 살의 폭 2.5배',        price: 240, mod: { wide: 2.5 } },
      { id: 'span',  name: '큰 손',          desc: '도구가 1.75배 넓게 벌어진다',        price: 200, mod: { span: 1.75 } },
      { id: 'power', name: '악력기',         desc: '조임력 한계와 조이는 속도 2.5배',    price: 180, mod: { power: 2.5 } },
      { id: 'apron', name: '앞치마',         desc: '흘린 면에 벌점이 붙지 않는다',       price: 100, mod: { noSpill: 1 } }
    ],

    PAY: { S: 130, A: 100, B: 70, C: 45, pure: 1.5 },   // 등급별 보수. pure: 아이템 없이 깼을 때 배수.

    HAND: {
      spring: 60, damp: 7,                // 덜 감쇠된 스프링: 늦게 따라오고 지나친다
      steadySpring: 160, steadyDamp: 26,  // 가벼운 장갑: 임계 감쇠에 가깝게
      // 떨림: 스파이크의 3.5mm·5~10Hz 는 "손이 너무 떨린다"는 의견을 받았다 → 1.2mm·1~3Hz.
      tremor: 0.0012, tremorFreq: [7, 17, 6, 15, 11],
      wheel: 0.06, wheelDrag: 2.5,        // 휠은 속도를 준다: 멈추려면 반대로 굴려야 한다
      yawRate: 1.6, pitch: 50 * Math.PI / 180,
      gapOpen: 0.02, closeRate: 0.07, openRate: 0.12,
      forceRate: 0.7, forceMax: 2.0,      // 조임력은 누르고 있는 동안 차오른다
      spinRate: 7, windForce: 0.35, forkPitch: 68 * Math.PI / 180,   // 포크: 한 바퀴 감을 때마다 0.35 N
      xRange: 0.17, zMin: -0.12, zMax: 0.22, yMax: 0.34
    },

    HEAD: {
      // 허리를 편 자세 → 그릇에 다가간 자세. 다가간 자세의 입은 그릇 안쪽 위(z 0.07)여야 한다:
      // close 가 [0,0.25,0.17] 일 때는 입이 그릇 밖에 있어 봇 시험에서 놓친 면의 17% 가 식탁에 떨어졌다.
      up: [0, 0.42, 0.40], close: [0, 0.27, 0.06],
      leanRate: 0.9, sideRate: 0.14, sideMax: 0.08, smooth: 5,
      mouthLocal: [0, -0.035, -0.09]      // 카메라 기준 입 위치: 화면 아래쪽 가운데로 보인다
    },

    MOUTH: { pullR: 0.05, eatR: 0.013, pull: 60, rate: 40 },   // rate: 초당 삼키는 마디 수

    HEAT: {
      ambient: 25, air: 0.12, blowK: 1.2,   // 88도 면이 그냥 두면 4초쯤, 불면 0.5초쯤에 먹을 만해진다
      burnTemp: 62, perDegree: 0.0031,      // 뜨거운 마디 하나가 화상 게이지에 주는 양(1도당)
      decay: 0.15, stun: 1.5, after: 0.4
    },

    BREATH: { suck: 0.22, blow: 0.30, regen: 0.35, stun: 1.5, after: 0.35 },

    SPILL: { grace: 1.0 },                  // 식탁에 닿은 면은 1초 뒤 버려진다

    PENALTY: { spillPct: 5, burn: 3, cough: 3 }   // 초 단위 벌점
  };
})(typeof self !== 'undefined' ? self : this);
