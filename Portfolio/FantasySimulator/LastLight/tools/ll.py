"""LastLight 작업 명령 모음. 창을 띄우거나 소리를 내지 않는다(play 만 예외).
  python tools/ll.py setup      마네킹 복사, 음성 생성, 컴파일, 에셋 들여오기
  python tools/ll.py build      에디터 타깃 컴파일
  python tools/ll.py test       규칙 자동 시험
  python tools/ll.py bot careful 7 [--shots] [--dist]   봇이 사흘을 플레이 (careful | gullible | cruel)
  python tools/ll.py road burn:chase 1 [--shots] [--dist] [--quit2|--quit3|--load]   봇이 첫 불빛 사흘을 플레이
      빈것 burn | call | leave | fall, 거미 chase | split | bell | both. --quit2/3 이튿날 저녁/사흘째 아침 저장까지, --load 처음 화면의 이어 하기와 같은 주소로
  python tools/ll.py ring WENS:call 1 [--shots] [--dist] [--day=300] [--quit=3|--load]   봇이 첫 고리 이레를 플레이
      길순서(N E S W 차례) : 빈것 call | burn | leave. --quit=N N일째 아침 저장까지, --load 처음 화면의 이어 하기와 같은 주소로
  python tools/ll.py package    Dist/ 에 실행 파일 만들기
  python tools/ll.py play       바로 플레이
"""
import json, os, shutil, subprocess, sys, time
from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]
UE = Path(os.environ.get('UE_ROOT', r'C:\Program Files\Epic Games\UE_5.7'))
PROJ = ROOT / 'LastLight.uproject'; CMD = UE / 'Engine/Binaries/Win64/UnrealEditor-Cmd.exe'
LOG = ROOT / 'Saved' / 'Tool'; LOG.mkdir(parents=True, exist_ok=True)
QUIET = ['-nosound', '-unattended', '-nosplash', '-nopause']

def run(args, log, timeout=3600):
    t = time.time()
    with open(LOG / log, 'w', encoding='utf8', errors='replace') as f:
        c = subprocess.run([str(a) for a in args], stdout=f, stderr=subprocess.STDOUT, creationflags=subprocess.CREATE_NO_WINDOW, timeout=timeout).returncode
    print(f'{log}: exit {c}, {time.time() - t:.0f}s'); return c
def grep(log, *keys, n=25):
    L = [l.rstrip() for l in (LOG / log).read_text(encoding='utf8', errors='replace').splitlines() if any(k in l for k in keys)]
    sys.stdout.buffer.write(('\n'.join(dict.fromkeys(L[:n])) + '\n').encode('utf8', 'replace')); sys.stdout.flush(); return L

def build():
    c = run([UE / 'Engine/Build/BatchFiles/Build.bat', 'LastLightEditor', 'Win64', 'Development', f'-Project={PROJ}', '-WaitMutex', '-NoHotReload'], 'build.log')
    if c: grep('build.log', 'error', 'Error'); sys.exit(1)
def assets():
    r = ROOT / 'Saved/import_result.json'; r.unlink(missing_ok=True)
    run([CMD, PROJ, '-run=pythonscript', f'-script={ROOT / "tools/import_assets.py"}', '-nullrhi', *QUIET], 'import.log')
    print(r.read_text(encoding='utf8') if r.exists() else 'no result'); 
    if not r.exists() or not json.loads(r.read_text(encoding='utf8'))['ok']: sys.exit(1)
def test():
    run([CMD, PROJ, '-ExecCmds=Automation RunTests LastLight; Quit', '-nullrhi', *QUIET, '-stdout'], 'test.log')
    L = grep('test.log', 'Test Completed', 'AutomationController: Error', 'LogAutomationController: Error', '음성 확인')
    if sum('Result={Success}' in l for l in L) < 9: sys.exit(1)
def road(policy, seed, *flags): return bot(policy, seed, *flags, '--road')
def bot(policy, seed, *flags):
    g1 = '--road' in flags
    shots = ROOT / 'Saved' / 'Shots' / f'{policy.replace(":", "_")}{seed}'
    dist = '--dist' in flags   # 패키지한 실행 파일로 같은 시험
    head = [ROOT / 'Dist/Windows/LastLight/Binaries/Win64/LastLight.exe'] if dist else [CMD, PROJ, '/Game/Maps/L_Road', '-game']
    if g1: head = [head[0], *([] if dist else [PROJ]), '/Game/Maps/L_Road?game=/Script/LastLight.LLRoadGame' + ('?load' if '--load' in flags else ''), *([] if dist else ['-game'])]
    a = [*head, *QUIET, f'-G{int(g1)}Bot={policy}', f'-G0Seed={seed}', '-stdout', '-benchmark', '-fps=30']
    for q in ('2', '3'):
        if f'--quit{q}' in flags: a.append(f'-G3QuitAt={q}')
    if '--shots' in flags: shutil.rmtree(shots, ignore_errors=True); shots.mkdir(parents=True); a += ['-RenderOffScreen', '-ResX=1600', '-ResY=900', '-windowed', f'-G0Shots={shots}']
    else: a += ['-nullrhi']
    log = f'bot_{policy.replace(":", "_")}{seed}{"_dist" if dist else ""}{"_load" if "--load" in flags else ""}.log'; run(a, log, 1800)
    L = grep(log, 'G0BOT', 'Fatal', 'Ensure'); return any('G0BOT PASS' in l for l in L)
def ring(policy, seed, *flags):
    name = f'ring_{policy.replace(":", "_")}{seed}'
    shots = ROOT / 'Saved' / 'Shots' / name
    dist = '--dist' in flags
    url = '/Game/Maps/L_Road?game=/Script/LastLight.LLRingGame' + ('?load' if '--load' in flags else '')
    a = [ROOT / 'Dist/Windows/LastLight/Binaries/Win64/LastLight.exe', url] if dist else [CMD, PROJ, url, '-game']
    a += [*QUIET, f'-G4Bot={policy}', f'-G0Seed={seed}', '-stdout', '-benchmark', '-fps=30']
    for f in flags:
        if f.startswith('--day='): a.append(f'-G4Day={f[6:]}')
        if f.startswith('--quit='): a.append(f'-G4QuitAt={f[7:]}')
    if '--shots' in flags: shutil.rmtree(shots, ignore_errors=True); shots.mkdir(parents=True); a += ['-RenderOffScreen', '-ResX=1600', '-ResY=900', '-windowed', f'-G0Shots={shots}']
    else: a += ['-nullrhi']
    log = f'{name}{"_dist" if dist else ""}{"_load" if "--load" in flags else ""}.log'; run(a, log, 5400)
    L = grep(log, 'G0BOT', 'Fatal', 'Ensure', 'G4 load'); return any('G0BOT PASS' in l for l in L)
def package():
    c = run([UE / 'Engine/Build/BatchFiles/RunUAT.bat', 'BuildCookRun', f'-project={PROJ}', '-platform=Win64', '-clientconfig=Development', '-build', '-cook', '-stage', '-pak', '-archive', f'-archivedirectory={ROOT / "Dist"}', '-unattended', '-utf8output'], 'package.log')
    if c: grep('package.log', 'Error', 'error'); sys.exit(1)
    (ROOT / 'Dist/Windows/플레이.bat').write_text('@echo off\r\nstart "" "%~dp0LastLight.exe"\r\n', encoding='ascii', newline='')
def setup():
    dst = ROOT / 'Content/Characters/Mannequins'
    if not dst.exists():
        shutil.copytree(UE / 'Templates/TemplateResources/High/Characters/Content/Mannequins', dst)
        for d in ('Pistol', 'Rifle'): shutil.rmtree(dst / 'Anims' / d)
    subprocess.run([sys.executable, '-X', 'utf8', str(ROOT / 'tools/gen_audio.py')], check=True); build(); assets()
def play(): subprocess.Popen([str(UE / 'Engine/Binaries/Win64/UnrealEditor.exe'), str(PROJ), '-game', '-windowed', '-ResX=1600', '-ResY=900'])

if __name__ == '__main__':
    if len(sys.argv) < 2 or sys.argv[1] not in ('setup', 'build', 'assets', 'test', 'bot', 'road', 'ring', 'package', 'play'): print(__doc__); sys.exit(1)
    r = globals()[sys.argv[1]](*sys.argv[2:]); sys.exit(1 if r is False else 0)
