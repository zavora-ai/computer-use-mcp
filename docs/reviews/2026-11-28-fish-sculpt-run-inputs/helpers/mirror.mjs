// node mirror.mjs in.json out.json : mirror every stroke point about the origin's screen x (1675.5), for the left view
import fs from 'node:fs'
const [src, dst] = process.argv.slice(2)
const cmd = JSON.parse(fs.readFileSync(src, 'utf8'))
const flip = p => [Math.round(3351 - p[0]), p[1]]
for (const s of cmd.args.strokes) { if (s.path) s.path = s.path.map(flip); if (s.hatch) { const [x, y, w, h] = s.hatch.rect; s.hatch.rect = [Math.round(3351 - x - w), y, w, h] } }
fs.writeFileSync(dst, JSON.stringify(cmd))
console.log(cmd.args.strokes.length, 'strokes mirrored')
