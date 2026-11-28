# eye.py: measure a capture without a model. Run with `python3 -I eye.py <command> ...`.
#   outline <png>             the largest bright shape on a dark background (a flat-shaded mesh): its fitted circle
#                             and, per image row, the left and right edge (sub-pixel)
#   gray <png> <x0> <y0> <x1> <y1> <step>   mean gray on a grid (for a depth view)
#   compare <png> <target.png> <a> <tx> <ty> <n> <ox> <oy> [save.png]   the mesh against a target shape
import sys, json
import cv2, numpy as np

def blob(path):
    g = cv2.imread(path, cv2.IMREAD_GRAYSCALE)
    _, m = cv2.threshold(g, 127, 255, cv2.THRESH_BINARY)
    n, lab, st, _ = cv2.connectedComponentsWithStats(m, 8)
    k = 1 + int(np.argmax(st[1:, cv2.CC_STAT_AREA]))
    return g, (lab == k)

def outline(path):
    g, m = blob(path)
    rows = []
    ys = np.where(m.any(axis=1))[0]
    for y in range(int(ys[0]), int(ys[-1]) + 1):
        xs = np.where(m[y])[0]
        if len(xs) == 0: continue
        l, r = int(xs[0]), int(xs[-1])
        # sub-pixel: the anti-aliased pixel just outside the edge says how far the edge reaches into it
        lf = l - (g[y, l - 1] / 255.0 if l > 0 else 0)
        rf = r + (g[y, r + 1] / 255.0 if r + 1 < g.shape[1] else 0)
        rows.append([y, round(lf, 2), round(rf + 1, 2)])
    pts = np.array([[r[1], r[0]] for r in rows] + [[r[2], r[0]] for r in rows], dtype=float)
    # least-squares circle, then refit on the points near it so a sculpted bump does not pull the fit
    def fit(p):
        A = np.c_[2 * p[:, 0], 2 * p[:, 1], np.ones(len(p))]; b = (p ** 2).sum(axis=1)
        cx, cy, c = np.linalg.lstsq(A, b, rcond=None)[0]
        return cx, cy, float(np.sqrt(c + cx * cx + cy * cy))
    cx, cy, rad = fit(pts)
    for _ in range(3):
        d = np.abs(np.hypot(pts[:, 0] - cx, pts[:, 1] - cy) - rad)
        keep = pts[d <= max(1.0, np.percentile(d, 60))]
        cx, cy, rad = fit(keep)
    ys2 = [r[0] for r in rows]
    return {"cx": round(cx, 2), "cy": round(cy, 2), "r": round(rad, 2), "top": ys2[0], "bottom": ys2[-1], "rows": rows}

def gray(path, x0, y0, x1, y1, step):
    g = cv2.imread(path, cv2.IMREAD_GRAYSCALE).astype(float)
    out = []
    for y in range(y0, y1 + 1, step):
        out.append([round(float(g[max(0, y - 1):y + 2, max(0, x - 1):x + 2].mean()), 1) for x in range(x0, x1 + 1, step)])
    return {"x0": x0, "y0": y0, "step": step, "rows": out}

def compare(path, target, a, tx, ty, n, ox, oy, save=None):
    """The mesh's shape in a capture against a target mask placed by (a, tx, ty): overlap, and for n rays from
    (ox, oy) how far each shape reaches (pixels of the capture). Also both shapes' left and right edge per row."""
    g, m = blob(path)
    t = cv2.imread(target, cv2.IMREAD_GRAYSCALE)
    tw = cv2.warpAffine(t, np.float32([[a, 0, tx], [0, a, ty]]), (g.shape[1], g.shape[0]), flags=cv2.INTER_LINEAR) > 127
    inter, union = np.logical_and(m, tw).sum(), np.logical_or(m, tw).sum()
    def reach(mask, th):
        dx, dy = np.cos(th), -np.sin(th); r = 0.0; last = 0.0
        while True:
            x, y = int(round(ox + dx * r)), int(round(oy + dy * r))
            if x < 0 or y < 0 or x >= mask.shape[1] or y >= mask.shape[0]: break
            if mask[y, x]: last = r
            elif r - last > 12: break
            r += 0.5
        return round(last, 1)
    ths = [2 * np.pi * i / n for i in range(n)]
    def rows(mask):
        out = {}
        for y in np.where(mask.any(axis=1))[0]:
            xs = np.where(mask[y])[0]; out[int(y)] = [int(xs[0]), int(xs[-1])]
        return out
    if save:
        vis = np.zeros((g.shape[0], g.shape[1], 3), np.uint8); vis[m] = (200, 200, 200); vis[np.logical_and(tw, ~m)] = (0, 160, 255); vis[np.logical_and(m, ~tw)] = (255, 120, 0)
        cv2.imwrite(save, vis)
    rc, rt = rows(m), rows(tw)
    return {"iou": round(float(inter) / float(union), 4), "cur": [reach(m, th) for th in ths], "tgt": [reach(tw, th) for th in ths],
            "rows": [[y, rc[y][0], rc[y][1], rt[y][0], rt[y][1]] for y in sorted(set(rc) & set(rt))]}

if __name__ == "__main__":
    cmd = sys.argv[1]
    if cmd == "outline": print(json.dumps(outline(sys.argv[2])))
    elif cmd == "gray": print(json.dumps(gray(sys.argv[2], *map(int, sys.argv[3:8]))))
    elif cmd == "compare":
        a = sys.argv
        print(json.dumps(compare(a[2], a[3], float(a[4]), float(a[5]), float(a[6]), int(a[7]), float(a[8]), float(a[9]), a[10] if len(a) > 10 else None)))
