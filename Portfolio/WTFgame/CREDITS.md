# 크레딧

## 배경 음악

두 곡 모두 OpenGameArt에 CC0(퍼블릭 도메인 기증)로 올라온 음원이며, 2026-11-23에 각 페이지의 라이선스 표기를 확인하고 받았다.
CC0는 출처 표시 의무가 없지만 여기에 적어 둔다.

| 파일 | 곡 | 만든 이 | 라이선스 | 출처 |
|---|---|---|---|---|
| `audio/slow-stride.ogg` (플레이 중) | Slow Stride | isaiah658 | CC0 1.0 | https://opengameart.org/content/slow-stride |
| `audio/ambient-loop.ogg` (차림표) | Ambient Relaxing Loop | isaiah658 | CC0 1.0 | https://opengameart.org/content/ambient-relaxing-loop |

## 효과음

전부 `js/audio.js`에서 Web Audio로 합성한다. 외부 음원 없음.

## 라이브러리

- Three.js r159 (`js/vendor/three.min.js`), MIT License, https://threejs.org

## 그림과 모델

식탁·그릇·국물·면·소품은 전부 코드로 만든다(`js/render.js`). 외부 이미지나 모델 없음.

## 환경광과 재질

Poly Haven(https://polyhaven.com)의 자료이며 모두 CC0입니다. `js/assets.js`에 담겨 있습니다.

| 쓰는 곳 | 자료 | 종류 |
|---|---|---|
| 주변 반사와 배경 | warm_restaurant_night | HDRI (1k) |
| 식탁 상판 | wood_table_001 | 재질 (색·요철·거칠기, 1k) |
| 깔개 | rough_linen | 재질 (색·요철, 512로 줄임) |
