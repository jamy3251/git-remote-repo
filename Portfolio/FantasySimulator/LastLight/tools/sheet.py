"""스크린샷을 한 장으로 모은다: python tools/sheet.py <Shots 폴더 이름> <출력.png> [이름 일부 ...]"""
import sys, glob, os
from PIL import Image
d = sys.argv[1] if os.path.isdir(sys.argv[1]) else os.path.join(os.path.dirname(__file__), '..', 'Saved', 'Shots', sys.argv[1]); L = sorted(glob.glob(d + '/*.png'))
if sys.argv[3:]: L = [x for k in sys.argv[3:] for x in L if k in os.path.basename(x)]
if not L: sys.exit('찍은 화면이 없다: ' + d)
F = [Image.open(x).convert('RGB').resize((888, 500)) for x in L]; o = Image.new('RGB', (1776, 500 * ((len(F) + 1) // 2)))
for i, x in enumerate(F): o.paste(x, (i % 2 * 888, i // 2 * 500))
o.save(sys.argv[2]); print([os.path.basename(x) for x in L])
