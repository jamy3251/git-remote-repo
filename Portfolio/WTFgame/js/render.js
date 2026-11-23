// 화면: 식탁과 소품, 그릇, 국물, 면(관 모양), 도구, 김, 후처리(심도·색 보정).
(function (root) {
  'use strict';
  var WTF = root.WTF = root.WTF || {};
  var C = WTF.Content, RAD = 8, SUB = 3;   // 마디 사이를 3등분해 곡선으로 잇는다 (각진 토막이 콩처럼 보였다)
  var R = {}, renderer, scene, cam, sticks = [], fork, envTex;
  var tube, tubePos, tubeNor, tubeIdx, tubeGeo, topoSeen = -1;
  var broth, soupTex, bumpTex, garnish, steam = [], cosT = [], sinT = [];
  var rt, post, postScene, postCam, focus = 0.5;
  var up = new THREE.Vector3(0, 1, 0), vD = new THREE.Vector3(), vT = new THREE.Vector3();
  for (var k = 0; k < RAD; k++) { cosT.push(Math.cos(k / RAD * 6.2832)); sinT.push(Math.sin(k / RAD * 6.2832)); }

  function canvasTex(w, h, draw, linear) {
    var c = document.createElement('canvas'); c.width = w; c.height = h;
    draw(c.getContext('2d'), w, h);
    var t = new THREE.CanvasTexture(c); if (!linear) t.colorSpace = THREE.SRGBColorSpace; return t;
  }
  function rnd(seed) { return WTF.Sim.mulberry(seed); }

  // 주변 반사: 어두운 식당에 따뜻한 등 두 개와 창 하나가 있는 환경을 그려서 쓴다
  function makeEnv() {
    var eq = canvasTex(1024, 512, function (g, w, h) {
      var gr = g.createLinearGradient(0, 0, 0, h);
      gr.addColorStop(0, '#3a2a1c'); gr.addColorStop(0.45, '#1c140e'); gr.addColorStop(1, '#0c0806'); g.fillStyle = gr; g.fillRect(0, 0, w, h);
      function glow(x, y, rx, ry, col) {
        g.save(); g.translate(x, y); g.scale(rx, ry);
        var rg = g.createRadialGradient(0, 0, 0, 0, 0, 1); rg.addColorStop(0, col); rg.addColorStop(1, 'rgba(0,0,0,0)');
        g.fillStyle = rg; g.beginPath(); g.arc(0, 0, 1, 0, 6.3); g.fill(); g.restore();
      }
      glow(w * 0.30, h * 0.16, 150, 80, 'rgba(255,225,170,1)');     // 머리 위 등
      glow(w * 0.62, h * 0.20, 90, 60, 'rgba(255,200,140,0.9)');
      glow(w * 0.88, h * 0.36, 70, 110, 'rgba(150,180,255,0.55)');  // 창
      glow(w * 0.10, h * 0.42, 220, 60, 'rgba(120,70,40,0.5)');
    });
    eq.mapping = THREE.EquirectangularReflectionMapping;
    var pm = new THREE.PMREMGenerator(renderer);
    envTex = pm.fromEquirectangular(eq).texture; pm.dispose(); eq.dispose();
    scene.environment = envTex;
  }

  R.init = function () {
    renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    document.body.insertBefore(renderer.domElement, document.body.firstChild);

    scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0e0a07);
    scene.fog = new THREE.Fog(0x0e0a07, 1.0, 2.6);
    cam = new THREE.PerspectiveCamera(50, 1, 0.01, 10);
    makeEnv();

    scene.add(new THREE.HemisphereLight(0xffe9cf, 0x2a1c12, 0.35));
    var key = new THREE.DirectionalLight(0xffdcae, 2.4);
    key.position.set(0.25, 0.9, 0.35); key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048); key.shadow.bias = -0.0005; key.shadow.normalBias = 0.0025; key.shadow.radius = 5;
    var sc = key.shadow.camera; sc.left = sc.bottom = -0.42; sc.right = sc.top = 0.42; sc.near = 0.2; sc.far = 2;
    scene.add(key);
    var cool = new THREE.PointLight(0x9fb6ff, 0.5, 2.5); cool.position.set(-0.6, 0.4, -0.45); scene.add(cool);
    var lamp = new THREE.PointLight(0xffb070, 0.6, 1.6); lamp.position.set(0.45, 0.35, 0.25); scene.add(lamp);

    // 식탁: 널빤지 네 장
    var r1 = rnd(11);
    var wood = canvasTex(1024, 1024, function (g, s) {
      for (var p = 0; p < 4; p++) {
        var y0 = p * s / 4, tone = 0.86 + r1() * 0.24;
        g.fillStyle = 'rgb(' + Math.round(104 * tone) + ',' + Math.round(66 * tone) + ',' + Math.round(40 * tone) + ')'; g.fillRect(0, y0, s, s / 4);
        for (var i = 0; i < 150; i++) {
          var y = y0 + r1() * s / 4, dark = r1() < 0.6;
          g.strokeStyle = 'rgba(' + (dark ? '40,22,10' : '176,128,84') + ',' + (0.04 + r1() * 0.11) + ')'; g.lineWidth = 0.6 + r1() * 1.8;
          g.beginPath(); g.moveTo(0, y); var yy = y;
          for (var x = 64; x <= s; x += 64) { yy += (r1() - 0.5) * 5; g.lineTo(x, yy); }
          g.stroke();
        }
        g.fillStyle = 'rgba(20,10,4,0.6)'; g.fillRect(0, y0, s, 2);
      }
    });
    wood.wrapS = wood.wrapT = THREE.RepeatWrapping; wood.repeat.set(2.2, 2.2); wood.anisotropy = 8;
    var table = new THREE.Mesh(new THREE.PlaneGeometry(4, 4), new THREE.MeshStandardMaterial({ map: wood, roughness: 0.48, envMapIntensity: 0.7 }));
    table.rotation.x = -Math.PI / 2; table.receiveShadow = true; scene.add(table);

    // 깔개
    var r4 = rnd(21);
    var cloth = canvasTex(256, 256, function (g, s) {
      g.fillStyle = '#2a2f3b'; g.fillRect(0, 0, s, s);
      for (var i = 0; i < s; i += 4) { g.fillStyle = 'rgba(255,255,255,' + (0.02 + r4() * 0.04) + ')'; g.fillRect(i, 0, 2, s); g.fillStyle = 'rgba(0,0,0,' + (0.05 + r4() * 0.08) + ')'; g.fillRect(0, i, s, 2); }
    });
    cloth.wrapS = cloth.wrapT = THREE.RepeatWrapping; cloth.repeat.set(11, 9);
    var mat = new THREE.Mesh(new THREE.PlaneGeometry(0.56, 0.46), new THREE.MeshStandardMaterial({ map: cloth, roughness: 0.95, envMapIntensity: 0.2 }));
    mat.rotation.x = -Math.PI / 2; mat.position.set(0, 0.0008, 0.03); mat.receiveShadow = true; scene.add(mat);

    // 그릇: 안쪽 구면 + 두께 + 굽. 안은 미색에 푸른 띠, 밖은 짙은 남색 유약.
    var B = C.BOWL, pts = [], i, yy, rr;
    for (i = 0; i <= 28; i++) { yy = B.rim * i / 28; rr = Math.sqrt(Math.max(0, B.R * B.R - (yy - B.R) * (yy - B.R))); pts.push(new THREE.Vector2(rr, yy + 0.004)); }
    var rimR = pts[pts.length - 1].x;
    pts.push(new THREE.Vector2(rimR + 0.003, B.rim + 0.006), new THREE.Vector2(rimR + 0.006, B.rim + 0.004));
    for (i = 26; i >= 6; i--) { yy = B.rim * i / 28; rr = Math.sqrt(Math.max(0, B.R * B.R - (yy - B.R) * (yy - B.R))); pts.push(new THREE.Vector2(rr + 0.006, yy + 0.002)); }
    pts.push(new THREE.Vector2(0.042, 0.012), new THREE.Vector2(0.042, 0), new THREE.Vector2(0.034, 0));
    var glaze = canvasTex(8, 512, function (g, w, h) {
      function band(v0, v1, col) { g.fillStyle = col; g.fillRect(0, h * (1 - v1), w, h * (v1 - v0) + 1); }
      band(0, 0.53, '#efe8da'); band(0.455, 0.485, '#2f4a78'); band(0.495, 0.502, '#2f4a78');
      band(0.53, 0.56, '#efe8da'); band(0.56, 0.95, '#1d2b45'); band(0.95, 1, '#d8cfbd');
    });
    var bowl = new THREE.Mesh(new THREE.LatheGeometry(pts, 96),
      new THREE.MeshPhysicalMaterial({ map: glaze, roughness: 0.22, clearcoat: 1, clearcoatRoughness: 0.08, envMapIntensity: 1.1, side: THREE.DoubleSide }));
    bowl.position.y = -0.004; bowl.castShadow = true; bowl.receiveShadow = true; scene.add(bowl);

    // 곁들임: 단무지 접시와 물잔 (보이기만 한다)
    var ceramic = new THREE.MeshPhysicalMaterial({ color: 0xe9e2d4, roughness: 0.25, clearcoat: 1, clearcoatRoughness: 0.1, side: THREE.DoubleSide });
    var plate = new THREE.Mesh(new THREE.LatheGeometry([[0, 0.002], [0.036, 0.002], [0.05, 0.009], [0.052, 0.008], [0.036, 0], [0, 0]].map(function (p) { return new THREE.Vector2(p[0], p[1]); }), 48), ceramic);
    plate.position.set(-0.26, 0, -0.10); plate.castShadow = plate.receiveShadow = true; scene.add(plate);
    var danMat = new THREE.MeshStandardMaterial({ color: 0xf2c531, roughness: 0.35 });
    for (i = 0; i < 4; i++) {
      var dm = new THREE.Mesh(new THREE.CylinderGeometry(0.017, 0.017, 0.0035, 28, 1, false, 0, Math.PI), danMat);
      dm.position.set(-0.275 + i * 0.011, 0.006 + i * 0.0022, -0.10 + (i % 2) * 0.004); dm.rotation.set(0.12, 0.5, 0.22); dm.castShadow = true; scene.add(dm);
    }
    var glass = new THREE.Mesh(new THREE.CylinderGeometry(0.031, 0.027, 0.095, 40, 1, true),
      new THREE.MeshPhysicalMaterial({ color: 0xffffff, transparent: true, opacity: 0.12, roughness: 0.03, metalness: 0, envMapIntensity: 2.2, side: THREE.DoubleSide, depthWrite: false }));
    glass.position.set(0.27, 0.0475, -0.15); scene.add(glass);
    var water = new THREE.Mesh(new THREE.CylinderGeometry(0.0285, 0.0262, 0.06, 40),
      new THREE.MeshPhysicalMaterial({ color: 0xcfe6f2, transparent: true, opacity: 0.16, roughness: 0.02, envMapIntensity: 1.6, depthWrite: false }));
    water.position.set(0.27, 0.031, -0.15); scene.add(water);

    // 젓가락: 옻칠
    var sg = new THREE.CylinderGeometry(0.0042, 0.0022, C.STICK.len, 12);
    var sm = new THREE.MeshPhysicalMaterial({ color: 0x4a1c12, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.12, envMapIntensity: 1.2 });
    for (i = 0; i < 2; i++) { var m = new THREE.Mesh(sg, sm); m.castShadow = true; scene.add(m); sticks.push(m); }

    // 포크: 손잡이 + 살 네 개. 위(+y)가 손 쪽, 원점이 살 끝.
    var F = C.FORK, metal = new THREE.MeshStandardMaterial({ color: 0xd4d7dc, roughness: 0.18, metalness: 1, envMapIntensity: 1.5 });
    fork = new THREE.Group();
    for (i = 0; i < 4; i++) {
      var tine = new THREE.Mesh(new THREE.CylinderGeometry(0.0013, 0.0008, F.len, 6), metal);
      tine.position.set((i - 1.5) * F.gap / 3, F.len / 2, 0); tine.castShadow = true; fork.add(tine);
    }
    var neck = new THREE.Mesh(new THREE.BoxGeometry(F.gap + 0.003, 0.012, 0.0022), metal); neck.position.y = F.len + 0.005; fork.add(neck);
    var handle = new THREE.Mesh(new THREE.CylinderGeometry(0.0045, 0.0028, F.handle, 10), metal);
    handle.position.y = F.len + 0.01 + F.handle / 2; handle.castShadow = true; fork.add(handle); fork.userData.handle = handle;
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
        '  col = aces(col * 1.08);',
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

  R.resize = function () {
    var pr = renderer.getPixelRatio(), w = innerWidth, h = innerHeight;
    renderer.setSize(w, h); cam.aspect = w / h; cam.updateProjectionMatrix();
    rt.setSize(Math.round(w * pr), Math.round(h * pr));
    post.uniforms.px.value.set(1 / w, 1 / h);
  };

  // 그릇마다 국물 색·높이, 고명, 도구가 다르다
  R.setLevel = function (L) {
    if (broth) { scene.remove(broth); broth.geometry.dispose(); broth.material.dispose(); soupTex.dispose(); }
    if (garnish) { scene.remove(garnish); garnish.geometry.dispose(); garnish.material.dispose(); garnish = null; }
    var B = C.BOWL, r2 = rnd(5), sp = L.soup;
    soupTex = canvasTex(512, 512, function (g, s) {
      var gr = g.createRadialGradient(s / 2, s / 2, 10, s / 2, s / 2, s / 2);
      gr.addColorStop(0, sp.c0); gr.addColorStop(1, sp.c1); g.fillStyle = gr; g.fillRect(0, 0, s, s);
      for (var i = 0; i < 260; i++) {       // 기름 방울
        var x = r2() * s, y = r2() * s, rad = 2 + r2() * r2() * 16;
        g.fillStyle = sp.oil + (0.10 + r2() * 0.14) + ')'; g.beginPath(); g.arc(x, y, rad, 0, 6.3); g.fill();
        g.strokeStyle = 'rgba(255,235,190,0.22)'; g.lineWidth = 1; g.stroke();
      }
    });
    var br = Math.sqrt(B.R * B.R - (L.broth - B.R) * (L.broth - B.R));
    broth = new THREE.Mesh(new THREE.CircleGeometry(br, 64),
      new THREE.MeshPhysicalMaterial({ map: soupTex, bumpMap: bumpTex, bumpScale: 0.6, transparent: true, opacity: sp.opacity,
                                       roughness: 0.06, clearcoat: 1, clearcoatRoughness: 0.04, envMapIntensity: 1.5 }));
    broth.rotation.x = -Math.PI / 2; broth.position.y = L.broth; broth.receiveShadow = true; scene.add(broth);
    if (L.garnish) {                          // 국물 가장자리에 뜬 고명 (보이기만 한다)
      var n = L.garnish.count, r6 = rnd(31), d = new THREE.Object3D();
      garnish = new THREE.InstancedMesh(new THREE.TorusGeometry(0.0032, 0.0011, 6, 14), new THREE.MeshStandardMaterial({ color: L.garnish.color, roughness: 0.5 }), n);
      for (var i = 0; i < n; i++) {
        var rr = (0.55 + 0.42 * Math.sqrt(r6())) * (br - 0.004), th = r6() * 6.2832;
        d.position.set(Math.cos(th) * rr, L.broth + 0.0006, Math.sin(th) * rr); d.rotation.set(Math.PI / 2 + (r6() - 0.5) * 0.3, 0, r6() * 3); d.scale.setScalar(0.7 + r6() * 0.7);
        d.updateMatrix(); garnish.setMatrixAt(i, d.matrix);
      }
      garnish.castShadow = true; scene.add(garnish);
    }
    R.brothY = L.broth; R.tool = L.tool; R.steamK = Math.max(0.3, (L.brothTemp - 55) / 33);
    sticks[0].visible = sticks[1].visible = L.tool !== 'fork'; fork.visible = L.tool === 'fork';
  };

  R.buildNoodles = function (S) {
    if (tube) { scene.remove(tube); tubeGeo.dispose(); tube.material.dispose(); }
    var rings = S.n * SUB, T = S.type, r7 = rnd(77), col = new Float32Array(rings * RAD * 3), base = new THREE.Color(T.color), i, j;
    tubePos = new Float32Array(rings * RAD * 3); tubeNor = new Float32Array(rings * RAD * 3);
    tubeIdx = new Uint32Array(rings * RAD * 6);
    for (var s = 0; s < S.strands; s++) {       // 가닥마다 밝기와 색을 조금씩 다르게
      var v = 0.9 + r7() * 0.16, warm = (r7() - 0.5) * 0.05;
      for (i = s * S.nodes * SUB * RAD; i < (s + 1) * S.nodes * SUB * RAD; i++) {
        j = i * 3; col[j] = Math.min(1, base.r * v + warm); col[j + 1] = base.g * v; col[j + 2] = Math.max(0, base.b * v - warm);
      }
    }
    tubeGeo = new THREE.BufferGeometry();
    tubeGeo.setAttribute('position', new THREE.BufferAttribute(tubePos, 3).setUsage(THREE.DynamicDrawUsage));
    tubeGeo.setAttribute('normal', new THREE.BufferAttribute(tubeNor, 3).setUsage(THREE.DynamicDrawUsage));
    tubeGeo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    tubeGeo.setIndex(new THREE.BufferAttribute(tubeIdx, 1).setUsage(THREE.DynamicDrawUsage));
    tube = new THREE.Mesh(tubeGeo, new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 0.38, clearcoat: 0.7, clearcoatRoughness: 0.22,
                                                                    sheen: 0.4, sheenColor: new THREE.Color(0xfff2d0), envMapIntensity: 0.9 }));
    tube.frustumCulled = false; tube.castShadow = true; tube.receiveShadow = true; scene.add(tube);
    topoSeen = -1;
  };

  // 관 모양 면. 마디 사이는 Catmull-Rom 곡선으로 보간하고, 단면은 타원(넓은 면은 납작하게)이다.
  // 단면의 넓은 축은 가닥을 따라 이어 받는다(평행 이동): 고리마다 새로 고르면 리본이 뒤틀린다.
  // curl: 라면의 곱슬. 물리와 무관하게 보이는 위치만 물결친다.
  function updateTube(S) {
    var x = S.x, n = S.n, W0 = S.type.drawW, T0 = S.type.drawT, curl = S.type.curl || 0, nodes = S.nodes, i, j, k, a, o;
    var ax = 1, ay = 0, az = 0, carry = false;
    for (i = 0; i < n; i++) {
      a = i * 3; o = i * SUB * RAD * 3;
      if (!S.active[i]) { for (k = 0; k < SUB * RAD * 3; k += 3) { tubePos[o + k] = 0; tubePos[o + k + 1] = -9; tubePos[o + k + 2] = 0; } carry = false; continue; }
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
          var c0 = -u3 + 2 * u2 - u, c1 = 3 * u3 - 5 * u2 + 2, c2 = -3 * u3 + 4 * u2 + u, c3 = u3 - u2;
          px = 0.5 * (c0 * p0x + c1 * p1x + c2 * p2x + c3 * p3x); py = 0.5 * (c0 * p0y + c1 * p1y + c2 * p2y + c3 * p3y); pz = 0.5 * (c0 * p0z + c1 * p1z + c2 * p2z + c3 * p3z);
          var d0 = -3 * u2 + 4 * u - 1, d1 = 9 * u2 - 10 * u, d2 = -9 * u2 + 8 * u + 1, d3 = 3 * u2 - 2 * u;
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
        var bx = ty * az - tz * ay, by = tz * ax - tx * az, bz = tx * ay - ty * ax, w = o + j * RAD * 3;
        var end = (!hasPrev && j === 0) || !hasNext, W = end ? W0 * 0.55 : W0, Tk = end ? T0 * 0.55 : T0;   // 끝은 오므린다
        if (curl) {
          var ph = (i * SUB + j) * 0.95 + strandPh, cs = Math.sin(ph) * curl, cc = Math.cos(ph) * curl * 0.45;
          px += ax * cs + bx * cc; py += ay * cs + by * cc; pz += az * cs + bz * cc;
        }
        for (k = 0; k < RAD; k++, w += 3) {
          var cw = cosT[k], sw = sinT[k];
          tubePos[w] = px + ax * cw * W + bx * sw * Tk; tubePos[w + 1] = py + ay * cw * W + by * sw * Tk; tubePos[w + 2] = pz + az * cw * W + bz * sw * Tk;
          var nx = ax * cw * Tk + bx * sw * W, ny = ay * cw * Tk + by * sw * W, nz = az * cw * Tk + bz * sw * W, nl = Math.hypot(nx, ny, nz) || 1;
          tubeNor[w] = nx / nl; tubeNor[w + 1] = ny / nl; tubeNor[w + 2] = nz / nl;
        }
        if (!hasNext) break;
      }
    }
    tubeGeo.attributes.position.needsUpdate = true; tubeGeo.attributes.normal.needsUpdate = true;
    if (topoSeen !== S.topo) {          // 끊기거나 먹힌 자리는 면을 잇지 않는다
      var c = 0;
      for (i = 0; i < n - 1; i++) {
        if (!S.seg[i] || !S.active[i] || !S.active[i + 1]) continue;
        for (j = 0; j < SUB; j++) {
          var r0 = (i * SUB + j) * RAD, r1 = r0 + RAD;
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
    updateTube(S);
    if (R.tool === 'fork') {
      var sa = R.span || 1, sb = R.wide || 1;      // 아이템으로 넓어진 도구는 보이는 모양도 넓어진다
      fork.userData.handle.scale.set(1 / sa, 1, 1 / sb);   // 넓어지는 건 살과 목뿐, 손잡이는 그대로
      fork.matrix.set(h.A[0] * sa, h.D[0], h.B[0] * sb, h.P[0],  h.A[1] * sa, h.D[1], h.B[1] * sb, h.P[1],  h.A[2] * sa, h.D[2], h.B[2] * sb, h.P[2],  0, 0, 0, 1);
      fork.matrixWorldNeedsUpdate = true;
    } else {
      vD.set(h.D[0], h.D[1], h.D[2]); vA.set(h.A[0], h.A[1], h.A[2]); vB.set(h.B[0], h.B[1], h.B[2]); basis.makeBasis(vA, vD, vB);
      for (var s = 0; s < 2; s++) {
        var g = S.gapEff * 0.5 * (s ? 1 : -1), L = C.STICK.len * 0.5;
        sticks[s].position.set(h.P[0] + h.A[0] * g + h.D[0] * L, h.P[1] + h.A[1] * g + h.D[1] * L, h.P[2] + h.A[2] * g + h.D[2] * L);
        sticks[s].quaternion.setFromRotationMatrix(basis); sticks[s].scale.set(1, 1, R.wide || 1);
      }
    }
    for (var i = 0; i < steam.length; i++) {
      var u = steam[i].userData, ph = (time * u.sp + u.ph) % 1;
      steam[i].position.set(u.x + Math.sin(time * 0.7 + u.sw) * 0.02 * ph, R.brothY + 0.01 + ph * 0.24, u.z + Math.cos(time * 0.6 + u.sw) * 0.02 * ph);
      steam[i].scale.setScalar(0.05 + ph * 0.13);
      // 얼굴을 그릇에 가까이 대면 김이 눈앞을 덮어 화면이 하얗게 뜬다 → 카메라 가까운 김은 옅게
      var near = Math.min(1, Math.max(0, (steam[i].position.distanceTo(cam.position) - 0.10) / 0.22));
      steam[i].material.opacity = Math.sin(ph * 3.1416) * 0.15 * R.steamK * near;
    }
    bumpTex.offset.set(time * 0.006, Math.sin(time * 0.31) * 0.02);
    // 초점은 도구 끝을 따라간다: 지금 만지는 것이 또렷하고 나머지는 부드럽게 흐려진다
    var want = vT.set(h.P[0], h.P[1], h.P[2]).distanceTo(cam.position);
    // 초점 거리는 0.2m 아래로 내리지 않는다: 입 앞(9cm)에 맞추면 그릇 전체가 뿌옇게 날아갔다.
    focus += (Math.max(0.2, want) - focus) * 0.08;
    post.uniforms.focus.value = focus; post.uniforms.time.value = time % 100; post.uniforms.hurt.value = hurt || 0;
    renderer.setRenderTarget(rt); renderer.render(scene, cam);
    renderer.setRenderTarget(null); renderer.render(postScene, postCam);
  };

  WTF.Render = R;
})(this);
