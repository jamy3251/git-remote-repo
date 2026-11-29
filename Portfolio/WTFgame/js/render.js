// 화면: 식탁과 소품, 그릇, 국물, 면(관 모양), 도구, 김, 후처리(심도·색 보정).
(function (root) {
  'use strict';
  var WTF = root.WTF = root.WTF || {};
  var C = WTF.Content, RAD = 8, SUB = 4, PLY = 1;   // 마디 사이를 3등분해 곡선으로 잇는다 (각진 토막이 콩처럼 보였다)
  var bowl;
  var R = { splash: 0, dbg: { drops: 0, hit1: 0, hit2: 0, hit3: 0 } }, renderer, scene, cam, sticks = [], fork, envTex;
  var tube, tubePos, tubeNor, tubeIdx, tubeGeo, tubeCol, tubeBase, topoSeen = -1, soupCol = new THREE.Color(), brothY = 0;
  var broth, soupTex, bumpTex, garnish, steam = [], cosT = [], sinT = [];
  var rt, post, postScene, postCam, focus = 0.5, keyLight;
  var plumb, fly;
  var pipCam;
  var wisps = [], wispI = 0, guide, person, danmuji = [], glassM, waterM;
  R.stickDbg = function () { return { pos: sticks[0].position.toArray(), vis: sticks[0].visible, scale: sticks[0].scale.toArray(), inScene: !!sticks[0].parent }; };
  R.brothLevel = function (d) { if (broth) broth.position.y = brothY - d; };     // 국물을 마신 만큼 수면이 내려간다(보이기만)
  R.pickles = function (n) { for (var i = 0; i < danmuji.length; i++) danmuji[i].visible = i < n; };       // 남은 단무지 쪽수만큼 보인다
  R.water = function (f) { glassM.visible = f >= 0; waterM.visible = f > 0.01; if (f > 0) { waterM.scale.y = f; waterM.position.y = 0.001 + 0.03 * f; } };   // f<0: 물잔 없음
  var deco, drops, dropN = 48, dropS, wet, ripples = [], stains, stainN = 0, STAIN_MAX = 60, lastT = 0, brothR = 0.07, dm4 = new THREE.Object3D();
  var up = new THREE.Vector3(0, 1, 0), vD = new THREE.Vector3(), vT = new THREE.Vector3();
  for (var k = 0; k < RAD; k++) { cosT.push(Math.cos(k / RAD * 6.2832)); sinT.push(Math.sin(k / RAD * 6.2832)); }

  function canvasTex(w, h, draw, linear) {
    var c = document.createElement('canvas'); c.width = w; c.height = h;
    draw(c.getContext('2d'), w, h);
    var t = new THREE.CanvasTexture(c); if (!linear) t.colorSpace = THREE.SRGBColorSpace; return t;
  }
  function rnd(seed) { return WTF.Sim.mulberry(seed); }

  // 주변 반사와 배경: 실제 식당에서 찍은 HDR 환경(Poly Haven, CC0). 손으로 그린 그라데이션 환경을 썼을 때는
  // 유약·국물·금속에 비칠 것이 없어 전부 플라스틱처럼 보였다.
  function b64bytes(b64) { var bin = atob(b64), n = bin.length, u = new Uint8Array(n); for (var i = 0; i < n; i++) u[i] = bin.charCodeAt(i); return u; }
  // Radiance .hdr(RLE RGBE) 해석. roll: 가로로 돌릴 양(0~1), gain: 밝기 배수.
  function parseHDR(b, roll, gain, tint) {
    var pos = 0, line = '', w = 0, h = 0, c, x, y, n, v, k;
    for (;;) {
      line = ''; while (b[pos] !== 10) line += String.fromCharCode(b[pos++]); pos++;
      var m = /^-Y (\d+) \+X (\d+)/.exec(line); if (m) { h = +m[1]; w = +m[2]; break; }
    }
    var out = new Uint16Array(w * h * 4), scan = new Uint8Array(w * 4), toHalf = THREE.DataUtils.toHalfFloat, shift = Math.round(roll * w);
    for (y = 0; y < h; y++) {
      if (b[pos] !== 2 || b[pos + 1] !== 2) throw new Error('hdr: rle 형식이 아니다');
      pos += 4;
      for (c = 0; c < 4; c++) for (x = 0; x < w;) {
        n = b[pos++];
        if (n > 128) { n -= 128; v = b[pos++]; while (n--) scan[c * w + x++] = v; } else while (n--) scan[c * w + x++] = b[pos++];
      }
      for (x = 0; x < w; x++) {
        var e = scan[3 * w + x], f = e ? Math.pow(2, e - 136) * gain : 0;
        k = ((h - 1 - y) * w + (x + shift) % w) * 4;     // 아래 줄부터 채운다(뒤집기)
        var cr = scan[x] * f * tint[0], cg = scan[w + x] * f * tint[1], cb = scan[2 * w + x] * f * tint[2], lum = 0.2126 * cr + 0.7152 * cg + 0.0722 * cb, sat = C.ART.envSat;
        out[k] = toHalf(Math.min(60000, lum + (cr - lum) * sat)); out[k + 1] = toHalf(Math.min(60000, lum + (cg - lum) * sat)); out[k + 2] = toHalf(Math.min(60000, lum + (cb - lum) * sat)); out[k + 3] = toHalf(1);
      }
    }
    var t = new THREE.DataTexture(out, w, h, THREE.RGBAFormat, THREE.HalfFloatType);
    t.mapping = THREE.EquirectangularReflectionMapping; t.colorSpace = THREE.LinearSRGBColorSpace;
    t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true; return t;
  }
  function makeEnv() {
    var eq = parseHDR(b64bytes(WTF.Assets.envHdr), C.ART.envRoll, C.ART.envGain, C.ART.envTint);
    var pm = new THREE.PMREMGenerator(renderer);
    envTex = pm.fromEquirectangular(eq).texture; pm.dispose();
    scene.environment = envTex; scene.background = eq; scene.backgroundBlurriness = C.ART.bgBlur; scene.backgroundIntensity = C.ART.bgGain;
  }
  // Blender 로 만든 모델(js/models.js)을 그릴 수 있는 꼴로 푼다.
  function geo(name) {
    var m = WTF.Models[name], g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(b64bytes(m.p).buffer), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(new Int8Array(b64bytes(m.n).buffer), 3, true));
    g.setAttribute('uv', new THREE.BufferAttribute(new Uint16Array(b64bytes(m.u).buffer), 2, true));
    g.setIndex(new THREE.BufferAttribute(new Uint16Array(b64bytes(m.i).buffer), 1));
    return g;
  }
  // 재질 그림(글자로 담아 둔 JPG). srgb: 색 그림이면 true, 요철·거칠기면 false.
  function tex(uri, srgb, rx, ry) {
    var t = new THREE.TextureLoader().load(uri);
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(rx, ry); t.anisotropy = 8; return t;
  }

  R.init = function () {
    renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    document.body.insertBefore(renderer.domElement, document.body.firstChild);

    scene = new THREE.Scene();
    cam = new THREE.PerspectiveCamera(50, 1, 0.01, 10);
    makeEnv();

    scene.add(new THREE.HemisphereLight(0xffe9cf, 0x2a1c12, 0.12));
    var key = keyLight = new THREE.DirectionalLight(0xfff1e0, C.ART.keyLight);
    key.position.set(0.25, 0.9, 0.35); key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048); key.shadow.bias = -0.0005; key.shadow.normalBias = 0.0025; key.shadow.radius = 5;
    var sc = key.shadow.camera; sc.left = sc.bottom = -0.42; sc.right = sc.top = 0.42; sc.near = 0.2; sc.far = 2;
    scene.add(key);
    var cool = new THREE.PointLight(0x9fb6ff, 0.5, 2.5); cool.position.set(-0.6, 0.4, -0.45); scene.add(cool);
    var lamp = new THREE.PointLight(0xffd2a8, 0.4, 1.6); lamp.position.set(0.45, 0.35, 0.25); scene.add(lamp);

    // 식탁: 니스 칠한 나무 상판(실사 재질). 상판에는 두께가 있고, 그 너머로 식당이 흐릿하게 보인다.
    var A = WTF.Assets, T = C.ART;
    var table = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.045, 0.95),
      new THREE.MeshStandardMaterial({ map: tex(A.woodDiff, true, 1.6, 1.0), normalMap: tex(A.woodNor, false, 1.6, 1.0), roughnessMap: tex(A.woodRough, false, 1.6, 1.0),
                                       roughness: T.woodRough, color: T.woodTint, envMapIntensity: 1 }));
    table.position.set(0, -0.0225, -0.02); table.receiveShadow = true; scene.add(table);

    // 깔개: 거친 리넨. 얇지만 두께가 있어 가장자리에 그림자가 진다.
    var mat = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.0016, 0.44),
      new THREE.MeshStandardMaterial({ map: tex(A.linenDiff, true, 2.4, 1.9), normalMap: tex(A.linenNor, false, 2.4, 1.9), normalScale: new THREE.Vector2(2.2, 2.2), color: T.linenTint, roughness: 0.95, envMapIntensity: 0.35 }));
    mat.position.set(0, 0.0008, 0.03); mat.receiveShadow = true; mat.castShadow = true; scene.add(mat);

    // 그릇: 안쪽 구면 + 두께 + 굽. 안은 미색에 푸른 띠, 밖은 짙은 남색 유약.
    var B = C.BOWL, pts = [], i, yy, rr;
    for (i = 0; i <= 28; i++) { yy = B.rim * i / 28; rr = Math.sqrt(Math.max(0, B.R * B.R - (yy - B.R) * (yy - B.R))); pts.push(new THREE.Vector2(rr, yy + 0.004)); }
    var rimR = pts[pts.length - 1].x;
    pts.push(new THREE.Vector2(rimR + 0.003, B.rim + 0.006), new THREE.Vector2(rimR + 0.006, B.rim + 0.004));
    for (i = 26; i >= 6; i--) { yy = B.rim * i / 28; rr = Math.sqrt(Math.max(0, B.R * B.R - (yy - B.R) * (yy - B.R))); pts.push(new THREE.Vector2(rr + 0.006, yy + 0.002)); }
    pts.push(new THREE.Vector2(0.042, 0.012), new THREE.Vector2(0.042, 0), new THREE.Vector2(0.034, 0));
    bowl = new THREE.Mesh(new THREE.LatheGeometry(pts, 96),
      new THREE.MeshPhysicalMaterial({ roughness: 0.22, clearcoat: 1, clearcoatRoughness: 0.08, envMapIntensity: 1.1, side: THREE.DoubleSide }));
    bowl.position.y = -0.004; bowl.castShadow = true; bowl.receiveShadow = true; scene.add(bowl);

    // 곁들임: 단무지 접시와 물잔 (보이기만 한다)
    var ceramic = new THREE.MeshPhysicalMaterial({ color: 0xe9e2d4, roughness: 0.25, clearcoat: 1, clearcoatRoughness: 0.1, side: THREE.DoubleSide });
    var plate = new THREE.Mesh(new THREE.LatheGeometry([[0, 0.002], [0.036, 0.002], [0.05, 0.009], [0.052, 0.008], [0.036, 0], [0, 0]].map(function (p) { return new THREE.Vector2(p[0], p[1]); }), 48), ceramic);
    plate.position.set(-0.26, 0, -0.10); plate.castShadow = plate.receiveShadow = true; scene.add(plate);
    var danMat = new THREE.MeshStandardMaterial({ color: 0xf2c531, roughness: 0.35 });
    for (i = 0; i < 4; i++) {
      var dm = new THREE.Mesh(new THREE.CylinderGeometry(0.017, 0.017, 0.0035, 28, 1, false, 0, Math.PI), danMat);
      dm.position.set(-0.275 + i * 0.011, 0.006 + i * 0.0022, -0.10 + (i % 2) * 0.004); dm.rotation.set(0.12, 0.5, 0.22); dm.castShadow = true; scene.add(dm); danmuji.push(dm);
    }
    var glass = new THREE.Mesh(new THREE.CylinderGeometry(0.031, 0.027, 0.095, 40, 1, true),
      new THREE.MeshPhysicalMaterial({ color: 0xffffff, transparent: true, opacity: 0.12, roughness: 0.03, metalness: 0, envMapIntensity: 2.2, side: THREE.DoubleSide, depthWrite: false }));
    glass.position.set(0.27, 0.0475, -0.15); scene.add(glass); glassM = glass;
    var water = new THREE.Mesh(new THREE.CylinderGeometry(0.0285, 0.0262, 0.06, 40),
      new THREE.MeshPhysicalMaterial({ color: 0xcfe6f2, transparent: true, opacity: 0.16, roughness: 0.02, envMapIntensity: 1.6, depthWrite: false }));
    water.position.set(0.27, 0.031, -0.15); scene.add(water); waterM = water;
    // 면에서 떨어지는 국물 방울, 수면의 잔물결, 식탁에 남는 얼룩
    drops = new THREE.InstancedMesh(new THREE.SphereGeometry(0.0021, 10, 8), new THREE.MeshPhysicalMaterial({ roughness: 0.04, clearcoat: 1, envMapIntensity: 2.2 }), dropN);
    drops.frustumCulled = false; scene.add(drops); dropS = new Float32Array(dropN * 5);   // x y z vy 살아있음
    for (i = 0; i < 10; i++) {
      var rp = new THREE.Mesh(new THREE.RingGeometry(0.82, 1, 28), new THREE.MeshBasicMaterial({ color: 0xfff1d6, transparent: true, opacity: 0, depthWrite: false }));
      rp.rotation.x = -Math.PI / 2; rp.visible = false; rp.userData.t = 1; scene.add(rp); ripples.push(rp);
    }
    // 도구 끝이 내려갈 자리를 알려 주는 옅은 고리. 위에서 내려다보면 높이를 가늠하기 어렵다.
    guide = new THREE.Mesh(new THREE.RingGeometry(0.0075, 0.009, 36), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.3, depthTest: false, depthWrite: false }));
    guide.rotation.x = -Math.PI / 2; guide.renderOrder = 5; scene.add(guide);
    var gdot = new THREE.Mesh(new THREE.CircleGeometry(0.0016, 16), guide.material); gdot.renderOrder = 5; guide.add(gdot);
    // 높이를 읽게 해 주는 줄: 젓가락 끝에서 바로 아래 면까지 내린 가는 선. 짧아질수록 면에 가깝다.
    plumb = new THREE.Mesh(new THREE.CylinderGeometry(0.0004, 0.0004, 1, 6), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.45, depthTest: false, depthWrite: false }));
    plumb.renderOrder = 5; scene.add(plumb);

    // 앉아서 먹는 사람(시작 연출에서 등 뒤로 보인다). 플레이 중에는 이 사람의 눈으로 보므로 감춘다.
    person = new THREE.Group();
    var skin = new THREE.MeshStandardMaterial({ color: 0xdcae8a, roughness: 0.6 }), hair = new THREE.MeshStandardMaterial({ color: 0x1a1410, roughness: 0.4 }),
        shirt = new THREE.MeshStandardMaterial({ color: 0x3a475c, roughness: 0.9 }), dark = new THREE.MeshStandardMaterial({ color: 0x241a13, roughness: 0.7 });
    function part(g, m, x, y, z, rx, rz) { var o = new THREE.Mesh(g, m); o.position.set(x, y, z); o.rotation.set(rx || 0, 0, rz || 0); o.castShadow = true; person.add(o); return o; }
    // 몸은 Blender 로 만든 모델(tools/models.py 의 p_*): 뼈대에 살을 붙인 것. 그릇 위로 몸을 숙이고 앉아 있다.
    [['p_shirt', shirt], ['p_skin', skin], ['p_pants', dark], ['p_hair', hair]].forEach(function (q) { var o = new THREE.Mesh(geo(q[0]), q[1]); o.castShadow = true; o.receiveShadow = true; person.add(o); });
    hair.side = THREE.DoubleSide;
    part(new THREE.CylinderGeometry(0.17, 0.17, 0.04, 28), dark, 0, -0.335, 0.72); part(new THREE.CylinderGeometry(0.02, 0.03, 0.40, 12), dark, 0, -0.54, 0.72);     // 의자
    // 식탁 다리와 바닥(연출에서만 보인다)
    var legM = new THREE.MeshStandardMaterial({ color: 0x2a1a12, roughness: 0.6 });
    [[-0.68, -0.42], [0.68, -0.42], [-0.68, 0.38], [0.68, 0.38]].forEach(function (q) { var lg = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.70, 0.06), legM); lg.position.set(q[0], -0.395, q[1]); lg.castShadow = true; scene.add(lg); });
    var floor = new THREE.Mesh(new THREE.PlaneGeometry(8, 8), new THREE.MeshStandardMaterial({ color: 0x3a2d25, roughness: 0.85 })); floor.rotation.x = -Math.PI / 2; floor.position.y = -0.74; floor.receiveShadow = true; scene.add(floor);
    // 얼굴: 옆모습 화면에서 보인다(코와 벌린 입)
    part(new THREE.SphereGeometry(0.014, 14, 10), skin, 0, 0.352, 0.128).scale.set(0.9, 1, 1.25);
    part(new THREE.SphereGeometry(0.02, 16, 12), new THREE.MeshStandardMaterial({ color: 0x3a1512, roughness: 0.6 }), 0, 0.318, 0.139).scale.set(1.15, 0.8, 0.5);
    person.visible = false; scene.add(person);
    // 파리(돌발 상황): 몸통과 날개 둘. 앉은 자리 둘레를 붕붕 돈다
    fly = new THREE.Group();
    var fb = new THREE.Mesh(new THREE.SphereGeometry(0.0022, 10, 8), new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.4, metalness: 0.3 })); fb.scale.set(1, 0.8, 1.5); fly.add(fb);
    var wm = new THREE.MeshBasicMaterial({ color: 0xd9e4ee, transparent: true, opacity: 0.55, side: THREE.DoubleSide });
    [-1, 1].forEach(function (sg) { var w = new THREE.Mesh(new THREE.CircleGeometry(0.0026, 10), wm); w.position.set(sg * 0.0024, 0.0012, 0); w.rotation.set(-Math.PI / 2, 0, sg * 0.4); w.scale.set(1, 1.6, 1); fly.add(w); fly.userData['w' + sg] = w; });
    fly.scale.setScalar(2.4); fly.visible = false; scene.add(fly);      // 실제보다 크게: 잘 보여야 웃기다
    pipCam = new THREE.PerspectiveCamera(30, 1.5, 0.05, 6); pipCam.position.set(0.80, 0.30, 0.17); pipCam.lookAt(0, 0.205, 0.15);
    stains = new THREE.InstancedMesh(new THREE.CircleGeometry(1, 14), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.42, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }), STAIN_MAX);
    stains.frustumCulled = false; stains.count = 0; scene.add(stains);

    // 젓가락: 옻칠. 손잡이 쪽은 네모나고 끝은 둥근 모델(tools/models.py).
    var sg = geo('chopstick');
    var sm = new THREE.MeshPhysicalMaterial({ color: 0x4a1c12, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.12, envMapIntensity: 1.2 });
    for (i = 0; i < 2; i++) { var m = new THREE.Mesh(sg, sm); m.castShadow = true; m.frustumCulled = false; scene.add(m); sticks.push(m); }

    // 포크: 휘어진 살 네 개와 어깨, 손잡이. 위(+y)가 손 쪽, 원점이 살 끝.
    var metal = new THREE.MeshStandardMaterial({ color: 0xd4d7dc, roughness: 0.2, metalness: 1, envMapIntensity: 1.3 });
    fork = new THREE.Group();
    var fh = new THREE.Mesh(geo('fork_head'), metal); fh.castShadow = true; fork.add(fh);
    var handle = new THREE.Mesh(geo('fork_handle'), metal); handle.castShadow = true; fork.add(handle); fork.userData.handle = handle;
    fork.matrixAutoUpdate = false; scene.add(fork);

    // 국물 표면의 잔물결용 요철
    var r5 = rnd(9);
    bumpTex = canvasTex(256, 256, function (g, s) {
      g.fillStyle = '#808080'; g.fillRect(0, 0, s, s);
      for (var i = 0; i < 90; i++) {
        var x = r5() * s, y = r5() * s, rad = 10 + r5() * 34, rg = g.createRadialGradient(x, y, 0, x, y, rad), v = r5() < 0.5 ? 255 : 0;
        rg.addColorStop(0, 'rgba(' + v + ',' + v + ',' + v + ',0.22)'); rg.addColorStop(1, 'rgba(128,128,128,0)');
        for (var ox = -s; ox <= s; ox += s) for (var oy = -s; oy <= s; oy += s) { g.save(); g.translate(ox, oy); g.fillStyle = rg; g.beginPath(); g.arc(x, y, rad, 0, 6.3); g.fill(); g.restore(); }
      }
    }, true);
    bumpTex.wrapS = bumpTex.wrapT = THREE.RepeatWrapping; bumpTex.repeat.set(2, 2);

    // 김
    var puff = canvasTex(64, 64, function (g, s) {
      var gr = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
      gr.addColorStop(0, 'rgba(255,255,255,0.5)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, s, s);
    });
    var r3 = rnd(3);
    for (i = 0; i < 22; i++) {
      var sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: puff, transparent: true, depthWrite: false, opacity: 0, fog: false }));
      sp.userData = { ph: r3(), x: (r3() - 0.5) * 0.12, z: (r3() - 0.5) * 0.12, sp: 0.09 + r3() * 0.08, sw: r3() * 6 };
      scene.add(sp); steam.push(sp);
    }
    // 뜨거운 면에서 오르는 김, 불 때 나가는 입김 (같은 풀을 쓴다)
    for (i = 0; i < 40; i++) {
      var wp = new THREE.Sprite(new THREE.SpriteMaterial({ map: puff, transparent: true, depthWrite: false, opacity: 0, fog: false }));
      wp.visible = false; wp.userData = { t: 1, vx: 0, vy: 0, vz: 0, a: 0, g: 0, life: 1 }; scene.add(wp); wisps.push(wp);
    }

    // 후처리: 장면을 한 번 그려 두고, 심도 흐림·색 보정·비네트·필름 입자를 입혀 화면에 낸다
    rt = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 4, depthTexture: new THREE.DepthTexture(4, 4) });
    post = new THREE.ShaderMaterial({
      depthTest: false, depthWrite: false,
      uniforms: { tColor: { value: rt.texture }, tDepth: { value: rt.depthTexture }, px: { value: new THREE.Vector2() },
                  near: { value: cam.near }, far: { value: cam.far }, focus: { value: 0.5 }, aperture: { value: 0.3 }, time: { value: 0 }, hurt: { value: 0 } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: [
        '#include <packing>',
        'uniform sampler2D tColor; uniform sampler2D tDepth; uniform vec2 px; uniform float near, far, focus, aperture, time, hurt; varying vec2 vUv;',
        'float dist(vec2 uv){ return -perspectiveDepthToViewZ(texture2D(tDepth, uv).x, near, far); }',
        'float coc(float z){ return clamp(abs(z - focus) / max(focus, 0.05) * aperture, 0.0, 1.0); }',
        'vec3 aces(vec3 x){ return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }',
        'float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }',
        'void main(){',
        '  float z = dist(vUv), c0 = coc(z), rad = c0 * 6.0;',
        '  vec3 col = texture2D(tColor, vUv).rgb; float ws = 1.0;',
        '  for (int i = 0; i < 16; i++) {',
        '    float fi = float(i), r = sqrt((fi + 0.5) / 16.0) * max(rad, 0.7), a = fi * 2.39996;',
        '    vec2 uv = vUv + vec2(cos(a), sin(a)) * r * px;',
        '    float zs = dist(uv), cs = coc(zs);',
        '    float w = zs < z ? cs : c0;',        // 앞에 있는 또렷한 것은 뒤로 번지지 않는다
        '    col += texture2D(tColor, uv).rgb * w; ws += w;',
        '  }',
        '  col /= ws;',
        '  vec3 glow = vec3(0.0);',                // 밝은 곳이 은은하게 번진다: 국물과 유약의 반짝임
        '  for (int j = 0; j < 12; j++) {',
        '    float fj = float(j), a2 = fj * 2.39996 + hash(vUv * 517.0) * 6.2832, r2 = 4.0 + (fj + hash(vUv * 311.0 + fj)) * 2.2;',    // 화소마다 방향을 돌린다: 고정이면 번짐이 점무늬로 찍혔다
        '    glow += max(texture2D(tColor, vUv + vec2(cos(a2), sin(a2)) * r2 * px).rgb - vec3(0.9), 0.0);',
        '  }',
        '  col += glow / 12.0 * 0.4;',
        '  col = aces(col * 1.08);',
        '  float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));',
        '  col = mix(vec3(lum), col, 1.12);',                            // 채도를 조금 올리고
        '  col = mix(col * vec3(0.96, 0.99, 1.06), col * vec3(1.03, 1.0, 0.96), smoothstep(0.15, 0.7, lum));',   // 그늘은 차갑게, 밝은 곳은 따뜻하게
        '  float v = length((vUv - 0.5) * vec2(1.1, 1.0));',
        '  col *= mix(1.0, 0.42, smoothstep(0.38, 0.92, v));',
        '  col = mix(col, vec3(0.85, 0.12, 0.08), hurt * smoothstep(0.25, 0.85, v) * 0.55);',     // 데거나 사레 들리면 가장자리가 붉어진다
        '  col = pow(col, vec3(1.0 / 2.2));',
        '  col += (hash(vUv * 937.0 + time) - 0.5) * 0.022;',
        '  gl_FragColor = vec4(col, 1.0);',
        '}'].join('\n')
    });
    postScene = new THREE.Scene(); postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    var quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), post); quad.frustumCulled = false; postScene.add(quad);

    R.resize(); addEventListener('resize', R.resize);
    R.cam = cam;
  };

  // 화면 품질 단계. 0 높음(화소 최대 2배, 그림자 2048 부드럽게), 1 보통(화소 1배, 그림자 1024), 2 낮음(화소 0.7배, 그림자 끔).
  // 느린 기기에서 게임이 버벅이면 game.js 가 한 단계씩 내린다(올리지는 않는다: 오르내림이 반복되면 더 거슬린다).
  R.quality = 0;
  R.setQuality = function (q) {
    q = Math.max(0, Math.min(2, q | 0)); if (q === R.quality && R.qualitySet) return; R.qualitySet = true;
    var was = renderer.shadowMap.enabled; R.quality = q;
    renderer.setPixelRatio(q === 0 ? Math.min(devicePixelRatio, 2) : q === 1 ? 1 : 0.7);
    renderer.shadowMap.enabled = q < 2; renderer.shadowMap.type = q === 0 ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
    var size = q === 0 ? 2048 : 1024;
    if (keyLight.shadow.mapSize.x !== size) { keyLight.shadow.mapSize.set(size, size); if (keyLight.shadow.map) { keyLight.shadow.map.dispose(); keyLight.shadow.map = null; } }
    if (was !== renderer.shadowMap.enabled || q > 0) scene.traverse(function (o) { if (o.material) [].concat(o.material).forEach(function (m) { m.needsUpdate = true; }); });
    R.resize();
  };

  R.resize = function () {
    var pr = renderer.getPixelRatio(), w = innerWidth, h = innerHeight;
    renderer.setSize(w, h); cam.aspect = w / h; cam.updateProjectionMatrix();
    rt.setSize(Math.round(w * pr), Math.round(h * pr));
    post.uniforms.px.value.set(1 / w, 1 / h);
  };

  // 그릇의 유약. 세로(v)는 그릇 단면을 따라간다: 0~0.53 안쪽(바닥→전), 0.56~0.95 바깥, 0.95~1 굽.
  //   raimon  흰 바탕에 붉은 번개무늬 띠 (라면집 그릇)
  //   celadon 연한 청자색, 전에 갈색 테 (국수 대접)
  //   plain   흰 접시, 전에 가는 금갈색 줄
  //   tenmoku 검붉은 흑유에 녹빛 반점 (우동 그릇)
  function glazeTex(style) {
    var r9 = rnd(53);
    var t = canvasTex(2048, 512, function (g, w, h) {
      function band(v0, v1, col) { g.fillStyle = col; g.fillRect(0, h * (1 - v1), w, h * (v1 - v0) + 1); }
      function speck(n, col, a0, a1, big) { for (var i = 0; i < n; i++) { g.fillStyle = 'rgba(' + col + ',' + (a0 + r9() * (a1 - a0)) + ')'; var q = 1 + r9() * (big || 2); g.fillRect(r9() * w, r9() * h * 0.95, q, q); } }
      if (style === 'raimon') {
        band(0, 0.95, '#f4f2ec'); speck(2600, '120,110,96', 0.03, 0.10);
        var red = '#b1281d', y0 = h * (1 - 0.487), bh = h * 0.040, cw = bh * 1.15, n = Math.round(w / cw); cw = w / n;
        band(0.493, 0.500, red); band(0.436, 0.441, red);
        g.strokeStyle = red; g.lineWidth = bh * 0.13; g.lineJoin = 'miter';
        for (var k = 0; k < n; k++) {         // 번개무늬 한 칸: 안으로 감겨 들어가는 꺾은선
          var x = k * cw, a = cw, b = bh; g.beginPath();
          g.moveTo(x, y0 + b); g.lineTo(x, y0); g.lineTo(x + a * 0.82, y0); g.lineTo(x + a * 0.82, y0 + b * 0.74); g.lineTo(x + a * 0.30, y0 + b * 0.74); g.lineTo(x + a * 0.30, y0 + b * 0.36); g.lineTo(x + a * 0.56, y0 + b * 0.36); g.stroke();
        }
        band(0.585, 0.605, red); band(0.90, 0.905, red);
      } else if (style === 'blue') {            // 중국집 그릇: 흰 바탕에 푸른 줄 둘
        band(0, 0.95, '#f5f4ef'); speck(2200, '110,116,124', 0.02, 0.07); band(0.470, 0.482, '#27478f'); band(0.492, 0.497, '#27478f'); band(0.59, 0.60, '#27478f');
      } else if (style === 'steel') {           // 냉면 그릇: 결이 난 스테인리스
        band(0, 1, '#c9cdd2'); for (var q2 = 0; q2 < 900; q2++) { g.fillStyle = 'rgba(' + (r9() < 0.5 ? '255,255,255' : '90,96,104') + ',' + (0.03 + r9() * 0.07) + ')'; g.fillRect(0, r9() * h, w, 1); }
      } else if (style === 'onggi') {           // 칼국수 그릇: 짙은 갈색 옹기
        band(0, 0.95, '#3a2418'); speck(4200, '120,78,48', 0.08, 0.3, 3); band(0.49, 0.57, '#5a3a26');
      } else if (style === 'celadon') {
        band(0, 0.95, '#c9dccf'); band(0, 0.16, '#b7cfc0'); band(0.16, 0.22, '#c0d5c7');     // 바닥 쪽은 유약이 고여 짙다
        speck(3200, '70,96,80', 0.03, 0.09); band(0.505, 0.56, '#8b6a4a'); band(0.498, 0.505, '#a9c2b2');
      } else if (style === 'tenmoku') {
        band(0, 0.95, '#241711'); speck(5200, '170,96,48', 0.10, 0.5, 3); speck(1400, '214,150,84', 0.2, 0.6, 2);
        band(0.49, 0.57, '#7a4526'); band(0.47, 0.49, '#4a2a19');                             // 전은 유약이 얇아 녹빛이 돈다
      } else {
        band(0, 0.95, '#f5f3ee'); speck(2200, '120,112,100', 0.02, 0.07); band(0.527, 0.538, '#a8834e');
      }
      band(0.95, 1, '#d8cfbd');
    });
    t.wrapS = THREE.RepeatWrapping; t.anisotropy = 8; return t;
  }

  // 그릇마다 국물 색·높이, 고명, 도구가 다르다
  R.setLevel = function (L) {
    R.gloss = L.gloss || 0;
    soupCol.set(L.soup.c0).lerp(new THREE.Color(L.soup.c1), 0.5); brothY = L.broth - (L.type === 'pasta' ? 0 : C.ART.brothDrop);
    if (bowl.material.map) bowl.material.map.dispose();
    bowl.material.map = glazeTex(L.bowl); bowl.material.metalness = L.bowl === 'steel' ? 0.9 : 0; bowl.material.roughness = L.bowl === 'steel' ? 0.3 : L.bowl === 'onggi' ? 0.45 : 0.22;
    bowl.material.clearcoat = L.bowl === 'steel' ? 0.2 : 1; bowl.material.needsUpdate = true;
    if (broth) { scene.remove(broth); broth.geometry.dispose(); broth.material.dispose(); soupTex.dispose(); }
    if (garnish) { scene.remove(garnish); garnish.geometry.dispose(); garnish.material.dispose(); garnish = null; }
    var B = C.BOWL, r2 = rnd(5), sp = L.soup;
    // 국물: 가장자리는 얕아서 맑고 가운데는 깊어 짙다. 기름은 크고 작은 방울로 떠 있고 방울마다 테가 빛난다.
    soupTex = canvasTex(1024, 1024, function (g, s) {
      var gr = g.createRadialGradient(s / 2, s / 2, s * 0.08, s / 2, s / 2, s / 2);
      gr.addColorStop(0, sp.c1); gr.addColorStop(0.72, sp.c0); gr.addColorStop(0.97, sp.c0); gr.addColorStop(1, sp.rim || sp.c0); g.fillStyle = gr; g.fillRect(0, 0, s, s);
      for (var i = 0; i < 26; i++) {        // 탁한 얼룩: 국물이 고르게 한 색이 아니다
        var cx = r2() * s, cy = r2() * s, cr = 60 + r2() * 170, cg = g.createRadialGradient(cx, cy, 0, cx, cy, cr);
        cg.addColorStop(0, 'rgba(' + (r2() < 0.5 ? '255,240,210' : '60,26,8') + ',0.10)'); cg.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = cg; g.fillRect(cx - cr, cy - cr, cr * 2, cr * 2);
      }
      for (i = 0; i < (sp.oilN || 420) * (1 + (L.gloss || 0)); i++) {       // 기름 방울
        var x = r2() * s, y = r2() * s, rad = 2 + Math.pow(r2(), 3) * 46;
        var og = g.createRadialGradient(x - rad * 0.3, y - rad * 0.3, 0, x, y, rad);
        og.addColorStop(0, sp.oil + (0.20 + r2() * 0.16) + ')'); og.addColorStop(0.85, sp.oil + '0.10)'); og.addColorStop(1, sp.oil + '0.30)');
        g.fillStyle = og; g.beginPath(); g.arc(x, y, rad, 0, 6.3); g.fill();
        g.strokeStyle = 'rgba(255,244,214,' + (0.16 + r2() * 0.2) + ')'; g.lineWidth = 1 + rad * 0.04; g.beginPath(); g.arc(x, y, rad, 3.6, 5.4); g.stroke();
      }
      if (sp.fleck) for (i = 0; i < 700; i++) { g.fillStyle = 'rgba(' + sp.fleck + ',' + (0.25 + r2() * 0.5) + ')'; var q = 1 + r2() * 2.6; g.fillRect(r2() * s, r2() * s, q, q * (0.6 + r2())); }   // 고춧가루·깨·후추
    });
    var br = Math.sqrt(B.R * B.R - (brothY - B.R) * (brothY - B.R));
    broth = new THREE.Mesh(brothGeometry(br),
      new THREE.MeshPhysicalMaterial({ map: soupTex, bumpMap: bumpTex, bumpScale: 0.6, transparent: true, opacity: sp.opacity * 0.8,
                                       roughness: 0.06, clearcoat: 1, clearcoatRoughness: 0.04, envMapIntensity: 1.5 }));
    broth.position.y = brothY; broth.receiveShadow = true; scene.add(broth);
    floaters = []; floatIMs = []; waveReset(br);
    if (L.garnish) {                          // 국물 가장자리에 뜬 고명 (보이기만 한다)
      var n = L.garnish.count, r6 = rnd(31), d = new THREE.Object3D();
      garnish = new THREE.InstancedMesh(new THREE.TorusGeometry(0.0026, 0.00045, 5, 16), new THREE.MeshStandardMaterial({ roughness: 0.55 }), n);
      var gc = new THREE.Color(), g0 = new THREE.Color(L.garnish.color), g1 = new THREE.Color(0xe9efd2);   // 얇게 썬 파: 굵은 초록 고리는 완두콩으로 보였다
      for (var i = 0; i < n; i++) {
        var rr = (0.55 + 0.42 * Math.sqrt(r6())) * (br - 0.004), th = r6() * 6.2832;
        d.position.set(Math.cos(th) * rr, brothY + 0.0006, Math.sin(th) * rr); d.rotation.set(Math.PI / 2 + (r6() - 0.5) * 0.3, 0, r6() * 3); var gs = 0.7 + r6() * 0.6; d.scale.set(gs, gs * (0.75 + r6() * 0.25), gs * 0.45);
        d.updateMatrix(); garnish.setMatrixAt(i, d.matrix); garnish.setColorAt(i, gc.copy(g0).lerp(g1, r6() * 0.75));
        floatInst(garnish, i, d, 0.003, 0.0006);
      }
      garnish.castShadow = true; scene.add(garnish); floatIMs.push(garnish);
    }
    brothR = br; drops.material.color.copy(soupCol).lerp(new THREE.Color(0xffffff), 0.45); stains.material.color.copy(soupCol).multiplyScalar(0.55);
    stainN = 0; stains.count = 0; for (i = 0; i < dropN; i++) dropS[i * 5 + 4] = 0;
    buildToppings(L, br);
    R.brothY = brothY; R.tool = L.tool; R.steamK = Math.max(0.3, (L.brothTemp - 55) / 33);
    sticks[0].visible = sticks[1].visible = L.tool !== 'fork'; fork.visible = L.tool === 'fork';
  };

  // 그릇마다 다른 건더기. 면 더미나 국물 위에 얹혀 있고, 면과 도구에 밀리며 떠다닌다(updateFloat).
  function buildToppings(L, br) {
    if (deco) { scene.remove(deco); deco.traverse(function (o) { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); }); }
    deco = new THREE.Group(); scene.add(deco);
    var y = brothY, r8 = rnd(88), i, m, d = new THREE.Object3D();
    function add(geo, mat, x, yy, z, rx, ry, rz) { var o = new THREE.Mesh(geo, mat); o.position.set(x, yy, z); o.rotation.set(rx || 0, ry || 0, rz || 0); o.castShadow = true; o.receiveShadow = true; deco.add(o); return o; }
    function strew(geo, mat, n, cx, cz, spread, yaw, lift) {
      var im = new THREE.InstancedMesh(geo, mat, n);
      for (var k = 0; k < n; k++) {
        d.position.set(cx + (r8() - 0.5) * spread, y + 0.0008 + r8() * (lift || 0.001), cz + (r8() - 0.5) * spread * 0.7);
        d.rotation.set((r8() - 0.5) * 0.25, yaw + (r8() - 0.5) * 0.9, (r8() - 0.5) * 0.25); d.scale.setScalar(1); d.updateMatrix(); im.setMatrixAt(k, d.matrix);
        floatInst(im, k, d, 0.004, 0.0008);
      }
      im.castShadow = true; im.receiveShadow = true; deco.add(im); floatIMs.push(im);
    }
    function put(name, mat, x, yy, z, rx, ry, rz, sc) { var o = add(geo(name), mat, x, yy, z, rx, ry, rz); if (sc) o.scale.setScalar(sc); return o; }
    function fl(o, r) { floatObj(o, r, o.position.y - y); return o; }
    function eggAt(ex, ez, ry) {
      var eW = new THREE.MeshPhysicalMaterial({ color: 0xf7f2e7, roughness: 0.32, clearcoat: 0.5, clearcoatRoughness: 0.3, side: THREE.DoubleSide });
      var eY = new THREE.MeshPhysicalMaterial({ color: 0xf08a12, roughness: 0.18, clearcoat: 1, clearcoatRoughness: 0.08, emissive: 0x3a1500, emissiveIntensity: 0.35 });
      var e = new THREE.Group(); e.add(new THREE.Mesh(geo('egg_white'), eW)); e.add(new THREE.Mesh(geo('egg_yolk'), eY));
      e.position.set(ex, y + 0.008, ez); e.rotation.set(0.14, ry, -0.10); e.traverse(function (o) { o.castShadow = true; o.receiveShadow = true; }); deco.add(e); fl(e, 0.021);
    }
    var cuke = function (cx, cz, n) { strew(new THREE.BoxGeometry(0.026, 0.0013, 0.0022), new THREE.MeshStandardMaterial({ color: 0x7fb563, roughness: 0.45 }), n, cx, cz, 0.016, 0.5, 0.005); };   // 오이채
    if (L.type === 'jjajang') {
      cuke(0.0, -0.01, 18); eggAt(0.034, -br + 0.03, 0.9);
    } else if (L.type === 'kalguksu') {
      strew(new THREE.BoxGeometry(0.022, 0.0012, 0.0024), new THREE.MeshStandardMaterial({ color: 0x86b25e, roughness: 0.5 }), 14, -0.02, -br + 0.022, 0.018, 0.3, 0.004);      // 애호박 채
      strew(new THREE.BoxGeometry(0.008, 0.0003, 0.0016), new THREE.MeshStandardMaterial({ color: 0x141a16, roughness: 0.6 }), 22, 0.03, -br + 0.03, 0.03, 0.8, 0.0006);          // 김 가루
    } else if (L.type === 'naeng') {
      eggAt(0.0, -0.012, 0.4); cuke(-0.03, 0.0, 14);
      var rad = new THREE.MeshPhysicalMaterial({ color: 0xf3efe6, roughness: 0.35, clearcoat: 0.4, transparent: true, opacity: 0.92 });      // 무절임
      for (i = 0; i < 3; i++) fl(add(new THREE.CylinderGeometry(0.017, 0.017, 0.0016, 24), rad, 0.03 + i * 0.006, y + 0.004 + i * 0.0015, 0.004 + i * 0.012, 0.08, i, 0.06), 0.015);
      var ice = new THREE.MeshPhysicalMaterial({ color: 0xeaf4fb, roughness: 0.08, transparent: true, opacity: 0.55, clearcoat: 1, envMapIntensity: 2 });        // 얼음
      for (i = 0; i < 5; i++) { var ia = i * 1.3 + 0.4, ir = br * (0.55 + 0.3 * r8()); fl(add(new THREE.BoxGeometry(0.014, 0.012, 0.013), ice, Math.cos(ia) * ir, y + 0.003, Math.sin(ia) * ir, r8(), r8() * 3, r8()), 0.009); }
    } else if (L.type === 'ramen') {
      var noriTex = canvasTex(128, 128, function (g, w) {
        g.fillStyle = '#10160f'; g.fillRect(0, 0, w, w);
        for (i = 0; i < 900; i++) { g.fillStyle = 'rgba(' + (r8() < 0.5 ? '70,96,58' : '0,0,0') + ',' + (0.10 + r8() * 0.22) + ')'; g.fillRect(r8() * w, r8() * w, 1 + r8() * 3, 1 + r8() * 2); }
      });
      var nori = new THREE.MeshStandardMaterial({ map: noriTex, bumpMap: noriTex, bumpScale: 0.4, roughness: 0.55, side: THREE.DoubleSide });
      put('nori', nori, -0.036, y + 0.013, -br + 0.012, 0.62, 0.16, 0.03);
      put('nori', nori, -0.004, y + 0.012, -br + 0.008, 0.56, -0.10, -0.04);
      eggAt(0.040, -br + 0.036, 0.7);
      var chTex = canvasTex(256, 256, function (g, w) {      // 차슈 단면: 살코기 바탕에 비계가 소용돌이로 감겨 있다
        g.fillStyle = '#9a5a3c'; g.fillRect(0, 0, w, w);
        for (i = 0; i < 1400; i++) { g.fillStyle = 'rgba(' + (r8() < 0.5 ? '70,34,20' : '176,112,80') + ',' + (0.08 + r8() * 0.16) + ')'; g.fillRect(r8() * w, r8() * w, 2 + r8() * 6, 1 + r8() * 2); }
        g.lineCap = 'round';      // 비계는 굵기가 들쭉날쭉하고 군데군데 끊긴다(고른 소용돌이는 과자처럼 보였다)
        g.filter = 'blur(1.4px)';
        for (var k = 0; k < 3; k++) { g.strokeStyle = 'rgba(232,208,178,' + (0.8 - k * 0.2) + ')'; var lx = 0, ly = 0; for (var t = 0.8 + k; t < 7.4; t += 0.1) { var rr = 14 + t * 13 + k * 9 + Math.sin(t * 3.1 + k) * 5, px = w / 2 + Math.cos(t + k * 2.1) * rr, py = w / 2 + Math.sin(t + k * 2.1) * rr * 0.86; if (lx && r8() > 0.06) { g.lineWidth = 2.5 + (1 + Math.sin(t * 2.3 + k * 4)) * 3.5; g.beginPath(); g.moveTo(lx, ly); g.lineTo(px, py); g.stroke(); } lx = px; ly = py; } }
        g.filter = 'none';
        g.strokeStyle = '#6b3520'; g.lineWidth = 12; g.beginPath(); g.ellipse(w / 2, w / 2, w / 2 - 5, w / 2 - 5, 0, 0, 6.3); g.stroke();   // 간장에 졸인 겉면
      });
      var chashu = new THREE.MeshPhysicalMaterial({ map: chTex, roughness: 0.42, clearcoat: 0.5, clearcoatRoughness: 0.25 });
      fl(put('chashu', chashu, -0.050, y + 0.004, -0.026, 0.06, 0.4, 0.08, 0.82), 0.022);
      fl(put('chashu', chashu, -0.046, y + 0.005, 0.018, 0.06, 2.1, 0.06, 0.82), 0.022);
      var naTex = canvasTex(128, 128, function (g, w) {
        g.fillStyle = '#f8f4ec'; g.fillRect(0, 0, w, w); g.strokeStyle = '#e8839c'; g.lineWidth = 7; g.lineCap = 'round'; g.beginPath();
        for (var t = 0; t < 11; t += 0.1) { var rr = 4 + t * 3.6, px = w / 2 + Math.cos(t) * rr, py = w / 2 + Math.sin(t) * rr; if (!t) g.moveTo(px, py); else g.lineTo(px, py); } g.stroke();
      });
      fl(put('naruto', new THREE.MeshPhysicalMaterial({ map: naTex, roughness: 0.4, clearcoat: 0.4 }), 0.052, y + 0.003, 0.004, 0.08, 0.5, 0.06), 0.016);
    } else if (L.type === 'somen') {
      strew(new THREE.BoxGeometry(0.024, 0.0011, 0.0022), new THREE.MeshStandardMaterial({ color: 0xf2cf52, roughness: 0.5 }), 16, -0.022, -br + 0.022, 0.016, 0.35, 0.004);      // 달걀 지단
      strew(new THREE.BoxGeometry(0.022, 0.0012, 0.0024), new THREE.MeshStandardMaterial({ color: 0x86b25e, roughness: 0.5 }), 12, 0.012, -br + 0.018, 0.014, -0.3, 0.004);      // 애호박 채
      strew(new THREE.BoxGeometry(0.008, 0.0003, 0.0016), new THREE.MeshStandardMaterial({ color: 0x141a16, roughness: 0.6 }), 18, 0.040, -br + 0.032, 0.022, 0.8, 0.0006);       // 김 가루
    } else if (L.type === 'pasta') {
      var leafTex = canvasTex(128, 256, function (g, w, h) {
        g.fillStyle = '#3f7d2d'; g.fillRect(0, 0, w, h); g.strokeStyle = 'rgba(150,200,110,0.55)'; g.lineWidth = 2.5; g.beginPath(); g.moveTo(w / 2, 0); g.lineTo(w / 2, h); g.stroke();
        g.lineWidth = 1.2; for (i = 1; i < 9; i++) { g.beginPath(); g.moveTo(w / 2, h - i * 27); g.quadraticCurveTo(w * 0.7, h - i * 27 - 14, w, h - i * 27 - 40); g.moveTo(w / 2, h - i * 27); g.quadraticCurveTo(w * 0.3, h - i * 27 - 14, 0, h - i * 27 - 40); g.stroke(); }
      });
      var leaf = new THREE.MeshPhysicalMaterial({ map: leafTex, roughness: 0.4, clearcoat: 0.35, side: THREE.DoubleSide });
      for (i = 0; i < 3; i++) fl(put('basil', leaf, -0.02 + i * 0.02, y + 0.003, -0.034 + (i % 2) * 0.014, 0.08, 2.4 + i * 0.6, 0.05, 1.15), 0.011);     // 면 더미 위에 얹힌다
      strew(new THREE.BoxGeometry(0.0016, 0.0006, 0.0012), new THREE.MeshStandardMaterial({ color: 0xf4ecd0, roughness: 0.7 }), 70, 0, 0, br * 1.7, 0, 0.0004);                    // 치즈 가루
    } else if (L.type === 'himokawa') {
      var kaTex = canvasTex(128, 128, function (g, w) {
        g.fillStyle = '#f8f4ec'; g.fillRect(0, 0, w, w); g.strokeStyle = '#e98aa2'; g.lineWidth = 20; g.beginPath(); g.ellipse(w / 2, w * 0.93, w / 2, w * 0.93, 0, Math.PI, 2 * Math.PI); g.stroke();
      });
      var kama = new THREE.MeshPhysicalMaterial({ map: kaTex, roughness: 0.38, clearcoat: 0.45 });
      fl(put('kamaboko', kama, -0.018, y + 0.004, -br + 0.030, 0.10, 0.25, 0.05), 0.016);
      fl(put('kamaboko', kama, 0.020, y + 0.004, -br + 0.026, 0.10, -0.2, -0.06), 0.016);
    }
  }

  // ---------- 국물과 그 위에 뜬 것들 ----------
  // 수면: 높이장 물결(2차원 파동). 도구가 휘젓거나, 면이 드나들거나, 방울이 떨어지면 물결이 일어 그릇 벽에서 되돌아온다.
  // 뜬 것(고명·건더기): 면 더미 위나 수면에 얹혀, 밑의 면이 빠지면 가라앉고, 면과 도구에 밀려 떠다니고, 벽과 서로에게 막힌다.
  // 여기는 전부 보이는 쪽의 물리다. 면을 집고 먹는 규칙에는 영향을 주지 않는다.
  var WN = 48, wh, wv, wmask, wdx = 0.003, floaters = [], floatIMs = [], GN = 24, gH = new Float32Array(GN * GN), gVX = new Float32Array(GN * GN), gVZ = new Float32Array(GN * GN), gC = new Float32Array(GN * GN);
  var brothPos, brothNor, brothXZ, tipPrev = [0, 0, 0, 0, 0, 0], fd = new THREE.Object3D();
  function brothGeometry(br) {
    var NR = 30, NS = 80, n = 1 + NR * NS, pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), uv = new Float32Array(n * 2), idx = [], r, k, a, v;
    nor[1] = 1; uv[0] = uv[1] = 0.5;
    for (r = 1; r <= NR; r++) for (k = 0; k < NS; k++) {
      v = 1 + (r - 1) * NS + k; a = k / NS * 6.2832; var rad = br * Math.pow(r / NR, 0.85);
      pos[v * 3] = Math.cos(a) * rad; pos[v * 3 + 2] = Math.sin(a) * rad; nor[v * 3 + 1] = 1; uv[v * 2] = 0.5 + pos[v * 3] / br * 0.5; uv[v * 2 + 1] = 0.5 - pos[v * 3 + 2] / br * 0.5;
    }
    for (k = 0; k < NS; k++) idx.push(0, 1 + (k + 1) % NS, 1 + k);
    for (r = 1; r < NR; r++) for (k = 0; k < NS; k++) { var a0 = 1 + (r - 1) * NS + k, a1 = 1 + (r - 1) * NS + (k + 1) % NS, b0 = a0 + NS, b1 = a1 + NS; idx.push(a0, a1, b1, a0, b1, b0); }
    var g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage)); g.setAttribute('normal', new THREE.BufferAttribute(nor, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); g.setIndex(idx); brothPos = pos; brothNor = nor; brothXZ = n - NS;      // 마지막 고리(벽에 닿는 곳)는 움직이지 않는다
    return g;
  }
  function waveReset(br) {
    wh = new Float32Array(WN * WN); wv = new Float32Array(WN * WN); wmask = new Uint8Array(WN * WN); wdx = 2 * br / (WN - 1);
    for (var j = 0; j < WN; j++) for (var i = 0; i < WN; i++) { var x = -br + i * wdx, z = -br + j * wdx; wmask[j * WN + i] = x * x + z * z <= br * br ? 1 : 0; }
  }
  function disturb(x, z, a) {
    if (x * x + z * z > brothR * brothR) return;
    var c = Math.round((z + brothR) / wdx) * WN + Math.round((x + brothR) / wdx);
    if (wmask[c]) wv[c] = Math.max(-0.09, Math.min(0.09, wv[c] + a));
  }
  function waveAt(x, z) {
    var fx = (x + brothR) / wdx, fz = (z + brothR) / wdx, i = Math.floor(fx), j = Math.floor(fz);
    if (i < 0 || j < 0 || i >= WN - 1 || j >= WN - 1) return 0;
    var u = fx - i, v = fz - j, c = j * WN + i;
    return (wh[c] * (1 - u) + wh[c + 1] * u) * (1 - v) + (wh[c + WN] * (1 - u) + wh[c + WN + 1] * u) * v;
  }
  function waveStep(dt) {
    var k = (0.2 / wdx) * (0.2 / wdx) * dt, damp = Math.exp(-2.2 * dt), i, j, c, h;
    for (j = 1; j < WN - 1; j++) for (i = 1; i < WN - 1; i++) {
      c = j * WN + i; if (!wmask[c]) continue; h = wh[c];       // 벽 너머 칸은 제 값으로 친다: 물결이 벽에서 되돌아온다
      wv[c] = (wv[c] + k * ((wmask[c - 1] ? wh[c - 1] : h) + (wmask[c + 1] ? wh[c + 1] : h) + (wmask[c - WN] ? wh[c - WN] : h) + (wmask[c + WN] ? wh[c + WN] : h) - 4 * h)) * damp;
    }
    for (c = 0; c < WN * WN; c++) if (wmask[c]) wh[c] = Math.max(-0.004, Math.min(0.004, (wh[c] + wv[c] * dt) * 0.998));
  }
  function floatObj(o, r, lift) {
    o.rotation.order = 'YXZ';
    floaters.push({ o: o, r: r, lift: lift, x: o.position.x, z: o.position.z, y: o.position.y, vx: 0, vz: 0, yaw: o.rotation.y, rx0: o.rotation.x, rz0: o.rotation.z, tx: 0, tz: 0, solid: 1 });
  }
  function floatInst(im, idx, d, r, lift) {
    floaters.push({ im: im, idx: idx, r: r, lift: lift, x: d.position.x, z: d.position.z, y: d.position.y, vx: 0, vz: 0, yaw: d.rotation.y, rx0: d.rotation.x, rz0: d.rotation.z, tx: 0, tz: 0, solid: 0,
                    sx: d.scale.x, sy: d.scale.y, sz: d.scale.z, ord: d.rotation.order });
  }
  function pileAt(x, z) {            // 그 자리의 면 더미 꼭대기 높이. 면이 없으면 -1.
    var i = Math.floor((x + 0.1) / 0.2 * GN), j = Math.floor((z + 0.1) / 0.2 * GN);
    return i < 0 || j < 0 || i >= GN || j >= GN ? -1 : gH[j * GN + i];
  }
  function updateFluid(S, h, dt) {
    if (dt <= 0) return;
    var x = S.x, v = S.v, n = S.n, i, a, c, k, f, g;
    // 면이 수면 가까이에서 움직이면 물결이 인다. 같은 김에 더미 높이와 면의 흐름을 격자에 모은다.
    gH.fill(-1); gVX.fill(0); gVZ.fill(0); gC.fill(0);
    for (i = 0; i < n; i++) {
      if (!S.active[i]) continue; a = i * 3;
      var py = x[a + 1], sp2 = v[a] * v[a] + v[a + 1] * v[a + 1] + v[a + 2] * v[a + 2];
      if (py > brothY + 0.05) continue;
      if (sp2 > 0.0009 && py > brothY - 0.004 && py < brothY + 0.004) disturb(x[a], x[a + 2], Math.max(-0.02, Math.min(0.02, v[a + 1] * 0.05)) - Math.sqrt(sp2) * 0.004);
      var gi = Math.floor((x[a] + 0.1) / 0.2 * GN), gj = Math.floor((x[a + 2] + 0.1) / 0.2 * GN); if (gi < 0 || gj < 0 || gi >= GN || gj >= GN) continue; c = gj * GN + gi;
      if (sp2 < 0.03 && py > gH[c]) gH[c] = py;
      if (py > brothY - 0.012) { gVX[c] += v[a]; gVZ[c] += v[a + 2]; gC[c]++; }
    }
    // 도구 끝: 잠겨서 움직이면 휘젓고, 수면을 뚫을 때 출렁인다
    var tips = [], fk = R.tool === 'fork', hg = fk ? 0 : S.gapEff * 0.5;
    for (k = fk ? 0 : -1; k <= (fk ? 0 : 1); k += 2) tips.push(h.P[0] + h.A[0] * hg * k, h.P[1] + h.A[1] * hg * k, h.P[2] + h.A[2] * hg * k);
    for (k = 0; k < tips.length; k += 3) {
      var tvx = (tips[k] - tipPrev[k]) / dt, tvy = (tips[k + 1] - tipPrev[k + 1]) / dt, tvz = (tips[k + 2] - tipPrev[k + 2]) / dt;
      if (Math.abs(tvx) + Math.abs(tvy) + Math.abs(tvz) > 3) tvx = tvy = tvz = 0;       // 판이 바뀌어 순간이동한 경우
      if (tips[k + 1] < brothY + 0.002) disturb(tips[k], tips[k + 2], -Math.hypot(tvx, tvz) * 0.05 - tvy * 0.12);
      tipPrev[k] = tips[k]; tipPrev[k + 1] = tips[k + 1]; tipPrev[k + 2] = tips[k + 2];
      tips['v' + k] = [tvx, tvz];
    }
    waveStep(dt * 0.5); waveStep(dt * 0.5);
    // 국물 면을 물결 높이로 움직인다
    for (i = 0; i < brothXZ; i++) {
      a = i * 3; var bx = brothPos[a], bz = brothPos[a + 2], hh = waveAt(bx, bz);
      brothPos[a + 1] = hh; var sx = (waveAt(bx + wdx, bz) - waveAt(bx - wdx, bz)) / (2 * wdx), sz = (waveAt(bx, bz + wdx) - waveAt(bx, bz - wdx)) / (2 * wdx), il = 1 / Math.sqrt(sx * sx + sz * sz + 1);
      brothNor[a] = -sx * il; brothNor[a + 1] = il; brothNor[a + 2] = -sz * il;
    }
    broth.geometry.attributes.position.needsUpdate = true; broth.geometry.attributes.normal.needsUpdate = true;
    // 뜬 것들
    var Rb = C.BOWL.R, drag = Math.exp(-9 * dt);       // 뜬 것은 금방 멈춘다(덜 감쇠하면 고명이 쉴 새 없이 떠다녔다)
    for (i = 0; i < floaters.length; i++) {
      f = floaters[i];
      var gi2 = Math.floor((f.x + 0.1) / 0.2 * GN), gj2 = Math.floor((f.z + 0.1) / 0.2 * GN); c = Math.max(0, Math.min(GN * GN - 1, gj2 * GN + gi2));
      var rr = f.r * 0.6, p0 = pileAt(f.x, f.z), px1 = pileAt(f.x + rr, f.z), px0 = pileAt(f.x - rr, f.z), pz1 = pileAt(f.x, f.z + rr), pz0 = pileAt(f.x, f.z - rr);
      var sum = 0, cnt = 0; [p0, px1, px0, pz1, pz0].forEach(function (p) { if (p > 0) { sum += p; cnt++; } });
      var wy = brothY + waveAt(f.x, f.z), rest = Math.max(wy, cnt >= (f.solid ? 2 : 1) ? sum / cnt + 0.0022 : -1) + f.lift;
      f.y += (rest - f.y) * Math.min(1, (rest > f.y ? 14 : 5) * dt);          // 밀려 올라갈 때는 빠르게, 가라앉을 때는 천천히
      if (gC[c] > 0 && f.y - f.lift < brothY + 0.03) { var cp = Math.min(1, (f.solid ? 0.8 : 1.2) * dt); f.vx += (gVX[c] / gC[c] - f.vx) * cp; f.vz += (gVZ[c] / gC[c] - f.vz) * cp; }   // 면이 움직이면 같이 끌려간다
      f.vx -= (waveAt(f.x + wdx, f.z) - waveAt(f.x - wdx, f.z)) / (2 * wdx) * 0.5 * dt; f.vz -= (waveAt(f.x, f.z + wdx) - waveAt(f.x, f.z - wdx)) / (2 * wdx) * 0.5 * dt;   // 물결의 비탈을 타고 흐른다
      for (k = 0; k < tips.length; k += 3) {
        if (tips[k + 1] > f.y + 0.014) continue;
        var dx = f.x - tips[k], dz = f.z - tips[k + 2], dd = Math.hypot(dx, dz), lim = f.r + 0.0035;
        if (dd < lim && dd > 1e-6) { var push = (lim - dd) / dd; f.x += dx * push * 0.6; f.z += dz * push * 0.6; f.vx += dx / dd * 0.03 + tips['v' + k][0] * 0.2; f.vz += dz / dd * 0.03 + tips['v' + k][1] * 0.2; }
      }
      f.vx *= drag; f.vz *= drag; f.x += f.vx * dt; f.z += f.vz * dt;
      var hy = Math.max(0, Math.min(Rb, f.y - f.lift)), rw = Math.sqrt(Math.max(1e-6, Rb * Rb - (hy - Rb) * (hy - Rb))) - f.r * 0.85, dr = Math.hypot(f.x, f.z);
      if (dr > rw && dr > 1e-6) { var nx = f.x / dr, nz = f.z / dr, vn = f.vx * nx + f.vz * nz; f.x = nx * rw; f.z = nz * rw; if (vn > 0) { f.vx -= vn * nx * 1.3; f.vz -= vn * nz * 1.3; } }
      if (f.solid) {
        for (k = i + 1; k < floaters.length; k++) {
          g = floaters[k]; if (!g.solid) continue;
          var ex = g.x - f.x, ez = g.z - f.z, ed = Math.hypot(ex, ez), el = (f.r + g.r) * 0.86;
          if (ed < el && ed > 1e-6) { var q = (el - ed) / ed * 0.5; f.x -= ex * q; f.z -= ez * q; g.x += ex * q; g.z += ez * q; }
        }
        // 얹힌 자리의 기울기대로 기운다
        var txg = pz1 > 0 && pz0 > 0 ? Math.atan((pz1 - pz0) / (2 * rr)) * 0.7 : 0, tzg = px1 > 0 && px0 > 0 ? -Math.atan((px1 - px0) / (2 * rr)) * 0.7 : 0;
        f.tx += (Math.max(-0.5, Math.min(0.5, txg)) - f.tx) * Math.min(1, 5 * dt); f.tz += (Math.max(-0.5, Math.min(0.5, tzg)) - f.tz) * Math.min(1, 5 * dt);
        f.yaw += (f.vx * f.z - f.vz * f.x) * 5 * dt;
        f.o.position.set(f.x, f.y, f.z); f.o.rotation.set(f.rx0 + f.tx, f.yaw, f.rz0 + f.tz);
      } else {
        fd.rotation.order = f.ord; fd.position.set(f.x, f.y, f.z); fd.rotation.set(f.rx0, f.yaw, f.rz0); fd.scale.set(f.sx, f.sy, f.sz); fd.updateMatrix(); f.im.setMatrixAt(f.idx, fd.matrix);
      }
    }
    for (i = 0; i < floatIMs.length; i++) floatIMs[i].instanceMatrix.needsUpdate = true;
  }

  function ripple(px, pz) {
    if (px * px + pz * pz > brothR * brothR) return;
    disturb(px, pz, -0.05);
    for (var i = 0; i < ripples.length && ripples[i].userData.t < 1; i++);
    if (i < ripples.length) { ripples[i].userData.t = 0; ripples[i].position.set(px, brothY + 0.0007, pz); ripples[i].visible = true; }
  }
  // 국물에서 막 건진 면은 젖어 있고, 젖은 면에서는 방울이 떨어진다. 수면에 닿으면 잔물결, 식탁에 닿으면 얼룩이 남는다.
  function updateDrops(S, dt) {
    var x = S.x, n = S.n, i, k, a, o, splashN = 0;
    if (!wet || wet.length !== n) wet = new Float32Array(n);
    for (i = 0; i < n; i++) { if (!S.active[i]) { wet[i] = 0; continue; } if (x[i * 3 + 1] < brothY + 0.004) { if (wet[i] < 0.97 && S.v[i * 3 + 1] < -0.3 && splashN < 3) { splashN++; ripple(x[i * 3], x[i * 3 + 2]); R.splash++; } wet[i] = 1; } else if (wet[i] > 0) wet[i] -= dt * 0.22; }
    for (k = 0; k < 14; k++) {
      i = (Math.random() * n) | 0; a = i * 3;
      if (!S.active[i] || wet[i] < 0.25 || x[a + 1] < brothY + 0.02 || Math.random() > wet[i] * 0.3) continue;
      for (o = 0; o < dropN && dropS[o * 5 + 4]; o++);
      if (o === dropN) break;
      dropS[o * 5] = x[a]; dropS[o * 5 + 1] = x[a + 1] - 0.002; dropS[o * 5 + 2] = x[a + 2]; dropS[o * 5 + 3] = 0; dropS[o * 5 + 4] = 1; wet[i] -= 0.2; R.dbg.drops++;
    }
    var Rb = C.BOWL.R, rimR2 = Rb * Rb - (C.BOWL.rim - Rb) * (C.BOWL.rim - Rb);
    for (o = 0; o < dropN; o++) {
      k = o * 5;
      if (dropS[k + 4]) {
        dropS[k + 3] -= 6 * dt; dropS[k + 1] += dropS[k + 3] * dt;
        var r2 = dropS[k] * dropS[k] + dropS[k + 2] * dropS[k + 2], hit = 0;
        if (r2 < brothR * brothR) { if (dropS[k + 1] <= brothY) hit = 1; }
        else if (r2 < rimR2) { if (dropS[k + 1] <= Rb - Math.sqrt(Rb * Rb - r2)) hit = 3; }
        else if (dropS[k + 1] <= 0.0012) hit = 2;
        if (hit) {
          dropS[k + 4] = 0; R.dbg['hit' + hit]++;
          if (hit === 1) ripple(dropS[k], dropS[k + 2]);
          else if (hit === 2 && r2 < 0.3 * 0.3) {
            i = stainN % STAIN_MAX; stainN++; var sr = 0.0018 + Math.random() * 0.0022;
            dm4.position.set(dropS[k], 0.0013, dropS[k + 2]); dm4.rotation.set(-Math.PI / 2, 0, 0); dm4.scale.set(sr, sr * (0.8 + Math.random() * 0.4), 1); dm4.updateMatrix();
            stains.setMatrixAt(i, dm4.matrix); stains.count = Math.min(stainN, STAIN_MAX); stains.instanceMatrix.needsUpdate = true;
          }
        }
      }
      dm4.rotation.set(0, 0, 0);
      if (dropS[k + 4]) { dm4.position.set(dropS[k], dropS[k + 1], dropS[k + 2]); var st = Math.min(1.8, 1 + Math.abs(dropS[k + 3]) * 0.9); dm4.scale.set(1 / Math.sqrt(st), st, 1 / Math.sqrt(st)); }
      else { dm4.position.set(0, -9, 0); dm4.scale.setScalar(1); }
      dm4.updateMatrix(); drops.setMatrixAt(o, dm4.matrix);
    }
    drops.instanceMatrix.needsUpdate = true;
    for (i = 0; i < ripples.length; i++) {
      var rp = ripples[i], t = rp.userData.t; if (t >= 1) { rp.visible = false; continue; }
      t = rp.userData.t = t + dt * 1.25; rp.scale.setScalar(0.003 + t * 0.017); rp.material.opacity = 0.55 * (1 - t) * (1 - t);
    }
  }

  function wisp(x, y, z, vx, vy, vz, alpha, grow, life) {
    var w = wisps[wispI++ % wisps.length], u = w.userData;
    w.position.set(x, y, z); w.visible = true; u.t = 0; u.vx = vx; u.vy = vy; u.vz = vz; u.a = alpha; u.g = grow; u.life = life;
  }
  // 김은 온도를 눈으로 읽게 해 준다: 김이 오르는 면은 아직 뜨겁고, 불어서 김이 잦아들면 먹을 만하다.
  function updateWisps(S, dt) {
    var x = S.x, n = S.n, M = S.mouth, k, i, a;
    for (k = 0; k < 6; k++) {
      i = (Math.random() * n) | 0; a = i * 3;
      if (!S.active[i] || x[a + 1] < brothY + 0.02) continue;
      var hot = (S.temp[i] - S.burnTemp) / 25; if (hot <= 0 || Math.random() > hot) continue;
      wisp(x[a], x[a + 1] + 0.003, x[a + 2], (Math.random() - 0.5) * 0.02, 0.05 + Math.random() * 0.03, (Math.random() - 0.5) * 0.02, 0.10 + 0.14 * Math.min(1, hot), 0.05, 0.9);
    }
    if (M.blow && Math.random() < 0.6) wisp(M.x + M.dx * 0.02, M.y + M.dy * 0.02, M.z + M.dz * 0.02, M.dx * 0.5 + (Math.random() - 0.5) * 0.08, M.dy * 0.5 + (Math.random() - 0.5) * 0.08, M.dz * 0.5 + (Math.random() - 0.5) * 0.08, 0.10, 0.09, 0.35);
    for (k = 0; k < wisps.length; k++) {
      var w = wisps[k], u = w.userData; if (u.t >= 1) { w.visible = false; continue; }
      u.t += dt / u.life; w.position.x += u.vx * dt; w.position.y += u.vy * dt; w.position.z += u.vz * dt;
      w.scale.setScalar(0.012 + u.t * u.g);
      var near = Math.min(1, Math.max(0, (w.position.distanceTo(cam.position) - 0.05) / 0.12));
      w.material.opacity = u.a * Math.sin(Math.min(1, u.t) * 3.1416) * (0.35 + 0.65 * near);
    }
  }

  R.buildNoodles = function (S) {
    if (tube) { scene.remove(tube); tubeGeo.dispose(); tube.material.dispose(); }
    PLY = S.type.ply || 1;
    var rings = S.n * SUB * PLY, T = S.type, r7 = rnd(77), col = new Float32Array(rings * RAD * 3), base = new THREE.Color(T.color), i, j;
    tubePos = new Float32Array(rings * RAD * 3); tubeNor = new Float32Array(rings * RAD * 3);
    tubeIdx = new Uint32Array(rings * RAD * 6);
    tubeBase = new Float32Array(PLY * S.strands * 3); tubeCol = col;
    for (var p = 0; p < PLY; p++) for (var s = 0; s < S.strands; s++) {       // 올마다 밝기와 색을 조금씩 다르게
      var v = 0.88 + r7() * 0.18, warm = (r7() - 0.5) * 0.05, per = S.nodes * SUB * RAD, st = (p * S.strands + s) * per;
      for (i = st; i < st + per; i++) {
        if (T.rainbow && i === st) base.setHSL(((s * 0.137) % 1), 0.75, 0.6);      // 무지개 면: 가닥마다 다른 색
        j = i * 3; col[j] = Math.min(1, base.r * v + warm); col[j + 1] = base.g * v; col[j + 2] = Math.max(0, base.b * v - warm);
        if (i === st) { tubeBase[(p * S.strands + s) * 3] = col[j]; tubeBase[(p * S.strands + s) * 3 + 1] = col[j + 1]; tubeBase[(p * S.strands + s) * 3 + 2] = col[j + 2]; }
      }
    }
    tubeGeo = new THREE.BufferGeometry();
    tubeGeo.setAttribute('position', new THREE.BufferAttribute(tubePos, 3).setUsage(THREE.DynamicDrawUsage));
    tubeGeo.setAttribute('normal', new THREE.BufferAttribute(tubeNor, 3).setUsage(THREE.DynamicDrawUsage));
    tubeGeo.setAttribute('color', new THREE.BufferAttribute(col, 3).setUsage(THREE.DynamicDrawUsage));
    tubeGeo.setIndex(new THREE.BufferAttribute(tubeIdx, 1).setUsage(THREE.DynamicDrawUsage));
    tube = new THREE.Mesh(tubeGeo, new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: Math.max(0.12, 0.3 - 0.18 * (R.gloss || 0)), clearcoat: Math.max(0.3, Math.min(1, 0.85 + 0.3 * (R.gloss || 0))), clearcoatRoughness: 0.1,
                                                                    sheen: 0.4, sheenColor: new THREE.Color(0xfff2d0), envMapIntensity: 0.9 }));
    tube.frustumCulled = false; tube.castShadow = true; tube.receiveShadow = true; scene.add(tube);
    topoSeen = -1;
  };

  // 그리기 전에 가닥을 편다. 물리 마디는 6mm 마다 제멋대로 꺾여 있어 그대로 이으면 면이 구불구불한 토막처럼 보인다.
  // 이웃 마디와 평균을 내는 일을 몇 번 되풀이하면 길고 매끈한 곡선이 된다. 끝 마디와 끊긴 자리는 그대로 둔다.
  var smA, smB;
  function smoothed(S) {
    var n = S.n, src = S.x, dst, pass, i, a;
    if (!smA || smA.length !== n * 3) { smA = new Float32Array(n * 3); smB = new Float32Array(n * 3); }
    for (pass = 0; pass < C.ART.noodleSmooth; pass++) {
      dst = pass % 2 ? smB : smA;
      for (i = 0; i < n; i++) {
        a = i * 3;
        if (S.active[i] && i > 0 && S.seg[i - 1] && S.seg[i]) {
          dst[a] = (src[a - 3] + 2 * src[a] + src[a + 3]) * 0.25; dst[a + 1] = (src[a - 2] + 2 * src[a + 1] + src[a + 4]) * 0.25; dst[a + 2] = (src[a - 1] + 2 * src[a + 2] + src[a + 5]) * 0.25;
        } else { dst[a] = src[a]; dst[a + 1] = src[a + 1]; dst[a + 2] = src[a + 2]; }
      }
      src = dst;
    }
    return src;
  }

  // 관 모양 면. 마디 사이는 Catmull-Rom 곡선으로 보간하고, 단면은 타원(넓은 면은 납작하게)이다.
  // 단면의 넓은 축은 가닥을 따라 이어 받는다(평행 이동): 고리마다 새로 고르면 리본이 뒤틀린다.
  // curl: 라면의 곱슬. 물리와 무관하게 보이는 위치만 물결친다.
  function updateTube(S) {
    var x = smoothed(S), n = S.n, W0 = S.type.drawW, T0 = S.type.drawT, curl = S.type.curl || 0, cf = S.type.curlFreq || 0.95, plyR = S.type.plyR || 0, nodes = S.nodes, i, j, k, a, o, p;
    var ringF = SUB * RAD * 3, plyStep = n * ringF;
    var ax = 1, ay = 0, az = 0, carry = false;
    for (i = 0; i < n; i++) {
      a = i * 3; o = i * SUB * RAD * 3;
      if (!S.active[i]) { for (p = 0; p < PLY; p++) for (k = p * plyStep + o; k < p * plyStep + o + ringF; k += 3) { tubePos[k] = 0; tubePos[k + 1] = -9; tubePos[k + 2] = 0; } carry = false; continue; }
      var hasPrev = i > 0 && S.seg[i - 1], hasNext = S.seg[i] === 1;
      var p1x = x[a], p1y = x[a + 1], p1z = x[a + 2], p0x, p0y, p0z, p2x, p2y, p2z, p3x, p3y, p3z;
      if (hasNext) {
        p2x = x[a + 3]; p2y = x[a + 4]; p2z = x[a + 5];
        if (hasPrev) { p0x = x[a - 3]; p0y = x[a - 2]; p0z = x[a - 1]; } else { p0x = 2 * p1x - p2x; p0y = 2 * p1y - p2y; p0z = 2 * p1z - p2z; }
        if (S.seg[i + 1]) { p3x = x[a + 6]; p3y = x[a + 7]; p3z = x[a + 8]; } else { p3x = 2 * p2x - p1x; p3y = 2 * p2y - p1y; p3z = 2 * p2z - p1z; }
      }
      if (!hasPrev) carry = false;
      var strandPh = ((i / nodes) | 0) * 1.7;
      for (j = 0; j < SUB; j++) {
        var px, py, pz, tx, ty, tz;
        if (hasNext) {
          var u = j / SUB, u2 = u * u, u3 = u2 * u;
          // B-스플라인: 마디를 정확히 지나지 않고 부드럽게 따라간다. 마디를 꼭 지나는 곡선(Catmull-Rom)은
          // 더미 속 마디의 잔 꺾임까지 그대로 그려, 관이 울퉁불퉁한 콩깍지처럼 보였다.
          var c0 = (1 - u) * (1 - u) * (1 - u) / 6, c1 = (3 * u3 - 6 * u2 + 4) / 6, c2 = (-3 * u3 + 3 * u2 + 3 * u + 1) / 6, c3 = u3 / 6;
          px = c0 * p0x + c1 * p1x + c2 * p2x + c3 * p3x; py = c0 * p0y + c1 * p1y + c2 * p2y + c3 * p3y; pz = c0 * p0z + c1 * p1z + c2 * p2z + c3 * p3z;
          var d0 = -(1 - u) * (1 - u), d1 = 3 * u2 - 4 * u, d2 = -3 * u2 + 2 * u + 1, d3 = u2;
          tx = d0 * p0x + d1 * p1x + d2 * p2x + d3 * p3x; ty = d0 * p0y + d1 * p1y + d2 * p2y + d3 * p3y; tz = d0 * p0z + d1 * p1z + d2 * p2z + d3 * p3z;
        } else {            // 가닥의 끝 마디: 고리 하나만 쓴다
          px = p1x; py = p1y; pz = p1z;
          if (hasPrev) { tx = p1x - x[a - 3]; ty = p1y - x[a - 2]; tz = p1z - x[a - 1]; } else { tx = 0; ty = 1; tz = 0; }
        }
        var tl = Math.hypot(tx, ty, tz);
        if (tl < 1e-9) { tx = 0; ty = 1; tz = 0; } else { tx /= tl; ty /= tl; tz /= tl; }
        if (carry) { var dd = ax * tx + ay * ty + az * tz; ax -= tx * dd; ay -= ty * dd; az -= tz * dd; }
        var al = carry ? Math.hypot(ax, ay, az) : 0;
        if (al < 1e-4) {      // 새 가닥의 시작: 넓은 축을 수평으로 잡는다(국물에 누운 면이 납작하게 보이도록)
          if (Math.abs(ty) < 0.9) { ax = -tz; ay = 0; az = tx; } else { ax = 1 - tx * tx; ay = -ty * tx; az = -tz * tx; }
          al = Math.hypot(ax, ay, az);
        }
        ax /= al; ay /= al; az /= al; carry = true;
        var bx = ty * az - tz * ay, by = tz * ax - tx * az, bz = tx * ay - ty * ax;
        var end = (!hasPrev && j === 0) || !hasNext, W = end ? W0 * 0.55 : W0, Tk = end ? T0 * 0.55 : T0;   // 끝은 오므려 둥글게 맺는다(뭉툭하게 잘린 끝은 토막처럼 보인다)
        // 입 앞(카메라에서 9cm)의 면은 원근 때문에 바나나만 하게 보였다 → 카메라에 가까울수록 조금 가늘게 그린다.
        var cd = Math.hypot(px - cam.position.x, py - cam.position.y, pz - cam.position.z), thin = cd > 0.24 ? 1 : cd < 0.08 ? 0.5 : 0.5 + (cd - 0.08) * 3.125;
        W *= thin; Tk *= thin;
        // 물리 가닥 하나를 가는 면 여러 올로 그린다. 올은 중심선 둘레에 놓이고 저마다 따로 구불거린다.
        // (굵은 관 하나로 그렸을 때는 면이 아니라 마카로니나 콩으로 보였다.)
        var ring = i * SUB + j;
        // 국물에 잠긴 깊이만큼 국물색에 묻힌다. 수면에서 딱 잘리면 살짝 솟은 부분만 밝게 남아 콩알이 떠 있는 것처럼 보였다.
        var fog = (brothY + 0.001 - py) / 0.022; fog = fog < 0 ? 0 : fog > 1 ? 0.9 : fog * 0.9;
        var sIdx = (i / nodes) | 0;
        for (p = 0; p < PLY; p++) {
          var w = p * plyStep + o + j * RAD * 3, qx = px, qy = py, qz = pz;
          if (plyR) {
            var th = p * 6.2832 / PLY + strandPh + ring * 0.045, oc = Math.cos(th) * plyR * thin, os = Math.sin(th) * plyR * 0.8 * thin;
            qx += ax * oc + bx * os; qy += ay * oc + by * os; qz += az * oc + bz * os;
          }
          if (curl) {
            var ph = ring * cf * (1 + p * 0.07) + strandPh + p * 2.3, cs = Math.sin(ph) * curl, cc = Math.cos(ph * 0.83 + p) * curl * 0.5;
            qx += ax * cs + bx * cc; qy += ay * cs + by * cc; qz += az * cs + bz * cc;
          }
          var bo = (p * S.strands + sIdx) * 3, cr = tubeBase[bo] + (soupCol.r - tubeBase[bo]) * fog, cg = tubeBase[bo + 1] + (soupCol.g - tubeBase[bo + 1]) * fog, cb = tubeBase[bo + 2] + (soupCol.b - tubeBase[bo + 2]) * fog;
          for (k = 0; k < RAD; k++, w += 3) {
            tubeCol[w] = cr; tubeCol[w + 1] = cg; tubeCol[w + 2] = cb;
            var cw = cosT[k], sw = sinT[k];
            tubePos[w] = qx + ax * cw * W + bx * sw * Tk; tubePos[w + 1] = qy + ay * cw * W + by * sw * Tk; tubePos[w + 2] = qz + az * cw * W + bz * sw * Tk;
            var nx = ax * cw * Tk + bx * sw * W, ny = ay * cw * Tk + by * sw * W, nz = az * cw * Tk + bz * sw * W, nl = Math.hypot(nx, ny, nz) || 1;
            tubeNor[w] = nx / nl; tubeNor[w + 1] = ny / nl; tubeNor[w + 2] = nz / nl;
          }
        }
        if (!hasNext) break;
      }
    }
    tubeGeo.attributes.position.needsUpdate = true; tubeGeo.attributes.normal.needsUpdate = true; tubeGeo.attributes.color.needsUpdate = true;
    if (topoSeen !== S.topo) {          // 끊기거나 먹힌 자리는 면을 잇지 않는다
      var c = 0;
      for (p = 0; p < PLY; p++) for (i = 0; i < n - 1; i++) {
        if (!S.seg[i] || !S.active[i] || !S.active[i + 1]) continue;
        for (j = 0; j < SUB; j++) {
          var r0 = ((p * n + i) * SUB + j) * RAD, r1 = r0 + RAD;
          for (k = 0; k < RAD; k++) {
            var k2 = (k + 1) % RAD;
            tubeIdx[c++] = r0 + k; tubeIdx[c++] = r0 + k2; tubeIdx[c++] = r1 + k;     // 바깥쪽이 앞면이 되는 순서
            tubeIdx[c++] = r0 + k2; tubeIdx[c++] = r1 + k2; tubeIdx[c++] = r1 + k;
          }
        }
      }
      tubeGeo.index.needsUpdate = true; tubeGeo.setDrawRange(0, c); topoSeen = S.topo;
    }
  }

  var vA = new THREE.Vector3(), vB = new THREE.Vector3(), basis = new THREE.Matrix4();
  // hurt: 0~1, 데거나 사레 들린 정도
  R.frame = function (S, h, time, hurt) {
    updateTube(S); if (location.search.indexOf('hidetube') >= 0) tube.visible = false;
    var dt = Math.min(0.05, Math.max(0, time - lastT)); lastT = time; updateDrops(S, dt); updateWisps(S, dt); updateFluid(S, h, dt);
    if (R.tool === 'fork') {
      var sa = R.span || 1, sb = R.wide || 1;      // 아이템으로 넓어진 도구는 보이는 모양도 넓어진다
      fork.userData.handle.scale.set(1 / sa, 1, 1 / sb);   // 넓어지는 건 살과 목뿐, 손잡이는 그대로
      fork.matrix.set(h.A[0] * sa, h.D[0], h.B[0] * sb, h.P[0],  h.A[1] * sa, h.D[1], h.B[1] * sb, h.P[1],  h.A[2] * sa, h.D[2], h.B[2] * sb, h.P[2],  0, 0, 0, 1);
      fork.matrixWorldNeedsUpdate = true;
    } else {
      // 젓가락 두 짝은 손잡이 쪽이 손에 모여 있고 끝만 벌어졌다 오므라진다(나란히 평행하게 움직이면 집게처럼 보였다).
      var SL = C.STICK.len, hgap = 0.011;
      for (var s = 0; s < 2; s++) {
        var sg2 = s ? 1 : -1, g = S.gapEff * 0.5 * sg2, hx = hgap * sg2;
        vT.set(h.P[0] + h.A[0] * g, h.P[1] + h.A[1] * g, h.P[2] + h.A[2] * g);                                                    // 끝
        vD.set(h.P[0] + h.D[0] * SL + h.A[0] * hx - vT.x, h.P[1] + h.D[1] * SL + h.A[1] * hx - vT.y, h.P[2] + h.D[2] * SL + h.A[2] * hx - vT.z).normalize();   // 끝 → 손잡이
        vA.set(h.A[0], h.A[1], h.A[2]); vA.addScaledVector(vD, -vA.dot(vD)).normalize(); vB.crossVectors(vA, vD);
        basis.makeBasis(vA, vD, vB);
        sticks[s].position.set(vT.x + vD.x * SL * 0.5, vT.y + vD.y * SL * 0.5, vT.z + vD.z * SL * 0.5);
        sticks[s].quaternion.setFromRotationMatrix(basis); sticks[s].scale.set(1, 1, R.wide || 1);
      }
    }
    if (R.flyAt) { fly.visible = true; var ft = time * 9; fly.position.set(R.flyAt[0] + Math.sin(ft) * 0.012, R.flyAt[1] + 0.006 + Math.abs(Math.sin(ft * 1.7)) * 0.01, R.flyAt[2] + Math.cos(ft * 1.3) * 0.012); fly.rotation.y = ft; fly.userData.w1.rotation.z = Math.sin(time * 90) * 0.8; fly.userData['w-1'].rotation.z = -Math.sin(time * 90) * 0.8; } else fly.visible = false;
    // 고리가 곧 커서다: 가리키는 자리(면 높이)에 놓인다
    person.visible = (R.personK || 0) > 0.2;
    guide.visible = !!R.aim && !person.visible; if (R.aim) guide.position.set(R.aim[0], R.aim[1], R.aim[2]);
    guide.material.opacity = 0.6;
    var ph = R.aim ? Math.max(0, h.P[1] - R.aim[1]) : 0; plumb.visible = guide.visible && ph > 0.004;
    if (plumb.visible) { plumb.position.set(R.aim[0], R.aim[1] + ph / 2, R.aim[2]); plumb.scale.y = ph; }
    var gsc = 1 + ph * 9;            // 높이 떠 있을수록 고리가 크고, 내려갈수록 조여든다
    if (R.catchT > 0) { R.catchT -= dt * 3; guide.visible = true; guide.position.set(h.P[0], h.P[1], h.P[2]); guide.scale.setScalar(1 + (1 - R.catchT) * 1.6); guide.material.opacity = 0.8 * Math.max(0, R.catchT); } else guide.scale.setScalar(gsc);   // 걸린 순간 고리가 퍼진다
    for (var i = 0; i < steam.length; i++) {
      var u = steam[i].userData, ph = (time * u.sp + u.ph) % 1;
      steam[i].position.set(u.x + Math.sin(time * 0.7 + u.sw) * 0.02 * ph, R.brothY + 0.01 + ph * 0.24, u.z + Math.cos(time * 0.6 + u.sw) * 0.02 * ph);
      steam[i].scale.setScalar(0.05 + ph * 0.13);
      // 얼굴을 그릇에 가까이 대면 김이 눈앞을 덮어 화면이 하얗게 뜬다 → 카메라 가까운 김은 옅게
      var near = Math.min(1, Math.max(0, (steam[i].position.distanceTo(cam.position) - 0.10) / 0.22));
      steam[i].material.opacity = Math.sin(ph * 3.1416) * 0.085 * Math.min(1, R.steamK) * near;      // 멀리서 내려다보면 김이 겹쳐 그릇 둘레가 허옇게 떴다
    }
    bumpTex.offset.set(time * 0.006, Math.sin(time * 0.31) * 0.02);
    // 초점은 도구 끝을 따라간다: 지금 만지는 것이 또렷하고 나머지는 부드럽게 흐려진다
    var want = vT.set(h.P[0], h.P[1], h.P[2]).distanceTo(cam.position);
    // 초점 거리는 0.2m 아래로 내리지 않는다: 입 앞(9cm)에 맞추면 그릇 전체가 뿌옇게 날아갔다.
    focus += (Math.max(0.2, want) - focus) * 0.08;
    post.uniforms.focus.value = focus; post.uniforms.time.value = time % 100; post.uniforms.hurt.value = hurt || 0;
    renderer.setRenderTarget(rt); renderer.render(scene, cam);
    renderer.setRenderTarget(null); renderer.render(postScene, postCam);
    // 옆에서 본 작은 화면: 면을 입으로 가져갈 때 그 사람이 먹는 모습을 옆에서 보여 준다.
    // 사람 모델의 입이 게임의 입 자리에 오도록 몸을 그릇 쪽으로 더 숙여 놓고 그린다.
    if (R.pip) {
      var pw = 300, phh = 200, px0 = innerWidth - pw - 30, py0 = 150, gv = guide.visible, pv = plumb.visible;
      person.visible = true; person.position.set(0, -0.105, -0.045); guide.visible = false; plumb.visible = false;
      pipCam.aspect = pw / phh; pipCam.updateProjectionMatrix();
      renderer.setScissorTest(true); renderer.setScissor(px0, py0, pw, phh); renderer.setViewport(px0, py0, pw, phh);
      renderer.render(scene, pipCam);
      renderer.setScissorTest(false); renderer.setViewport(0, 0, innerWidth, innerHeight);
      person.visible = false; person.position.set(0, 0, 0); guide.visible = gv; plumb.visible = pv;
    }
  };

  WTF.Render = R;
})(this);
