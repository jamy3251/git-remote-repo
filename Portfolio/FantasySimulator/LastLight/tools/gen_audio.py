"""대사 음성(Windows 내장 Heami)과 합성 효과음을 AudioSrc/에 만든다. 네트워크를 쓰지 않는다.
실행: python tools/gen_audio.py   필요: Windows, ffmpeg(rubberband), numpy
파일 이름은 C++(LLStory.cpp VoiceId)과 같은 FNV-1a 해시다. 바뀐 대사만 다시 만든다."""
import json, subprocess, sys, tempfile, wave
from pathlib import Path
import numpy as np
ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'AudioSrc'; (OUT / 'Voice').mkdir(parents=True, exist_ok=True); (OUT / 'Sfx').mkdir(exist_ok=True)
SR = 44100

def vid(speaker, text):
    h = 0x811c9dc5
    for b in f'{speaker}|{text}'.encode('utf-8'): h = ((h ^ b) * 0x01000193) & 0xffffffff
    return f'V_{h:08x}'

def lines(d):
    out = []
    add = lambda s, t: out.append((s, t)) if t and not t.startswith('(') else None
    for f in d['facts'].values():
        for k in ('true', 'again', 'fake'): add(f['who'], f.get(k))
        add(f.get('recapBy', 'boran'), f.get('recap'))
    for who, r in d['road'].items():
        for v in r.values():
            for t in (v if isinstance(v, list) else [v]): add(who, t)
    for e in d['evenings']:
        for who, L in e['who'].items():
            for l in L: add(who, l['t'])
    for L in list(d['home'].values()) + [d['rescue']]:
        for l in L: add(l['s'], l['t'])
    b = json.loads((ROOT / 'Content/Data/road.json').read_text(encoding='utf8'))
    for f in b['facts'].values(): add(f['who'], f['true'])
    for L in b['lines'].values():
        for l in L:
            if l['s']: add(l['s'], l['t'])
    g = json.loads((ROOT / 'Content/Data/ring.json').read_text(encoding='utf8'))
    for f in g['facts'].values():
        if f['who']: add(f['who'], f.get('true'))
    for k, L in g['lines'].items():
        for l in L:
            add(l.get('s', ring_speaker(k, d)), l['t'])
    return list(dict.fromkeys(out))

def ring_speaker(key, d):   # LLStory.cpp LoadRing 과 같다: 말한 사람이 없으면 열쇠 끝 이름
    w = key.rsplit('_', 1)[-1]
    return w if w in d['speakers'] else ''

def voices():
    d = json.loads((ROOT / 'Content/Data/story.json').read_text(encoding='utf8'))
    L = lines(d); want = {vid(s, t) for s, t in L}
    todo = [(s, t) for s, t in L if not (OUT / 'Voice' / f'{vid(s, t)}.wav').exists()]
    for f in (OUT / 'Voice').glob('*.wav'):
        if f.stem not in want: f.unlink()
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        (tmp / 'l.json').write_text(json.dumps([{'id': vid(s, t), 't': t} for s, t in todo], ensure_ascii=False), encoding='utf8')
        (tmp / 's.ps1').write_text('''param($d)
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$s.SelectVoice('Microsoft Heami Desktop')
foreach ($l in (Get-Content "$d/l.json" -Raw -Encoding UTF8 | ConvertFrom-Json)) { $s.SetOutputToWaveFile("$d/$($l.id).wav"); $s.Speak($l.t) }
$s.Dispose()''', encoding='utf-8-sig')
        if todo: subprocess.run(['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', str(tmp / 's.ps1'), str(tmp)], check=True)
        for s, t in todo:
            c = d['speakers'][s]; i = vid(s, t)
            subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', str(tmp / f'{i}.wav'), '-af',
                f'silenceremove=start_periods=1:start_threshold=-50dB,rubberband=pitch={c["pitch"]}:tempo={c["tempo"]},loudnorm=I=-18:TP=-2',
                '-ar', str(SR), '-ac', '1', '-c:a', 'pcm_s16le', str(OUT / 'Voice' / f'{i}.wav')], check=True)
    print(f'voice lines {len(L)}, generated {len(todo)}')

def put(name, x, peak=.8):
    x = np.asarray(x); x = x / (np.abs(x).max() + 1e-9) * peak
    with wave.open(str(OUT / 'Sfx' / f'{name}.wav'), 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR); w.writeframes((x * 32767).astype('<i2').tobytes())

def lp(x, fc):
    from scipy.signal import butter, sosfilt
    return sosfilt(butter(2, fc, fs=SR, output='sos'), x)
def bp(x, a, b):
    from scipy.signal import butter, sosfilt
    return sosfilt(butter(2, [a, b], 'band', fs=SR, output='sos'), x)
def loopable(x, n):  # 끝을 앞과 겹쳐 이음새를 없앤다
    f = np.linspace(0, 1, n); y = x[:-n].copy(); y[:n] = y[:n] * f + x[-n:] * (1 - f); return y

def sfx():
    r = np.random.default_rng(7); T = lambda s: np.arange(int(s * SR)) / SR
    def knock():
        t = T(.35); return np.sin(2*np.pi*170*t)*np.exp(-t*38) + .5*np.sin(2*np.pi*395*t)*np.exp(-t*60) + .3*bp(r.normal(size=t.size), 300, 1800)*np.exp(-t*90)
    three = np.zeros(int(1.5 * SR))
    for i in range(3):
        k = knock(); a = int(i * .34 * SR); three[a:a + k.size] += k
    put('knock3', three)
    one = np.zeros(int(2.3 * SR)); k = knock(); one[int(1.5 * SR):int(1.5 * SR) + k.size] = k; put('knock1', one)
    for i in range(4):  # 자갈 밟는 소리: 짧은 알갱이 여러 개
        x = np.zeros(int(.32 * SR))
        for _ in range(26):
            g = r.normal(size=int(r.uniform(.004, .016) * SR)); g *= np.hanning(g.size); a = int(abs(r.normal(.07, .05)) * SR) % (x.size - g.size); x[a:a + g.size] += g * r.uniform(.3, 1)
        put(f'step{i}', bp(x, 700, 6500), .5)
    t = T(13); n = r.normal(size=t.size)
    wind = lp(n, 420) * (1 + .5*np.sin(2*np.pi*t/12)) + .35*bp(n, 500, 900) * (1 + np.sin(2*np.pi*t/6 + 1)); put('wind', loopable(wind, SR), .5)
    x = lp(r.normal(size=int(9 * SR)), 260) * .25
    for _ in range(95):
        g = r.normal(size=int(r.uniform(.002, .012) * SR)); g *= np.exp(-np.linspace(0, 6, g.size)); a = r.integers(0, x.size - g.size); x[a:a + g.size] += g * r.uniform(.1, .7)
    put('fire', loopable(x, SR), .5)
    t = T(2.4); drop = np.sin(2*np.pi*np.cumsum(95*np.exp(-t*1.1)+28)/SR); put('grab', (drop + .6*lp(r.normal(size=t.size), 700)) * np.exp(-t*1.5))
    t = T(1.1); put('flare', bp(r.normal(size=t.size), 300, 3800) * np.minimum(t/.08, 1) * np.exp(-t*4), .7)
    t = T(.5); put('bowl', sum(a*np.sin(2*np.pi*f*t)*np.exp(-t*d) for f, a, d in ((820, 1, 16), (1730, .5, 24), (260, .7, 30))), .5)
    t = T(1.4); put('gone', bp(r.normal(size=t.size), 150, 900) * np.linspace(0, 1, t.size)**2 * np.exp(-((t-1.1)/.3)**2) + .4*np.sin(2*np.pi*(240-110*t)*t)*np.exp(-t*2), .6)
    t = T(.5); put('hammer', np.sin(2*np.pi*118*t)*np.exp(-t*26) + .5*np.sin(2*np.pi*290*t)*np.exp(-t*48) + .5*bp(r.normal(size=t.size), 500, 3000)*np.exp(-t*80), .8)
    t = T(7); x = np.zeros(t.size)   # 풀벌레: 높은 소리를 짧게 끊어 여럿이 겹친다
    for f, rate, ph in ((4150, 14, 0), (4620, 11, 1.1), (3780, 17, 2.3)):
        gate = np.clip(np.sin(2*np.pi*rate*t), 0, 1)**2 * (np.sin(2*np.pi*t/(2.1+ph*.4)+ph) > -.2); x += np.sin(2*np.pi*f*t) * lp(gate, 60)
    put('bugs', loopable(x, SR), .3)
    t = T(5); x = np.zeros(t.size)   # 수레 바퀴 삐걱임
    for a0 in np.arange(.1, 4.6, .74):
        n = int(.26 * SR); a = int(a0 * SR); u = np.arange(n) / SR
        x[a:a + n] += np.sign(np.sin(2*np.pi*np.cumsum(r.uniform(210, 260) + 90*u/.26)/SR)) * np.hanning(n) * r.uniform(.5, 1)
    put('creak', loopable(lp(x, 1500) + .5*bp(r.normal(size=t.size), 200, 900), SR // 2), .4)
    def ding(f, n=1.2):   # 놋쇠 방울: 맞지 않는 배음 여러 개와 흔들리는 알
        t = T(n); x = sum(a*np.sin(2*np.pi*f*k*t + r.uniform(0, 6))*np.exp(-t*d) for k, a, d in ((1, 1, 4.5), (2.41, .55, 7), (3.9, .35, 11), (5.6, .2, 16)))
        return x + .25*bp(r.normal(size=t.size), 2500, 7000)*np.exp(-t*60)
    put('bell1', ding(1560), .7)   # 한 번씩: 파우
    two = np.zeros(int(1.6 * SR)); a = ding(1880); two[:a.size] += a; b = ding(1880 * 1.06); two[int(.24 * SR):int(.24 * SR) + b.size] += b * .8
    put('bell2', two, .7)          # 두 번씩: 연호
    t = T(5.5)                     # 종마루 종: 낮고 긴 놋쇠
    x = sum(a*np.sin(2*np.pi*196*k*t + r.uniform(0, 6))*np.exp(-t*dd) for k, a, dd in ((1, 1, .55), (2.0, .5, .9), (2.76, .45, 1.3), (5.4, .25, 2.4), (.5, .4, .4)))
    put('toll', x * (1 - np.exp(-t*300)), .8)
    t = T(1.1)                     # 솔이의 휘파람: 오르내리는 두 음
    f = 1450 + 380*np.sin(2*np.pi*.9*t) * (t > .35)
    x = np.sin(2*np.pi*np.cumsum(f)/SR) * np.minimum(1, t*12) * np.minimum(1, (1.1-t)*8) + .04*r.normal(size=t.size)
    put('whistle', x, .45)
    t = T(.5)                      # 흉내새·반딧새의 짧은 지저귐
    x = np.sin(2*np.pi*np.cumsum(2600 + 900*np.sin(2*np.pi*14*t))/SR) * np.exp(-t*7) * (np.sin(2*np.pi*9*t) > 0)
    put('chirp', x, .35)
    t = T(4); x = lp(r.normal(size=t.size), 500) + .3*bp(r.normal(size=t.size), 900, 2500) * (.5 + .5*np.sin(2*np.pi*.4*t))
    put('water', loopable(x, SR // 2), .35)   # 나루 물소리
    print('sfx ok')

if __name__ == '__main__':
    sfx(); voices()
