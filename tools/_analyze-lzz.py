# -*- coding: utf-8 -*-
import sys
sys.stdout.reconfigure(encoding='utf-8')
from PIL import Image
from collections import deque

img = Image.open('E:/掠锋/_tmp-lzz-hud.png').convert('RGB')
W, H = img.size
px = img.load()
# 冰蓝色系: 0x55b8ff (充能环/圆点色) — 允许色差
def is_blue(r, g, b):
    return b > 150 and 60 < r < 140 and 100 < g < 220 and (b - r) > 60

# 找蓝色像素连通簇 (4 邻域)
seen = set()
clusters = []
for y in range(H):
    for x in range(W):
        r, g, b = px[x, y]
        if not is_blue(r, g, b) or (x, y) in seen:
            continue
        q = deque([(x, y)]); seen.add((x, y)); pts = []
        while q:
            cx, cy = q.popleft(); pts.append((cx, cy))
            for dx, dy in ((1,0),(-1,0),(0,1),(0,-1)):
                nx, ny = cx+dx, cy+dy
                if 0 <= nx < W and 0 <= ny < H and (nx, ny) not in seen:
                    nr, ng, nb = px[nx, ny]
                    if is_blue(nr, ng, nb):
                        seen.add((nx, ny)); q.append((nx, ny))
        if len(pts) >= 4:
            xs = [p[0] for p in pts]; ys = [p[1] for p in pts]
            w = max(xs)-min(xs)+1; h = max(ys)-min(ys)+1
            clusters.append((len(pts), w, h, min(xs), min(ys)))
clusters.sort(key=lambda c: -c[0])
print(f'图 {W}x{H}, 蓝色簇数: {len(clusters)}')
for c in clusters[:12]:
    n, w, h, x, y = c
    ratio = max(w, h) / max(1, min(w, h))
    kind = '圆点' if ratio < 2.2 and n < 400 else ('扇形块' if n < 2000 else '大块')
    print(f'  簇@{x},{y} 尺寸{w}x{h} px={n} 长宽比={ratio:.1f} => {kind}')
