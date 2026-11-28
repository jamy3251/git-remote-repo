"""S0 장면 준비: 학습된 ply와 COLMAP 모델에서 플레이용 파일을 만든다.

출력(scene/<이름>/): room.sog, manifest.json
manifest에는 정렬 변환(위 방향, 바닥, 추정 축척), 걸을 수 있는 칸, 시작 위치가 들어간다.

축척은 "촬영 카메라 높이의 중앙값이 CAM_HEIGHT_M"이라는 가정으로 잡은 추정값이다.
A4 축척(X1)이 들어오기 전까지 쓰는 임시 경로다.

사용: python prepare.py <ply> <colmap sparse/0> <이름>
"""
import json
import os
import subprocess
import sys

import numpy as np
import pycolmap
from plyfile import PlyData

CAM_HEIGHT_M = 1.5
CELL_M = 0.1
BODY_BAND_M = (0.35, 1.7)
PLAYER_RADIUS_CELLS = 2
STOOD_RADIUS_CELLS = 3   # 촬영 위치 둘레를 바닥으로 보는 반지름
FLOOR_GAP_CELLS = 3     # 바닥 근거 사이에서 메우는 빈틈
HERE = os.path.dirname(os.path.abspath(__file__))
ST = os.path.join(HERE, "..", "tools", "st", "node_modules", ".bin", "splat-transform.cmd")


def cam_from_world(im):
    c = im.cam_from_world
    return c() if callable(c) else c


def quat_from_matrix(R):
    """회전 행렬 -> (x, y, z, w)."""
    t = np.trace(R)
    if t > 0:
        s = np.sqrt(t + 1.0) * 2
        q = [(R[2, 1] - R[1, 2]) / s, (R[0, 2] - R[2, 0]) / s, (R[1, 0] - R[0, 1]) / s, 0.25 * s]
    else:
        i = int(np.argmax(np.diag(R)))
        j, k = (i + 1) % 3, (i + 2) % 3
        s = np.sqrt(1.0 + R[i, i] - R[j, j] - R[k, k]) * 2
        q = [0, 0, 0, (R[k, j] - R[j, k]) / s]
        q[i] = 0.25 * s
        q[j] = (R[j, i] + R[i, j]) / s
        q[k] = (R[k, i] + R[i, k]) / s
    return [float(v) for v in q]


def dilate(mask, r):
    """반지름 r칸의 원으로 넓힌다."""
    nz, nx = mask.shape
    out = mask.copy()
    for dz in range(-r, r + 1):
        for dx in range(-r, r + 1):
            if dx * dx + dz * dz > r * r:
                continue
            src = mask[max(0, -dz):nz - max(0, dz), max(0, -dx):nx - max(0, dx)]
            out[max(0, dz):nz - max(0, -dz), max(0, dx):nx - max(0, -dx)] |= src
    return out


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    grid_only = "--grid-only" in sys.argv  # SOG 변환을 건너뛰고 칸만 다시 만든다
    ply, model, name = args[:3]
    out = os.path.join(HERE, "scene", name)
    os.makedirs(out, exist_ok=True)

    rec = pycolmap.Reconstruction(model)
    Rs, Cs = [], []
    for im in rec.images.values():
        m = cam_from_world(im).matrix()
        R, t = m[:, :3], m[:, 3]
        Rs.append(R)
        Cs.append(-R.T @ t)
    Rs, Cs = np.array(Rs), np.array(Cs)

    # 위 방향: 카메라 좌표의 +Y가 아래이므로 각 카메라의 -Y축 평균.
    up = -Rs[:, 1, :].mean(0)
    up /= np.linalg.norm(up)
    ref = np.array([1.0, 0, 0]) if abs(up[0]) < 0.9 else np.array([0, 0, 1.0])
    x_axis = ref - up * (ref @ up)
    x_axis /= np.linalg.norm(x_axis)
    z_axis = np.cross(x_axis, up)
    A = np.stack([x_axis, up, z_axis])  # 원본 -> 정렬 좌표(y가 위)

    v = PlyData.read(ply)["vertex"]
    P = np.stack([v["x"], v["y"], v["z"]], 1).astype(np.float64)
    opacity = 1 / (1 + np.exp(-np.asarray(v["opacity"], np.float64)))
    solid = opacity > 0.3

    cam_h = Cs @ up
    h = P[solid] @ up
    # 바닥: 카메라보다 아래에 있는 점들의 높이 분포에서 가장 촘촘한 층.
    below = h[h < np.percentile(cam_h, 5)]
    span = np.percentile(cam_h, 50) - np.percentile(below, 1)
    hist, edges = np.histogram(below, bins=200, range=(np.percentile(below, 1), np.percentile(cam_h, 5)))
    floor_h = float(edges[np.argmax(hist)] + (edges[1] - edges[0]) / 2)
    scale = CAM_HEIGHT_M / float(np.median(cam_h) - floor_h)

    center = np.median(Cs, 0)
    c_al = A @ center
    offset = np.array([-c_al[0] * scale, -floor_h * scale, -c_al[2] * scale])

    def to_world(p):
        return (p @ A.T) * scale + offset

    W = to_world(P[solid])
    cams_w = to_world(Cs)

    # 걸을 수 있는 칸: 몸 높이 구간에 불투명한 점이 모인 칸을 막는다.
    body = W[(W[:, 1] > BODY_BAND_M[0]) & (W[:, 1] < BODY_BAND_M[1])]
    lo = np.floor(cams_w[:, [0, 2]].min(0) - 3.0)
    hi = np.ceil(cams_w[:, [0, 2]].max(0) + 3.0)
    nx, nz = int((hi[0] - lo[0]) / CELL_M), int((hi[1] - lo[1]) / CELL_M)
    ix = ((body[:, 0] - lo[0]) / CELL_M).astype(int)
    iz = ((body[:, 2] - lo[1]) / CELL_M).astype(int)
    ok = (ix >= 0) & (ix < nx) & (iz >= 0) & (iz < nz)
    count = np.zeros((nz, nx), np.int32)
    np.add.at(count, (iz[ok], ix[ok]), 1)
    blocked = count >= 4
    grown = dilate(blocked, PLAYER_RADIUS_CELLS)
    # 바닥이 찍힌 칸만 걸을 수 있다(방 밖으로 새는 것을 막는다).
    fl = W[np.abs(W[:, 1]) < 0.15]
    fx = ((fl[:, 0] - lo[0]) / CELL_M).astype(int)
    fz = ((fl[:, 2] - lo[1]) / CELL_M).astype(int)
    fok = (fx >= 0) & (fx < nx) & (fz >= 0) & (fz < nz)
    floor_count = np.zeros((nz, nx), np.int32)
    np.add.at(floor_count, (fz[fok], fx[fok]), 1)
    has_floor = floor_count >= 2
    # 바닥은 무늬가 없으면 점이 드물게 찍힌다. 촬영자가 서 있던 자리는 바닥으로 보고,
    # 근거 사이의 좁은 빈틈은 메운다(넓힌 뒤 같은 만큼 줄인다).
    cix = ((cams_w[:, 0] - lo[0]) / CELL_M).astype(int).clip(0, nx - 1)
    ciz = ((cams_w[:, 2] - lo[1]) / CELL_M).astype(int).clip(0, nz - 1)
    stood = np.zeros((nz, nx), bool)
    stood[ciz, cix] = True
    has_floor = has_floor | dilate(stood, STOOD_RADIUS_CELLS)
    has_floor = ~dilate(~dilate(has_floor, FLOOR_GAP_CELLS), FLOOR_GAP_CELLS)
    # 시작 위치에서 닿는 칸만 남긴다.
    free = ~grown & has_floor
    start_c = np.median(cams_w, 0)
    sx, sz = int((start_c[0] - lo[0]) / CELL_M), int((start_c[2] - lo[1]) / CELL_M)
    if not free[sz, sx]:
        zz, xx = np.nonzero(free)
        k = np.argmin((zz - sz) ** 2 + (xx - sx) ** 2)
        sz, sx = int(zz[k]), int(xx[k])
    reach = np.zeros_like(free)
    stack = [(sz, sx)]
    reach[sz, sx] = True
    while stack:
        z, x = stack.pop()
        for dz, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            z2, x2 = z + dz, x + dx
            if 0 <= z2 < nz and 0 <= x2 < nx and free[z2, x2] and not reach[z2, x2]:
                reach[z2, x2] = True
                stack.append((z2, x2))
    border = reach[0].any() or reach[-1].any() or reach[:, 0].any() or reach[:, -1].any()

    seed = "%.4f,%.4f,%.4f" % tuple(center)
    sog = os.path.join(out, "room.sog")
    if not grid_only:
        subprocess.run([ST, "-w", "-q", ply, "-N", "-C", "--seed-pos", seed, "-H", "1", sog], check=True)

    # 확인용 그림: 검정=근거 없음, 빨강=막힘, 회색=바닥은 있으나 못 닿음, 초록=걸을 수 있음, 파랑=촬영 위치.
    from PIL import Image
    img = np.zeros((nz, nx, 3), np.uint8)
    img[has_floor] = (70, 70, 70)
    img[grown] = (90, 20, 20)
    img[blocked] = (220, 40, 40)
    img[reach] = (40, 190, 80)
    cx = ((cams_w[:, 0] - lo[0]) / CELL_M).astype(int).clip(0, nx - 1)
    cz = ((cams_w[:, 2] - lo[1]) / CELL_M).astype(int).clip(0, nz - 1)
    img[cz, cx] = (60, 120, 255)
    Image.fromarray(img).resize((nx * 6, nz * 6), Image.NEAREST).save(os.path.join(out, "walk.png"))

    manifest = {
        "name": name,
        "splat": "room.sog",
        "transform": {
            "rotation": quat_from_matrix(A),
            "scale": scale,
            "position": [float(o) for o in offset],
        },
        "scale_source": "추정: 촬영 카메라 높이 중앙값을 %.1fm로 가정" % CAM_HEIGHT_M,
        "walk": {
            "cell": CELL_M,
            "origin": [float(lo[0]), float(lo[1])],
            "nx": nx,
            "nz": nz,
            "rows": ["".join("1" if c else "0" for c in row) for row in reach],
            "leaks_to_border": bool(border),
        },
        "start": {"x": float(lo[0] + (sx + 0.5) * CELL_M), "z": float(lo[1] + (sz + 0.5) * CELL_M), "eye": 1.55},
        "stats": {
            "gaussians": int(v.count),
            "scale": scale,
            "walkable_m2": float(reach.sum() * CELL_M * CELL_M),
            "room_span_m": [float(s) for s in (cams_w.max(0) - cams_w.min(0))],
        },
    }
    with open(os.path.join(out, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False)
    print(json.dumps(manifest["stats"], ensure_ascii=False), "leaks", border, "sog MB %.1f" % (os.path.getsize(sog) / 1e6))


if __name__ == "__main__":
    main()
