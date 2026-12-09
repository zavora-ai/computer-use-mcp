# Targets from the teacher's own frames: his head's silhouette from the side (7:40) and the front (8:26), as masks.
import cv2, numpy as np, json, sys
D = sys.argv[1]
def mask(t, flip=False):
    im = cv2.imread(f'{D}/frames/full_{t}.png')[60:1050, 380:1560]
    g = cv2.cvtColor(im, cv2.COLOR_BGR2GRAY).astype(np.int16)
    bg = int(np.median(g[900:980, 950:1150]))
    m = (np.abs(g - bg) > 7).astype(np.uint8) * 255
    m[0:375, 0:320] = 0          # his reference board
    m[0:140, 1050:] = 0          # the navigation gizmo
    m[0:30, :] = 0               # the header
    m = cv2.morphologyEx(m, cv2.MORPH_OPEN, np.ones((5, 5), np.uint8))
    m = cv2.morphologyEx(m, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (31, 31)))   # the shadow under the jaw
    n, lab, st, _ = cv2.connectedComponentsWithStats(m, 8)
    k = 1 + int(np.argmax(st[1:, cv2.CC_STAT_AREA]))
    out = np.zeros_like(m); out[lab == k] = 255
    cs, _ = cv2.findContours(out, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    out[:] = 0; cv2.drawContours(out, [max(cs, key=cv2.contourArea)], -1, 255, -1)
    if not flip: out = cv2.morphologyEx(out, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (75, 75)))   # the front view without its ears: they are their own step
    if flip: out = out[:, ::-1].copy(); im = im[:, ::-1].copy()
    return im, out
info = {}
prev = []
for name, t, flip in (('side', 484, True), ('front', 506, False)):   # 8:04: the head is clear of his reference board   # his side view faces right; ours faces left
    im, m = mask(t, flip)
    ys = np.where(m.any(axis=1))[0]; xs = np.where(m.any(axis=0))[0]
    top, bot, left, right = int(ys[0]), int(ys[-1]), int(xs[0]), int(xs[-1])
    # the cranium: the widest row in the top half
    widths = [(int(np.where(m[y])[0][-1]) - int(np.where(m[y])[0][0]), y) for y in range(top, top + (bot - top) // 2)]
    w, wy = max(widths)
    rowx = np.where(m[wy])[0]
    info[name] = {"top": top, "bottom": bot, "left": left, "right": right, "widest": w, "widest_y": wy, "widest_cx": (int(rowx[0]) + int(rowx[-1])) / 2, "height": bot - top}
    cv2.imwrite(f'{D}/target_{name}.png', m)
    v = im.copy(); v[m > 0] = (v[m > 0] * 0.6 + np.array([0, 180, 255]) * 0.4).astype(np.uint8)
    prev.append(cv2.resize(v, None, fx=0.5, fy=0.5))
json.dump(info, open(f'{D}/targets.json', 'w'), indent=1); print(json.dumps(info))
cv2.imwrite(f'{D}/targets_preview.jpg', np.hstack(prev))
