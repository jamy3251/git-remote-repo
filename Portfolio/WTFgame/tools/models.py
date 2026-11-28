# 음식과 도구 모델을 Blender로 만들어 js/models.js 로 내보낸다.
#   "C:/Program Files (x86)/Steam/steamapps/common/Blender/blender.exe" -b -P tools/models.py
# 좌표: Blender 는 Z 가 위, 게임(three.js)은 Y 가 위다. 내보낼 때 (x, y, z) -> (x, z, -y) 로 바꾼다.
# 납작한 건더기는 Blender 의 XY 평면에 눕혀 만들고, 도구는 Z 축을 따라 세워 만든다(끝이 z=0).
# 무늬(차슈의 비계, 어묵의 분홍 테)는 게임 쪽에서 그림으로 입힌다. 여기서는 모양과, 위에서 내려다본 UV 만 만든다.
import bpy, bmesh, math, base64, struct, os, random

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'js', 'models.js')
random.seed(7)


def make(name, verts, faces, subsurf=0, bevel=0.0, solidify=0.0):
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    me.update()
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    for p in me.polygons:
        p.use_smooth = True
    if solidify:
        m = ob.modifiers.new('solid', 'SOLIDIFY'); m.thickness = solidify; m.offset = 0
    if bevel:
        m = ob.modifiers.new('bevel', 'BEVEL'); m.width = bevel; m.segments = 2; m.limit_method = 'ANGLE'
    if subsurf:
        m = ob.modifiers.new('sub', 'SUBSURF'); m.levels = subsurf; m.render_levels = subsurf
    return ob


def loft(rings, cap_start=True, cap_end=True, closed=True):
    """rings: 같은 점 수의 고리 목록. 이웃 고리를 사각형으로 잇는다."""
    verts, faces, n = [], [], len(rings[0])
    for r in rings:
        verts += r
    for i in range(len(rings) - 1):
        for j in range(n if closed else n - 1):
            a, b = i * n + j, i * n + (j + 1) % n
            faces.append((a, b, b + n, a + n))
    if cap_start:
        faces.append(tuple(reversed(range(n))))
    if cap_end:
        faces.append(tuple(range((len(rings) - 1) * n, len(rings) * n)))
    return verts, faces


def grid(nu, nv, f, flip=False):
    verts = [f(i / nu, j / nv) for j in range(nv + 1) for i in range(nu + 1)]
    faces = []
    for j in range(nv):
        for i in range(nu):
            a = j * (nu + 1) + i
            q = (a, a + 1, a + nu + 2, a + nu + 1)
            faces.append(tuple(reversed(q)) if flip else q)   # flip: 면이 뒤집혀 보일 때
    return verts, faces


def slab(outline, h, bump=0.0, n_in=4):
    """outline(theta)->(x, y) 인 납작한 조각. 가장자리는 둥글리고 윗면은 살짝 울퉁불퉁하게."""
    N = 28
    pts = [outline(2 * math.pi * k / N) for k in range(N)]
    cx = sum(p[0] for p in pts) / N; cy = sum(p[1] for p in pts) / N
    def ring(s, z, noise=0.0):
        return [(cx + (p[0] - cx) * s, cy + (p[1] - cy) * s, z + (random.uniform(-noise, noise) if noise else 0)) for p in pts]
    rings = [ring(0.45, 0), ring(0.9, 0), ring(1.0, h * 0.22), ring(1.0, h * 0.78), ring(0.9, h)]
    for k in range(1, n_in + 1):
        rings.append(ring(0.9 * (1 - k / (n_in + 1)), h, bump))
    v, f = loft(rings, cap_start=True, cap_end=True)
    return v, f


def bar(sections, seg=8):
    """sections: (cx, cy, z, 반폭 x, 반두께 y). 둥근 사각 단면을 Z 방향으로 잇는다."""
    rings = []
    for (cx, cy, z, hw, ht) in sections:
        rings.append([(cx + hw * math.copysign(abs(math.cos(a)) ** 0.6, math.cos(a)),
                       cy + ht * math.copysign(abs(math.sin(a)) ** 0.6, math.sin(a)), z)
                      for a in [2 * math.pi * k / seg for k in range(seg)]])
    return loft(rings)


def join(parts):
    verts, faces = [], []
    for v, f in parts:
        o = len(verts); verts += v; faces += [tuple(i + o for i in q) for q in f]
    return verts, faces


objs = {}

# ---------- 반숙 달걀 반쪽: 흰자(아래는 둥글고 자른 면은 평평), 노른자(볼록) ----------
A, B = 0.026, 0.0195
def egg_r(t): return B * math.sin(t) * (1 + 0.16 * math.cos(t))
shell = grid(28, 14, lambda u, v: (A * math.cos(u * math.pi), egg_r(u * math.pi) * math.cos(math.pi + v * math.pi), egg_r(u * math.pi) * math.sin(math.pi + v * math.pi)), flip=True)
face = grid(28, 10, lambda u, v: (A * math.cos(u * math.pi), egg_r(u * math.pi) * (1 - 2 * v), 0.0007 * math.sin(u * math.pi) * math.sin(v * math.pi)))
objs['egg_white'] = make('egg_white', *join([shell, face]))
yolk = grid(20, 8, lambda u, v: (0.004 + 0.0112 * (v) * math.cos(u * 2 * math.pi), 0.0102 * (v) * math.sin(u * 2 * math.pi), 0.0006 + 0.0028 * (1 - v * v) ** 0.6), flip=True)
objs['egg_yolk'] = make('egg_yolk', *yolk)

# ---------- 차슈: 돌돌 만 삼겹을 썬 조각. 테두리가 고르지 않다 ----------
ph = [random.uniform(0, 6.28) for _ in range(3)]
objs['chashu'] = make('chashu', *slab(lambda t: ((0.031 + 0.0025 * math.sin(2 * t + ph[0]) + 0.0015 * math.sin(5 * t + ph[1])) * math.cos(t),
                                                 (0.027 + 0.002 * math.sin(3 * t + ph[2])) * math.sin(t)), 0.0055, bump=0.0004), subsurf=2)

# ---------- 나루토마키: 가장자리가 물결친 어묵 ----------
objs['naruto'] = make('naruto', *slab(lambda t: ((0.0165 + 0.0011 * math.cos(14 * t)) * math.cos(t), (0.0165 + 0.0011 * math.cos(14 * t)) * math.sin(t)), 0.0042), subsurf=1)

# ---------- 어묵(가마보코): 반달 모양 ----------
def kama(t):
    x, y = 0.0185 * math.cos(t), 0.0185 * math.sin(t)
    return (x, max(y, -0.0015) if y < 0 else y * 1.05)
objs['kamaboko'] = make('kamaboko', *slab(kama, 0.0055), subsurf=2)

# ---------- 김: 살짝 휘고 우글거린 얇은 판 ----------
def nori(u, v):
    x = (u - 0.5) * 0.044; y = (v - 0.5) * 0.056
    z = 0.006 * (1 - (2 * u - 1) ** 2) * (0.4 + 0.6 * v) + 0.0006 * math.sin(u * 23 + v * 7) * math.sin(v * 17)
    return (x, y, z)
objs['nori'] = make('nori', *grid(14, 18, nori), solidify=0.00045)

# ---------- 바질 잎: 가운데 잎맥이 접히고 끝이 말린다 ----------
def leaf(u, v):
    w = 0.0095 * math.sin(min(1, v * 1.06) * math.pi) ** 0.75 * (1 - 0.25 * v)
    x = (2 * u - 1) * w; y = v * 0.036
    z = 0.0022 * abs(2 * u - 1) ** 1.3 * (w / 0.0095) + 0.004 * v * v - 0.0016 * math.sin(v * math.pi) + 0.0003 * math.sin(u * 9) * math.sin(v * 14)
    return (x, y, z)
objs['basil'] = make('basil', *grid(12, 20, leaf), solidify=0.00035)

# ---------- 포크: 살 네 개와 어깨(머리), 손잡이. 끝이 z=0, 살은 z=0.05 까지 ----------
parts = []
for i in range(4):
    cx = (i - 1.5) * 0.014 / 3
    secs = []
    for k in range(9):
        z = 0.052 * k / 8; curl = 0.0045 * (1 - z / 0.06) ** 2
        secs.append((cx, curl, z, 0.0006 + 0.0007 * min(1, z / 0.02), 0.0005 + 0.0004 * min(1, z / 0.02)))
    parts.append(bar(secs))
head = []
for k in range(8):
    z = 0.049 + 0.026 * k / 7; s = k / 7
    head.append((0, 0.0045 * max(0, 1 - z / 0.06) ** 2 + 0.0012 * s, z, 0.0083 * (1 - s) ** 1.6 + 0.0026, 0.0009 + 0.0004 * s))
parts.append(bar(head, seg=12))
objs['fork_head'] = make('fork_head', *join(parts), subsurf=1)
handle = []
for k in range(14):
    s = k / 13; z = 0.072 + 0.16 * s
    handle.append((0, 0.0012 + 0.006 * s * s, z, 0.0026 + 0.0030 * math.sin(min(1, s * 1.15) * math.pi * 0.62), 0.0013 + 0.0006 * s))
objs['fork_handle'] = make('fork_handle', *bar(handle, seg=12), subsurf=1)

# ---------- 젓가락: 손잡이 쪽은 네모나고 끝은 둥글다. 가운데가 원점, 길이 0.22 ----------
def stick_ring(z, r, sq):
    out = []
    for k in range(16):
        a = 2 * math.pi * k / 16; c, s = math.cos(a), math.sin(a); e = 2 / (2 + 3 * sq)
        out.append((r * math.copysign(abs(c) ** e, c), r * math.copysign(abs(s) ** e, s), z))
    return out
rings = []
for k in range(25):
    s = k / 24; z = -0.11 + 0.22 * s
    rings.append(stick_ring(z, 0.0018 + 0.0015 * s ** 0.9, 0.55 * max(0, (s - 0.35) / 0.65)))   # 손잡이 끝이 굵고 네모나면 눈앞에서 나무토막처럼 보였다
rings = [stick_ring(-0.1106, 0.0011, 0)] + rings + [stick_ring(0.1104, 0.0028, 0.55)]
objs['chopstick'] = make('chopstick', *loft(rings))


# ---------- 사람: 식탁에 앉아 그릇 위로 몸을 숙인 자세 (시작 연출에서 등 뒤로 보인다) ----------
# 뼈대(점과 선)에 굵기를 주고 Skin + Subdivision 으로 살을 붙인다. 좌표는 게임 기준(x 오른쪽, y 위, z 앞=사람 쪽)으로 적고 Blender 좌표로 바꾼다.
def G(x, y, z): return (x, -z, y)

def skinned(name, pts, edges, radii, root=0, sub=2):
    me = bpy.data.meshes.new(name); me.from_pydata([G(*p) for p in pts], edges, []); me.update()
    ob = bpy.data.objects.new(name, me); bpy.context.scene.collection.objects.link(ob)
    for o in bpy.context.scene.objects: o.select_set(False)
    ob.select_set(True); bpy.context.view_layer.objects.active = ob
    bpy.ops.object.modifier_add(type='SKIN')
    sv = me.skin_vertices[0].data
    for i, r in enumerate(radii):
        sv[i].radius = r if isinstance(r, tuple) else (r, r); sv[i].use_root = (i == root)
    m = ob.modifiers.new('sub', 'SUBSURF'); m.levels = sub; m.render_levels = sub
    ob.modifiers['Skin'].use_smooth_shade = True
    return ob

# 윗옷: 골반 → 허리 → 가슴 → 목 밑, 어깨에서 팔꿈치까지
objs['p_shirt'] = skinned('p_shirt',
    [(0, -0.20, 0.71), (0, -0.03, 0.63), (0, 0.15, 0.50), (0, 0.265, 0.385),
     (-0.20, 0.235, 0.405), (-0.255, 0.085, 0.335), (0.20, 0.235, 0.405), (0.255, 0.085, 0.335)],
    [(0, 1), (1, 2), (2, 3), (3, 4), (4, 5), (3, 6), (6, 7)],
    [(0.165, 0.115), (0.155, 0.105), (0.185, 0.115), (0.10, 0.075), (0.068, 0.068), (0.052, 0.052), (0.068, 0.068), (0.052, 0.052)])
# 살: 목과 머리, 아래팔과 손
objs['p_skin'] = skinned('p_skin',
    [(0, 0.275, 0.375), (0, 0.315, 0.295), (0, 0.365, 0.215), (0, 0.395, 0.185),
     (-0.255, 0.085, 0.335), (-0.195, 0.045, 0.175), (-0.150, 0.045, 0.085),
     (0.255, 0.085, 0.335), (0.195, 0.045, 0.175), (0.150, 0.050, 0.085)],
    [(0, 1), (1, 2), (2, 3), (4, 5), (5, 6), (7, 8), (8, 9)],
    [0.044, 0.040, (0.082, 0.094), (0.070, 0.078), 0.046, 0.036, (0.040, 0.026), 0.046, 0.036, (0.040, 0.026)])
# 바지와 신: 엉덩이 → 무릎 → 발목 → 발끝
objs['p_pants'] = skinned('p_pants',
    [(0, -0.22, 0.72), (-0.105, -0.25, 0.64), (-0.125, -0.265, 0.33), (-0.125, -0.67, 0.36), (-0.125, -0.705, 0.26),
     (0.105, -0.25, 0.64), (0.125, -0.265, 0.33), (0.125, -0.67, 0.36), (0.125, -0.705, 0.26)],
    [(0, 1), (1, 2), (2, 3), (3, 4), (0, 5), (5, 6), (6, 7), (7, 8)],
    [(0.16, 0.10), 0.088, 0.066, 0.046, (0.046, 0.034), 0.088, 0.066, 0.046, (0.046, 0.034)])
# 머리카락: 머리 위와 뒤를 덮는 덮개. 가장자리를 들쭉날쭉하게 해 가발처럼 보이지 않게 한다.
def hair(u, v):
    th = u * 2 * math.pi + math.pi; ph = v * 2.15         # 이음매(u=0)는 얼굴 쪽에 둔다: 뒤통수에 두면 가르마처럼 줄이 갔다                      # 정수리(0)에서 목덜미 쪽으로
    back = max(0.0, math.cos(th))                             # +1 이 뒤통수(게임 z+)
    reach = 0.62 + 0.38 * back + 0.05 * math.sin(th * 9) * v  # 앞은 짧고 뒤는 길다
    a = ph * reach; r = 0.092 + 0.006 * math.sin(th * 5 + v * 3)
    x = math.sin(a) * math.sin(th) * r * 0.97; z = math.sin(a) * math.cos(th) * r * 1.04; y = math.cos(a) * r * 1.02
    return G(x, 0.378 + y, 0.207 + z)
objs['p_hair'] = make('p_hair', *grid(40, 18, hair), solidify=0.006, subsurf=1)

# ---------- 내보내기 ----------
def export(ob):
    dg = bpy.context.evaluated_depsgraph_get()
    ev = ob.evaluated_get(dg)
    me = ev.to_mesh()
    me.calc_loop_triangles()
    try:
        normals = [tuple(n.vector) for n in me.corner_normals]
    except Exception:
        normals = [tuple(l.normal) for l in me.loops]
    xs = [v.co.x for v in me.vertices]; ys = [v.co.y for v in me.vertices]
    x0, x1, y0, y1 = min(xs), max(xs), min(ys), max(ys)
    key, pos, nor, uv, idx = {}, [], [], [], []
    for tri in me.loop_triangles:
        for li in tri.loops:
            vi = me.loops[li].vertex_index; n = normals[li]
            k = (vi, round(n[0], 2), round(n[1], 2), round(n[2], 2))
            if k not in key:
                key[k] = len(pos) // 3
                co = me.vertices[vi].co
                pos += [co.x, co.z, -co.y]; nor += [n[0], n[2], -n[1]]
                uv += [(co.x - x0) / (x1 - x0 or 1), (co.y - y0) / (y1 - y0 or 1)]
            idx.append(key[k])
    ev.to_mesh_clear()
    b64 = lambda fmt, arr: base64.b64encode(struct.pack('<%d%s' % (len(arr), fmt), *arr)).decode()
    return {'p': b64('f', pos), 'n': b64('b', [max(-127, min(127, int(round(c * 127)))) for c in nor]),
            'u': b64('H', [max(0, min(65535, int(round(c * 65535)))) for c in uv]), 'i': b64('H', idx), 'verts': len(pos) // 3, 'tris': len(idx) // 3}

out = ["// tools/models.py 가 Blender 로 만들어 낸 파일. 손으로 고치지 말고 스크립트를 고쳐 다시 만든다.",
       "// p: 위치(Float32 xyz), n: 법선(Int8 xyz, /127), u: 위에서 본 UV(Uint16, /65535), i: 삼각형 번호(Uint16)",
       "(function (root) {", "  var WTF = root.WTF = root.WTF || {};", "  WTF.Models = {"]
rows = []
for name, ob in objs.items():
    d = export(ob)
    assert d['verts'] < 65536, name
    print('MODEL %-12s verts %5d tris %5d' % (name, d['verts'], d['tris']))
    rows.append("    %s: { p: '%s', n: '%s', u: '%s', i: '%s' }" % (name, d['p'], d['n'], d['u'], d['i']))
out.append(",\n".join(rows)); out += ["  };", "})(this);", ""]
open(OUT, 'w', encoding='utf-8', newline='').write("\n".join(out))
print('WROTE', os.path.normpath(OUT), os.path.getsize(OUT) // 1024, 'KB')
