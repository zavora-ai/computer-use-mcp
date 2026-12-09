// Shaded views for judging the surface beside the teacher's frames: side (as his 7:40, mirrored) and front (as 8:26).
import { init, q, steps, shot, done, win } from '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/lib.mjs'
import { flat } from '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/sculpt.mjs'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
const W = process.env.SCULPT_WORK, name = process.argv[2] ?? 'look', M = JSON.parse(fs.readFileSync(W + '/map.json', 'utf8'))
await init()
await q(`import bpy
sh=ctx()["area"].spaces.active.shading; sh.type='SOLID'; sh.light='STUDIO'; sh.color_type='MATERIAL'; sh.background_type='THEME'`)
const files = []
for (const [tag, keys] of [['s', ['numpad3']], ['q', ['numpad1', 'numpad4', 'numpad4', 'numpad4']], ['f', ['numpad1']]]) {
  await steps([{ tool: 'mouse_move', args: { coordinate: M.centre } }, ...keys.map(text => ({ tool: 'key', args: { text } })), { tool: 'wait', args: { duration: 0.4 } }, { tool: 'mouse_move', args: { coordinate: M.park } }, { tool: 'wait', args: { duration: 0.3 } }])
  files.push((await shot(`${name}_${tag}`, { width: win.bounds.width })).file)
}
await flat()
execFileSync('python3', ['-I', '-c', `
import cv2, numpy as np, sys
W=sys.argv[1]; name=sys.argv[2]
mine=[cv2.imread(f)[95:900, 280:880] for f in sys.argv[3:]]
def her(t, flip):
    im=cv2.imread(W+'/frames/full_%d.png'%t)[60:1050, 380:1560]
    return im[:, ::-1] if flip else im
def fit(im, h=520): return cv2.resize(im, (int(im.shape[1]*h/im.shape[0]), h), interpolation=cv2.INTER_AREA)
def lab(im, text, col=(255,255,255)):
    im=im.copy(); cv2.rectangle(im,(0,0),(im.shape[1],30),(0,0,0),-1); cv2.putText(im,text,(8,21),cv2.FONT_HERSHEY_SIMPLEX,0.55,col,1,cv2.LINE_AA); return im
top=np.hstack([lab(fit(her(484, True)[230:900, 250:760]),'Teacher 8:04, side (mirrored)',(120,220,255)), lab(fit(her(506, False)[40:860, 300:900]),'Teacher 8:26, front',(120,220,255))])
bot=np.hstack([lab(fit(mine[0]),'Ours, side'), lab(fit(mine[1]),'Ours, three-quarter'), lab(fit(mine[2]),'Ours, front')])
w=max(top.shape[1], bot.shape[1])
pad=lambda im: np.hstack([im, np.full((im.shape[0], w-im.shape[1], 3), 40, np.uint8)])
cv2.imwrite(W+'/'+name+'.jpg', np.vstack([pad(top), pad(bot)]))`, W, name, ...files])
console.log(W + '/' + name + '.jpg')
await done()
