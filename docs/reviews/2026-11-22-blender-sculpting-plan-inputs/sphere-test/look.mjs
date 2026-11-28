import { init, q, view, shot, steps, sleep, done, win } from '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/lib.mjs'
await init(); const v = await view(); const c = [v.region.x + v.region.width / 2, v.region.y + v.region.height / 2]
await q(`import bpy
sh=ctx()["area"].spaces.active.shading; sh.type='SOLID'; sh.light='STUDIO'; sh.color_type='MATERIAL'; sh.background_type='THEME'`)
await steps([{ tool: 'mouse_move', args: { coordinate: c } }, { tool: 'key', args: { text: 'numpad3' } }, { tool: 'wait', args: { duration: 0.3 } },
  ...Array.from({ length: 3 }, () => ({ tool: 'key', args: { text: 'numpad4' } })), { tool: 'wait', args: { duration: 0.4 } },
  { tool: 'mouse_move', args: { coordinate: [v.region.x + v.region.width - 30, v.region.y + v.region.height - 30] } }, { tool: 'wait', args: { duration: 0.3 } }])
const s = await shot('nose_look', { width: win.bounds.width }); console.log(s.file)
await q(`import bpy
sh=ctx()["area"].spaces.active.shading; sh.type='SOLID'; sh.light='FLAT'; sh.color_type='SINGLE'; sh.background_type='VIEWPORT'`)
await done()
