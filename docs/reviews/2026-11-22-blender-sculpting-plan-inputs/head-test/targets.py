# Turn the reference sheet into target shapes: the head's outline in the front and side views as filled masks, in
# metres (crown to chin = 2.0 m, centred), written as an image per view plus a JSON of their placement.
import cv2, numpy as np, json, sys
D = sys.argv[1]
im = cv2.imread(D + '/reference.png'); g = cv2.cvtColor(im, cv2.COLOR_BGR2GRAY)
lines = (g < 140).astype(np.uint8) * 255
def fill(seed, cuts, x0, x1):
    m = lines.copy(); m[:, :x0] = 0; m[:, x1:] = 0
    for a, b in cuts: cv2.line(m, a, b, 255, 3)
    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9))
    wall = cv2.dilate(m, k)
    ff = (wall == 0).astype(np.uint8)            # free space
    mask = np.zeros((ff.shape[0] + 2, ff.shape[1] + 2), np.uint8)
    cv2.floodFill(ff, mask, seed, 2)
    inside = (ff == 2).astype(np.uint8) * 255
    inside = cv2.dilate(inside, k)               # back out to the middle of the drawn line
    cs, _ = cv2.findContours(inside, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    c = max(cs, key=cv2.contourArea)
    out = np.zeros_like(inside); cv2.drawContours(out, [c], -1, 255, -1)
    return out
side = fill((600, 400), [((562, 752), (774, 640))], 0, 960)
front = fill((1270, 300), [], 960, 1920)
ys = np.where(front.any(axis=1))[0]; top, bot = int(ys[0]), int(ys[-1])
s = 2.0 / (bot - top)                              # metres per sheet pixel
zc = (top + bot) / 2
xs = np.where(front.any(axis=0))[0]; fx = (int(xs[0]) + int(xs[-1])) / 2
ys2 = np.where(side.any(axis=1))[0]; xs2 = np.where(side.any(axis=0))[0]
sx = (int(xs2[0]) + int(xs2[-1])) / 2
info = {"m_per_px": s, "front": {"cx": fx, "cz": zc, "top": top, "bottom": bot, "left": int(xs[0]), "right": int(xs[-1])},
        "side": {"cx": sx, "cz": zc, "top": int(ys2[0]), "bottom": int(ys2[-1]), "left": int(xs2[0]), "right": int(xs2[-1])}}
cv2.imwrite(D + '/target_front.png', front); cv2.imwrite(D + '/target_side.png', side)
json.dump(info, open(D + '/targets.json', 'w'), indent=1); print(json.dumps(info))
prev = im.copy(); prev[front > 0] = (prev[front > 0] * 0.6 + np.array([0, 180, 255]) * 0.4).astype(np.uint8); prev[side > 0] = (prev[side > 0] * 0.6 + np.array([255, 160, 0]) * 0.4).astype(np.uint8)
cv2.imwrite(D + '/targets_preview.png', cv2.resize(prev, (960, 540)))
