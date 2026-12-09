// The anatomical head atlas: a human head as a function, built to measured dimensions.
//
// A sculpt needs a target for every point of its surface, and "anatomically correct" needs a definition a machine can
// check. Both come from the same place here: the head-and-face survey of 3,997 people by Zhuang and Bradtmiller
// (J Occup Environ Hyg 2005, Table VI). The head is a signed distance function made of a few dozen rounded forms
// (cranium, brow, cheekbones, jaw, nose, lips, eyes, ears, neck); its free sizes are fitted until virtual calipers
// and a virtual tape, run over its surface, read the survey's means. The same calipers and tape then measure a sculpt.
//
// Coordinates: millimetres at life size. Origin midway between the tragions (the notch above each ear's tragus),
// Frankfurt plane horizontal. +x is the subject's left (screen right in a front view), -y is the front of the face,
// +z is up. This is Blender's front view (numpad 1) up to a scale and an offset.
import zlib from 'node:zlib'
import fs from 'node:fs'

/** Zhuang & Bradtmiller 2005, Table VI: [mean, standard deviation] in mm, weighted to the U.S. workforce. */
export const SURVEY = {
  source: 'Zhuang Z, Bradtmiller B. Head-and-face anthropometric survey of U.S. respirator users. J Occup Environ Hyg 2005;2(11):567-576, Table VI',
  url: 'https://stacks.cdc.gov/view/cdc/190020',
  men: { n: 2543, dims: {
    bigonialBreadth: [120.4, 10.4], bitragionChinArc: [331.2, 15.5], bitragionCoronalArc: [350.7, 13.9], bitragionFrontalArc: [304.1, 13.0],
    bitragionSubnasaleArc: [294.8, 13.2], bizygomaticBreadth: [143.5, 6.9], headBreadth: [153.0, 6.0], headCircumference: [575.7, 17.1],
    headLength: [197.3, 7.4], interpupillaryDistance: [64.5, 3.6], lipLength: [51.1, 4.2], maximumFrontalBreadth: [112.3, 5.5],
    mentonSellionLength: [122.7, 7.0], minimumFrontalBreadth: [105.5, 5.7], nasalRootBreadth: [16.6, 2.3], neckCircumference: [406.7, 32.6],
    noseBreadth: [36.6, 4.1], noseProtrusion: [21.1, 2.7], subnasaleSellionLength: [52.0, 4.1],
  } },
  women: { n: 1454, dims: {
    bigonialBreadth: [110.1, 8.9], bitragionChinArc: [303.9, 14.9], bitragionCoronalArc: [339.3, 15.0], bitragionFrontalArc: [287.4, 11.9],
    bitragionSubnasaleArc: [277.5, 13.1], bizygomaticBreadth: [135.1, 6.5], headBreadth: [146.8, 5.6], headCircumference: [554.9, 17.8],
    headLength: [187.5, 7.2], interpupillaryDistance: [61.9, 3.5], lipLength: [48.0, 4.0], maximumFrontalBreadth: [108.6, 5.3],
    mentonSellionLength: [113.4, 6.1], minimumFrontalBreadth: [102.9, 5.4], nasalRootBreadth: [16.3, 2.0], neckCircumference: [339.5, 30.9],
    noseBreadth: [33.2, 3.9], noseProtrusion: [19.8, 2.7], subnasaleSellionLength: [48.2, 3.8],
  } },
}

/**
 * What the survey does not give. These are design values, NOT verified against a source in this work: profile depths
 * from the usual cephalometric relations, ear size and the split of the lower face. They are listed in every
 * scorecard as unverified, and no score is given against them.
 */
export const DESIGN = {
  men: { sellionAboveTragion: 21, glabellaAboveSellion: 15, sellionBehindGlabella: 6, subnasaleAheadOfSellion: 9, pogonionAheadOfSellion: 3,
    stomionShare: 1 / 3, earLength: 62, earBreadth: 36, earTilt: 17, earFlare: 28, bitragionBreadth: 143, eyeballRadius: 12.4, corneaBehindSellion: 11 },
  women: { sellionAboveTragion: 20, glabellaAboveSellion: 14, sellionBehindGlabella: 5, subnasaleAheadOfSellion: 9, pogonionAheadOfSellion: 2,
    stomionShare: 1 / 3, earLength: 58, earBreadth: 33, earTilt: 17, earFlare: 28, bitragionBreadth: 134, eyeballRadius: 12.1, corneaBehindSellion: 11 },
}

// ---------------------------------------------------------------------------------------------- distance functions
const smin = (a, b, k) => { if (k <= 0) return Math.min(a, b); const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k / 4 }
const smax = (a, b, k) => -smin(-a, -b, k)
/** An ellipsoid (first-order distance). */
const ell = (cx, cy, cz, rx, ry, rz) => (x, y, z) => {
  const dx = x - cx, dy = y - cy, dz = z - cz
  const k0 = Math.hypot(dx / rx, dy / ry, dz / rz)
  if (k0 < 1e-9) return -Math.min(rx, ry, rz)
  return k0 * (k0 - 1) / Math.hypot(dx / (rx * rx), dy / (ry * ry), dz / (rz * rz))
}
/** An ellipsoid in a rotated frame: rows of R are the local axes in world coordinates. */
const ellR = (c, r, R) => (x, y, z) => {
  const px = x - c[0], py = y - c[1], pz = z - c[2]
  const dx = R[0][0] * px + R[0][1] * py + R[0][2] * pz, dy = R[1][0] * px + R[1][1] * py + R[1][2] * pz, dz = R[2][0] * px + R[2][1] * py + R[2][2] * pz
  const k0 = Math.hypot(dx / r[0], dy / r[1], dz / r[2])
  if (k0 < 1e-9) return -Math.min(...r)
  return k0 * (k0 - 1) / Math.hypot(dx / (r[0] * r[0]), dy / (r[1] * r[1]), dz / (r[2] * r[2]))
}
/** The braincase: a superellipsoid (squarer than an ellipsoid), narrower toward the front, flatter underneath. */
const cranium = (c, rx, ry, rzUp, rzDown, p, taper) => (x, y, z) => {
  const dy = y - c[1], dz = z - c[2]
  const t = Math.min(1, Math.max(0, -dy / ry)), w = 1 - taper * t * t * (3 - 2 * t)
  const ax = Math.abs(x - c[0]) / (rx * w), ay = Math.abs(dy) / ry, rz = dz > 0 ? rzUp : rzDown, az = Math.abs(dz) / rz
  const s = ax ** p + ay ** p + az ** p
  if (s < 1e-12) return -Math.min(rx, ry, rz)
  const g = s ** (1 / p), c0 = g ** (1 - p)
  return (g - 1) / Math.hypot(c0 * ax ** (p - 1) / (rx * w), c0 * ay ** (p - 1) / ry, c0 * az ** (p - 1) / rz)
}
/** A rounded cone between two spheres (exact). */
const cone = (a, b, r1, r2) => {
  const bx = b[0] - a[0], by = b[1] - a[1], bz = b[2] - a[2], l2 = bx * bx + by * by + bz * bz, rr = r1 - r2, a2 = l2 - rr * rr, il2 = 1 / l2
  return (x, y, z) => {
    const px = x - a[0], py = y - a[1], pz = z - a[2]
    const yy = px * bx + py * by + pz * bz, zz = yy - l2
    const vx = px * l2 - bx * yy, vy = py * l2 - by * yy, vz = pz * l2 - bz * yy
    const x2 = vx * vx + vy * vy + vz * vz, y2 = yy * yy * l2, z2 = zz * zz * l2, k = Math.sign(rr) * rr * rr * x2
    if (Math.sign(zz) * a2 * z2 > k) return Math.sqrt(x2 + z2) * il2 - r2
    if (Math.sign(yy) * a2 * y2 < k) return Math.sqrt(x2 + y2) * il2 - r1
    return (Math.sqrt(x2 * a2 * il2) + yy * rr) * il2 - r1
  }
}
/** A form on the subject's left, mirrored to the right. */
const both = f => (x, y, z) => f(Math.abs(x), y, z)
const rad = degrees => degrees * Math.PI / 180

// ------------------------------------------------------------------------------------------------------ the head
/** The sizes the fit may change, with where they start. */
export const FREE = { headHalfBreadth: 76.5, headHalfLength: 97.6, vertexHeight: 131, squareness: 2.35, glabellaDepth: 96, cheekForward: 0, jawFullness: 0,
  zygionHalf: 71.75, gonionHalf: 60.2, mentonDrop: 0, subnasaleDrop: 0, tipForward: 0, alarHalf: 18.3, neckScale: 1, templeHalf: 0 }

/**
 * Build the head. `sex` picks the survey column and design values; `free` overrides fitted sizes.
 * Returns { F, parts, landmarks, params }: F(x, y, z) is the signed distance (mm, negative inside); `parts` gives the
 * same without the ears (a tape passes in front of them).
 */
export function buildHead(sex = 'men', free = {}) {
  const n = Object.fromEntries(Object.entries(SURVEY[sex].dims).map(([key, [mean]]) => [key, mean]))
  const d = DESIGN[sex], q = { ...FREE, ...(sex === 'women' ? WOMEN_START : {}), ...free }
  // the profile, top to bottom
  const zSel = d.sellionAboveTragion, zG = zSel + d.glabellaAboveSellion
  const zSn = zSel - n.subnasaleSellionLength - q.subnasaleDrop, zM = zSel - n.mentonSellionLength - q.mentonDrop
  const zSto = zSn - (zSn - zM) * d.stomionShare, zPrn = zSn + 10, zPog = zM + 12
  const yG = -q.glabellaDepth, ySel = yG + d.sellionBehindGlabella, ySn = ySel - d.subnasaleAheadOfSellion, yPog = ySel - d.pogonionAheadOfSellion
  const yPrn = ySn - Math.sqrt(Math.max(1, n.noseProtrusion ** 2 - 100)) - q.tipForward
  const yLs = ySn - 1.5, zLs = zSto + 7.5, yLi = ySn + 1.5, zLi = zSto - 8.5, ySto = ySn + 4.5
  const eyeX = n.interpupillaryDistance / 2, zEye = zSel - 8, yCornea = ySel + d.corneaBehindSellion, lip = n.lipLength / 2
  const yC = yG + 2 + q.headHalfLength, zC = 42
  const tx = d.bitragionBreadth / 2
  const fx = n.bizygomaticBreadth / 143.5, faceTop = zG - 1, faceBottom = zM - 3.3
  const ops = [], prims = []
  const add = (f, k, name) => ops.push({ sign: 1, f, k, name }), cut = (f, k, name) => ops.push({ sign: -1, f, k, name })
  // Every additive form is also listed as an ellipsoid a keyboard can make: a centre, three radii and at most two
  // typed rotations (about X or Y, then about Z, global axes). A rounded cone is listed as the ellipsoid along its axis.
  const deg = value => Math.round(value * 1800 / Math.PI) / 10
  const along = (dx, dy, dz) => {   // the typed rotations that lay an ellipsoid's long axis along a direction
    const len = Math.hypot(dx, dy, dz), ax = Math.abs(dx), ay = Math.abs(dy), az = Math.abs(dz)
    let d = [dx / len, dy / len, dz / len]
    if (az >= ax && az >= ay) {
      if (d[2] < 0) d = d.map(v => -v)
      if (Math.abs(d[0]) < 1e-6) return { long: 2, rot: [['x', deg(Math.atan2(-d[1], d[2]))]] }   // in the midline: one rotation
      const t = Math.acos(d[2]); return { long: 2, rot: [['x', deg(t)], ['z', deg(Math.atan2(d[0], -d[1]))]] }
    }
    if (ay >= ax) { if (d[1] < 0) d = d.map(v => -v); return { long: 1, rot: [['x', deg(Math.asin(d[2]))], ['z', deg(Math.atan2(-d[0], d[1]))]] } }
    if (d[0] < 0) d = d.map(v => -v)
    return { long: 0, rot: [['y', deg(-Math.asin(d[2]))], ['z', deg(Math.atan2(d[1], d[0]))]] }
  }
  const listed = (name, c, r, rot, mirrored) => { for (const side of mirrored ? [1, -1] : [1]) prims.push({ name: mirrored ? `${name} ${side > 0 ? 'L' : 'R'}` : name, c: [c[0] * side, c[1], c[2]], r, rot: typeof rot === 'function' ? rot(side) : rot }) }
  const E = (name, k, c, r, mirrored = false) => { const f = ell(c[0], c[1], c[2], r[0], r[1], r[2]); add(mirrored ? both(f) : f, k, name); listed(name, c, r, [], mirrored) }
  const C = (name, k, a, b, r1, r2, mirrored = false) => {
    const f = cone(a, b, r1, r2); add(mirrored ? both(f) : f, k, name)
    const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2], half = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) / 2, thick = (r1 + r2) / 2
    const lay = side => along((b[0] - a[0]) * side, b[1] - a[1], b[2] - a[2])
    const radii = [thick, thick, thick]; radii[lay(1).long] = half + thick
    listed(name, mid, radii, side => lay(side).rot.filter(([, value]) => Math.abs(value) > 0.5), mirrored)
  }

  const taper = Math.min(0.3, Math.max(0, 0.05 - q.templeHalf * 0.012))
  add(cranium([0, yC, zC], q.headHalfBreadth, q.headHalfLength, q.vertexHeight - zC, 66, q.squareness, taper), 0, 'cranium')
  listed('braincase', [0, yC, q.vertexHeight - 80], [q.headHalfBreadth, q.headHalfLength, 80], [], false)
  // the face under the braincase: one mass from brow to chin, then the bones that stand out of it
  E('face', 16, [0, -40 * fx, (faceTop + faceBottom) / 2], [64 * fx, 52 * fx, (faceTop - faceBottom) / 2])
  C('zygomatic arch', 14, [q.zygionHalf - 9, -6, -3], [56 * fx, -56 * fx, -8], 9, 12 * fx, true)
  E('cheekbone', 12, [46 * fx, -66 * fx - q.cheekForward, -12], [19 * fx, 15, 15], true)
  E('cheek', 14, [31 * fx, -70 * fx - q.cheekForward, zSn - 2], [22 * fx, 16, 24], true)
  // brow
  C('brow ridge', 10, [8, yG + 11, zG - 3], [44, yG + 21, zG + 3], 9, 8, true)
  E('glabella', 8, [0, yG + 10, zG - 2], [11, 10, 10])
  // jaw
  C('mandible', 14, [q.gonionHalf - 14, -12, zM + 36], [15, yPog + 17, zM + 16], 14, 15 + q.jawFullness, true)
  E('chin', 9, [0, yPog + 14, zPog + 1], [22, 14, 13])
  // mouth: the barrel of the teeth, and two lips that meet in a crease
  E('mouth barrel', 9, [0, ySn + 32, zSto + 3], [31, 27, 21])
  C('philtrum', 4, [0, ySn + 9, zSn - 3], [0, yLs + 9.5, zLs + 2], 9, 8.5)
  C('upper lip', 3, [0, yLs + 6, zLs - 1.5], [lip - 3, yLs + 15, zSto + 1.2], 6, 3, true)
  C('lower lip', 3, [0, yLi + 6.5, zLi + 2.5], [lip - 4, yLi + 15, zSto - 1.2], 6.5, 3, true)
  // nose
  C('nose base', 8, [0, ySel + 13, zSel - 6], [0, ySn + 9, zSn + 10], 10, 15)
  C('nasal dorsum', 5, [0, ySel + n.nasalRootBreadth / 2, zSel], [0, yPrn + 9.5, zPrn + 2], n.nasalRootBreadth / 2, 8.5)
  E('nose tip', 3, [0, yPrn + 8.5, zPrn], [9, 8.5, 8])
  C('columella', 3, [0, yPrn + 9, zPrn - 3], [0, ySn + 4.5, zSn + 4.5], 5, 4.5)
  E('ala', 4, [q.alarHalf - 7.5, ySn + 2, zSn + 7], [7.5, 10, 7.5], true)
  // eyes: a shallow socket, then the closed lid over the eyeball
  cut(both(ell(eyeX + 1, yCornea + 2, zEye + 1, 18, 9, 13)), 8, 'orbit')
  E('eyeball', 7, [eyeX, yCornea + d.eyeballRadius, zEye], [d.eyeballRadius + 2.2, d.eyeballRadius, d.eyeballRadius - 1.8], true)
  // neck: an elliptic column leaning back as it goes down, narrower under the skull, cut flat at the base
  const neck = (x, y, z) => {
    const t = Math.min(1, Math.max(0, (-40 - z) / 70)), s = (0.86 + 0.14 * t * t * (3 - 2 * t)) * q.neckScale
    const yc = 14 + (z + 45) * (30 - 14) / -155, rx = 68 * s, ry = 61 * s
    const k0 = Math.hypot(x / rx, (y - yc) / ry)
    const side = k0 < 1e-9 ? -ry : k0 * (k0 - 1) / Math.hypot(x / (rx * rx), (y - yc) / (ry * ry))
    return smax(side, z + 20, 14)
  }
  add(neck, 16, 'neck')
  prims.push({ name: 'neck', kind: 'Cylinder', c: [0, 20.3, -106], r: [66 * q.neckScale, 59 * q.neckScale, 92], rot: [] })
  const head = ops.slice()
  // ears: a tilted, flared plate with a hollow
  const a = rad(-d.earTilt), b = rad(d.earFlare)   // the top of the ear leans back; its rear edge stands out from the head
  // local axes in world coordinates: thickness, breadth (toward the back), length (up)
  const R = [[Math.cos(b), -Math.sin(b), 0], [Math.sin(b) * Math.cos(a), Math.cos(b) * Math.cos(a), Math.sin(a)], [-Math.sin(b) * Math.sin(a), -Math.cos(b) * Math.sin(a), Math.cos(a)]]
  const half = d.earBreadth / 2, earC = [tx + 2 + 0.42 * d.earBreadth * Math.sin(b), 2 + 0.72 * half * Math.cos(b) + 1.5, 2]
  const local = (u, v, w) => [earC[0] + R[0][0] * u + R[1][0] * v + R[2][0] * w, earC[1] + R[0][1] * u + R[1][1] * v + R[2][1] * w, earC[2] + R[0][2] * u + R[1][2] * v + R[2][2] * w]
  add(both(ellR(earC, [4.5, half, d.earLength / 2], R)), 3, 'ear')
  // typed 5 mm into the head, so a sphere-built skull (narrower at ear height than the braincase here) still meets it
  for (const side of [1, -1]) prims.push({ name: `ear ${side > 0 ? 'L' : 'R'}`, c: [(earC[0] - 5) * side, earC[1], earC[2]], r: [4.5, half, d.earLength / 2], rot: [['x', -d.earTilt], ['z', -d.earFlare * side]] })
  cut(both(ellR(local(3.6, -2.5, -3), [3, half * 0.45, d.earLength * 0.18], R)), 2.5, 'concha')

  const compile = list => (x, y, z) => {
    let value = Infinity
    for (const op of list) value = op.sign > 0 ? smin(value, op.f(x, y, z), op.k) : smax(value, -op.f(x, y, z), op.k)
    return Math.max(value, -(z + 198))
  }
  const landmarks = {
    vertex: [0, yC - 3, q.vertexHeight], glabella: [0, yG, zG], sellion: [0, ySel, zSel], pronasale: [0, yPrn, zPrn], subnasale: [0, ySn, zSn],
    labraleSuperius: [0, yLs, zLs], stomion: [0, ySto, zSto], labraleInferius: [0, yLi, zLi], pogonion: [0, yPog, zPog], menton: [0, yPog + 9, zM],
    opisthocranion: [0, yC + q.headHalfLength, zC], tragion: [tx, 0, 0], zygion: [q.zygionHalf, -30, -4], gonion: [q.gonionHalf, -12, zM + 36],
    alare: [q.alarHalf, ySn + 2, zSn + 7], cheilion: [lip, ySto + 8, zSto], pupil: [eyeX, yCornea, zEye], earTop: local(0, 0, d.earLength / 2), earBottom: local(0, 0, -d.earLength / 2),
  }
  return { F: compile(ops), noEars: compile(head), names: ops.map(op => op.name), prims, landmarks, params: q, sex, bounds: { x: [-100, 100], y: [-128, 118], z: [-198, q.vertexHeight + 4] } }
}
const WOMEN_START = { headHalfBreadth: 73.4, headHalfLength: 92.7, vertexHeight: 126, glabellaDepth: 92, zygionHalf: 67.55, gonionHalf: 55.05, alarHalf: 16.6, neckScale: 0.835 }

// ---------------------------------------------------------------------------------------------------------- views
/** Orthographic views as Blender's numpad gives them: right is screen right, up is screen up, toward is at the viewer. */
export const VIEWS = {
  front: { right: [1, 0, 0], up: [0, 0, 1], toward: [0, -1, 0] },
  back: { right: [-1, 0, 0], up: [0, 0, 1], toward: [0, 1, 0] },
  right: { right: [0, 1, 0], up: [0, 0, 1], toward: [1, 0, 0] },
  left: { right: [0, -1, 0], up: [0, 0, 1], toward: [-1, 0, 0] },
  top: { right: [1, 0, 0], up: [0, 1, 0], toward: [0, 0, 1] },
  bottom: { right: [1, 0, 0], up: [0, -1, 0], toward: [0, 0, -1] },
}
/** A view turned about the vertical: 0 is the front, 90 the right side (as Blender's numpad 4 and 6 turn it). */
export const turned = degrees => { const c = Math.cos(rad(degrees)), s = Math.sin(rad(degrees)); return { right: [c, s, 0], up: [0, 0, 1], toward: [s, -c, 0] } }

/** Where a ray from the viewer first meets the surface: its height toward the viewer, or null. (u, v) are view coordinates. */
export function castDepth(F, view, u, v, far = 260) {
  const { right: r, up: p, toward: w } = view
  const ox = r[0] * u + p[0] * v, oy = r[1] * u + p[1] * v, oz = r[2] * u + p[2] * v
  let t = far, last = Infinity, lastT = far
  for (let step = 0; step < 400 && t > -far; step++) {
    const value = F(ox + w[0] * t, oy + w[1] * t, oz + w[2] * t)
    if (value <= 0) {
      // between lastT (outside) and t (inside): bisect
      let hi = lastT, lo = t
      if (last === Infinity) return t
      for (let i = 0; i < 18; i++) { const mid = (hi + lo) / 2; if (F(ox + w[0] * mid, oy + w[1] * mid, oz + w[2] * mid) > 0) hi = mid; else lo = mid }
      return (hi + lo) / 2
    }
    last = value; lastT = t
    t -= Math.min(6, Math.max(0.2, value * 0.7))
  }
  return null
}
/** A depth map on a regular grid of view coordinates: rows from v1 (top) down to v0. */
export function depthMap(F, view, { u0, u1, v0, v1, step }) {
  const cols = Math.floor((u1 - u0) / step + 1e-9) + 1, rows = Math.floor((v1 - v0) / step + 1e-9) + 1
  const values = new Float32Array(cols * rows).fill(NaN)
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) { const hit = castDepth(F, view, u0 + i * step, v1 - j * step); if (hit !== null) values[j * cols + i] = hit }
  return { cols, rows, u0, v1, step, values }
}
const VIEW_BOX = { front: { u0: -100, u1: 100 }, back: { u0: -100, u1: 100 }, right: { u0: -130, u1: 120 }, left: { u0: -120, u1: 130 } }
export const viewBox = (head, name, step = 1) => ({ ...(VIEW_BOX[name] ?? { u0: -130, u1: 130 }), v0: head.bounds.z[0], v1: head.bounds.z[1], step })

// ---------------------------------------------------------------------------------------------------- point clouds
/** The surface as points: what six orthographic views see. */
export function cloudOf(F, bounds, step = 1) {
  const points = []
  const boxes = { front: ['x', 'z'], back: ['x', 'z'], right: ['y', 'z'], left: ['y', 'z'], top: ['x', 'y'], bottom: ['x', 'y'] }
  for (const [name, axes] of Object.entries(boxes)) {
    const view = VIEWS[name]
    const span = axis => { const [lo, hi] = bounds[axis]; const sign = (axis === 'x' ? view.right[0] || view.up[0] : axis === 'y' ? view.right[1] || view.up[1] : view.right[2] || view.up[2]); return sign < 0 ? [-hi, -lo] : [lo, hi] }
    const [u0, u1] = span(axes[0]), [v0, v1] = span(axes[1])
    const map = depthMap(F, view, { u0, u1, v0, v1, step })
    for (let j = 0; j < map.rows; j++) for (let i = 0; i < map.cols; i++) {
      const t = map.values[j * map.cols + i]; if (Number.isNaN(t)) continue
      const u = u0 + i * step, v = v1 - j * step
      points.push(view.right[0] * u + view.up[0] * v + view.toward[0] * t, view.right[1] * u + view.up[1] * v + view.toward[1] * t, view.right[2] * u + view.up[2] * v + view.toward[2] * t)
    }
  }
  return Float32Array.from(points)
}
/** A triangle mesh as points no further apart than `spacing`, each with its triangle's outward normal. */
export function meshSamples(vertices, triangles, spacing = 1) {
  const out = [], normals = []
  for (let t = 0; t < triangles.length; t += 3) {
    const a = triangles[t] * 3, b = triangles[t + 1] * 3, c = triangles[t + 2] * 3
    const ax = vertices[a], ay = vertices[a + 1], az = vertices[a + 2]
    const e1 = [vertices[b] - ax, vertices[b + 1] - ay, vertices[b + 2] - az], e2 = [vertices[c] - ax, vertices[c + 1] - ay, vertices[c + 2] - az]
    const nx = e1[1] * e2[2] - e1[2] * e2[1], ny = e1[2] * e2[0] - e1[0] * e2[2], nz = e1[0] * e2[1] - e1[1] * e2[0], nl = Math.hypot(nx, ny, nz) || 1
    const longest = Math.max(Math.hypot(...e1), Math.hypot(...e2), Math.hypot(e1[0] - e2[0], e1[1] - e2[1], e1[2] - e2[2]))
    const n = Math.max(1, Math.ceil(longest / spacing))
    for (let i = 0; i <= n; i++) for (let j = 0; j <= n - i; j++) { const u = i / n, v = j / n; out.push(ax + e1[0] * u + e2[0] * v, ay + e1[1] * u + e2[1] * v, az + e1[2] * u + e2[2] * v); normals.push(nx / nl, ny / nl, nz / nl) }
  }
  return { points: Float32Array.from(out), normals: Float32Array.from(normals) }
}
/** A triangle mesh as points no further apart than `spacing` (vertices are [x, y, z, ...], triangles index them). */
export const cloudOfMesh = (vertices, triangles, spacing = 1) => meshSamples(vertices, triangles, spacing).points

// ------------------------------------------------------------------------------------------- calipers and a tape
const hull = points => {   // Andrew's monotone chain; points are [u, v]
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1])
  if (sorted.length < 3) return sorted
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
  const lower = [], upper = []
  for (const p of sorted) { while (lower.length >= 2 && cross(lower.at(-2), lower.at(-1), p) <= 0) lower.pop(); lower.push(p) }
  for (const p of sorted.reverse()) { while (upper.length >= 2 && cross(upper.at(-2), upper.at(-1), p) <= 0) upper.pop(); upper.push(p) }
  return lower.slice(0, -1).concat(upper.slice(0, -1))
}
const perimeter = (ring, closed = true) => { let sum = 0; for (let i = 0; i < ring.length - (closed ? 0 : 1); i++) { const a = ring[i], b = ring[(i + 1) % ring.length]; sum += Math.hypot(a[0] - b[0], a[1] - b[1]) } return sum }
const round1 = value => value === null || value === undefined || Number.isNaN(value) ? null : Math.round(value * 10) / 10

/**
 * The midline profile of the face, and the landmarks an anthropometrist reads from it. The profile is the most
 * forward point at each height within 1.5 mm of the midline; landmarks are its turning points, taken in order from
 * the nose tip down and up. A landmark that is not there (no fold under the lip, no step under the nose) is null:
 * a missing feature is a finding.
 */
export function profileOf(cloud, { half = 1.5, bin = 1 } = {}) {
  let top = -Infinity, bottom = Infinity
  for (let i = 0; i < cloud.length; i += 3) if (Math.abs(cloud[i]) <= half && cloud[i + 1] < 0) { top = Math.max(top, cloud[i + 2]); bottom = Math.min(bottom, cloud[i + 2]) }
  if (!Number.isFinite(top)) return { z: [], y: [], landmarks: {} }
  const count = Math.floor((top - bottom) / bin) + 1, front = new Float32Array(count).fill(Infinity)
  for (let i = 0; i < cloud.length; i += 3) if (Math.abs(cloud[i]) <= half) { const k = Math.floor((cloud[i + 2] - bottom) / bin); if (cloud[i + 1] < front[k]) front[k] = cloud[i + 1] }
  // fill holes, then smooth over about 2 mm
  for (let k = 1; k < count; k++) if (!Number.isFinite(front[k])) front[k] = front[k - 1]
  for (let k = count - 2; k >= 0; k--) if (!Number.isFinite(front[k])) front[k] = front[k + 1]
  const w = Math.max(1, Math.round(1 / bin)), y = Array.from(front, (_, k) => { let sum = 0, m = 0; for (let j = Math.max(0, k - w); j <= Math.min(count - 1, k + w); j++) { sum += front[j]; m++ } return sum / m })
  const z = y.map((_, k) => bottom + (k + 0.5) * bin)
  const at = k => k === null || k === undefined ? null : [0, round1(y[k]), round1(z[k])]
  const index = height => Math.max(0, Math.min(count - 1, Math.round((height - bottom) / bin - 0.5)))
  const extreme = (from, to, sign) => { let best = null; for (let k = Math.min(from, to); k <= Math.max(from, to); k++) if (best === null || sign * y[k] > sign * y[best]) best = k; return best }
  // walking from k in direction dir: the next turning point of the given kind (sign +1: deepest, -1: most forward) that stands out by `stand`
  const turn = (start, dir, sign, stand = 0.4, reach = 60 / bin) => {
    let best = start
    for (let k = start + dir, n = 0; k >= 0 && k < count && n < reach; k += dir, n++) {
      if (sign * y[k] > sign * y[best]) best = k
      else if (sign * (y[best] - y[k]) >= stand && best !== start) return best
    }
    return null
  }
  // the nose tip: the most forward point of the middle of the profile
  const lo = index(bottom + (top - bottom) * 0.25), hi = index(bottom + (top - bottom) * 0.75)
  const prn = extreme(lo, hi, -1)
  // subnasale is a corner, not a hollow: under the tip the profile runs back along the columella, then turns down
  // the lip. Walking down from the tip: the first place it stops running back after it has run back fast.
  const corner = () => { let fast = false; for (let k = prn - 1, n = 0; k > 0 && n < 30 / bin; k--, n++) { const back = (y[k - 1] - y[k]) / bin; if (back >= 1) fast = true; else if (fast && back < 0.35) return k } return null }
  const sn = corner() ?? turn(prn, -1, 1), ls = sn === null ? null : turn(sn, -1, -1), sto = ls === null ? null : turn(ls, -1, 1, 0.3)
  const li = sto === null ? null : turn(sto, -1, -1, 0.3), sl = li === null ? null : turn(li, -1, 1), pog = sl === null ? null : turn(sl, -1, -1, 0.3)
  const sel = turn(prn, 1, 1), gl = sel === null ? null : turn(sel, 1, -1, 0.3, 40 / bin)
  // menton: the lowest point of the chin, in front of the throat
  const chinFront = pog !== null ? y[pog] : Math.min(...y.slice(0, index(z[prn] - 40) + 1))
  let menton = null
  for (let i = 0; i < cloud.length; i += 3) if (Math.abs(cloud[i]) <= half && cloud[i + 1] <= chinFront + 30 && cloud[i + 1] < 0 && cloud[i + 2] < z[prn] - 40 && (menton === null || cloud[i + 2] < menton[2])) menton = [0, cloud[i + 1], cloud[i + 2]]
  return { z, y, landmarks: { glabella: at(gl), sellion: at(sel), pronasale: at(prn), subnasale: at(sn), labraleSuperius: at(ls), stomion: at(sto), labraleInferius: at(li), sublabiale: at(sl), pogonion: at(pog), menton: menton && menton.map(round1) } }
}

/**
 * Run the survey's instruments over a point cloud of a head in atlas coordinates. Spreading calipers are the largest
 * width in a region; a tape is the convex hull of a slice (a tape bridges hollows). Regions come from `landmarks`
 * (the atlas's own, so a form in the wrong place reads wrong).
 */
export function measureHead(cloud, landmarks, { slab = 1.5, bin = 1 } = {}) {
  const L = landmarks, tx = L.tragion[0]
  const profile = profileOf(cloud, { bin })
  const P = profile.landmarks
  const isEar = (x, y, z) => Math.abs(x) > tx + 2.5 && y > -4 && y < 48 && z > L.earBottom[2] - 6 && z < L.earTop[2] + 6
  const widthIn = test => { let lo = Infinity, hi = -Infinity; for (let i = 0; i < cloud.length; i += 3) { const x = cloud[i], y = cloud[i + 1], z = cloud[i + 2]; if (test(x, y, z)) { if (x < lo) lo = x; if (x > hi) hi = x } } return hi > lo ? hi - lo : null }
  const dist = (a, b) => a && b ? Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) : null
  // a slice through the x axis and a midline point: in-plane coordinates (x, along the direction to the point)
  const slice = point => {
    const len = Math.hypot(point[1], point[2]), dy = point[1] / len, dz = point[2] / len
    const ring = []
    for (let i = 0; i < cloud.length; i += 3) { const x = cloud[i], y = cloud[i + 1], z = cloud[i + 2]; if (Math.abs(-dz * y + dy * z) <= slab && !isEar(x, y, z)) ring.push([x, dy * y + dz * z]) }
    return ring
  }
  // the tragion, measured: the head's half-breadth just in front of the ear at its notch
  const tragionHalf = (() => { let hi = 0; for (let i = 0; i < cloud.length; i += 3) if (cloud[i + 1] > -10 && cloud[i + 1] < -3 && Math.abs(cloud[i + 2]) < 4 && Math.abs(cloud[i]) > hi) hi = Math.abs(cloud[i]); return hi || tx })()
  // the tape from tragion to tragion over a midline point: the hull of the slice on the point's side of the ear line.
  // The ear hides the head under it, so the tape's two ends are put at the tragions.
  const arc = point => {
    if (!point) return null
    const ring = slice(point).filter(([, v]) => v >= 0)
    if (ring.length < 20) return null
    ring.push([tragionHalf, 0], [-tragionHalf, 0])
    const outer = hull(ring).sort((a, b) => Math.atan2(a[1], a[0]) - Math.atan2(b[1], b[0]))
    return perimeter(outer, false)
  }
  const frontal = [0, L.glabella[1] + 4, L.glabella[2] + 14]
  const girth = (test, toUV) => { const ring = []; for (let i = 0; i < cloud.length; i += 3) { const x = cloud[i], y = cloud[i + 1], z = cloud[i + 2]; if (test(x, y, z) && !isEar(x, y, z)) ring.push(toUV(x, y, z)) } return ring.length < 20 ? null : perimeter(hull(ring)) }
  // head circumference: the plane just above the brow ridges and through the back of the head
  const a = [L.glabella[1], L.glabella[2] + 12], b = [L.opisthocranion[1], L.opisthocranion[2]], len = Math.hypot(b[0] - a[0], b[1] - a[1]), ey = (b[0] - a[0]) / len, ez = (b[1] - a[1]) / len
  const circumference = girth((x, y, z) => Math.abs(-ez * (y - a[0]) + ey * (z - a[1])) <= slab, (x, y, z) => [x, ey * (y - a[0]) + ez * (z - a[1])])
  // neck: square to its axis, under the jaw
  const nz = -140, tilt = Math.atan2(30 - 14, 155), cy = Math.cos(tilt), sy = Math.sin(tilt)
  const neck = girth((x, y, z) => Math.abs(sy * (y - 24) + cy * (z - nz)) <= slab, (x, y, z) => [x, cy * (y - 24) - sy * (z - nz)])
  const back = (() => { let hi = -Infinity; for (let i = 0; i < cloud.length; i += 3) if (Math.abs(cloud[i]) <= 10 && cloud[i + 2] > 0 && cloud[i + 1] > hi) hi = cloud[i + 1]; return hi })()
  const top = (() => { let hi = -Infinity; for (let i = 0; i < cloud.length; i += 3) if (cloud[i + 2] > hi) hi = cloud[i + 2]; return hi })()
  const earTop = L.earTop[2]
  const sn = P.subnasale ?? L.subnasale
  const chin = (() => { if (!P.menton) return null; let best = null; profile.z.forEach((z, k) => { if (z >= P.menton[2] + 4 && z <= P.menton[2] + 26 && (best === null || profile.y[k] < profile.y[best])) best = k }); return best === null ? null : [0, profile.y[best], profile.z[best]] })()
  const dims = {
    headBreadth: widthIn((x, y, z) => z > earTop + 8),
    headLength: P.glabella && Number.isFinite(back) ? back - P.glabella[1] : null,
    headCircumference: circumference,
    bizygomaticBreadth: widthIn((x, y, z) => z > -14 && z < 12 && y < -15 && y > -55),
    bigonialBreadth: widthIn((x, y, z) => z > L.gonion[2] - 12 && z < L.gonion[2] + 8 && y > -36 && y < -4),
    minimumFrontalBreadth: widthIn((x, y, z) => z > L.glabella[2] + 6 && z < L.glabella[2] + 16 && y > L.glabella[1] + 14 && y < L.glabella[1] + 20),
    mentonSellionLength: dist(P.menton, P.sellion), subnasaleSellionLength: dist(P.subnasale, P.sellion), noseProtrusion: dist(P.subnasale, P.pronasale),
    neckCircumference: neck,
    bitragionCoronalArc: arc([0, 0.001, top]), bitragionFrontalArc: arc(frontal), bitragionSubnasaleArc: arc(sn), bitragionChinArc: arc(P.pogonion ?? chin),
  }
  return { dims: Object.fromEntries(Object.entries(dims).map(([key, value]) => [key, round1(value)])), profile: P, extra: { tragionToVertex: round1(top), mentonToVertex: P.menton ? round1(top - P.menton[2]) : null } }
}

/** The part of the head a point belongs to (atlas coordinates), for a table of errors by part. */
export function regionOf(landmarks) {
  const L = landmarks, tx = L.tragion[0]
  return (x, y, z) => {
    const ax = Math.abs(x)
    if (ax > tx + 2.5 && y > -4 && y < 48 && z > L.earBottom[2] - 6 && z < L.earTop[2] + 6) return 'ears'
    if (ax < 20 && z > L.subnasale[2] - 2 && z < L.sellion[2] + 4 && y < L.subnasale[1] + 12) return 'nose'
    if (ax > 12 && ax < 54 && z > L.pupil[2] - 16 && z < L.pupil[2] + 15 && y < -52) return 'eyes'
    if (ax < 30 && z > L.stomion[2] - 14 && z <= L.subnasale[2] - 2 && y < -68) return 'mouth'
    if (z > L.menton[2] - 6 && z <= L.stomion[2] - 14 && y < -18) return 'chin and jaw'
    if (z > L.subnasale[2] - 14 && z <= L.pupil[2] - 14 && y < -28) return 'cheeks'
    if (z >= L.sellion[2] && z < L.glabella[2] + 26 && y < -40) return 'brow and forehead'
    if (z < L.menton[2] - 6 || (z < -42 && y > -18)) return 'neck'
    return 'cranium'
  }
}
/**
 * How far a surface (a cloud in atlas coordinates) is from the atlas, in millimetres at life size: over everything and
 * by part. Positive bias is outside the atlas (too much), negative inside (too little). With the samples' normals it
 * also says how far the surface faces from where the atlas faces at the same place, in degrees: a lumpy surface can
 * sit within a millimetre or two of the right one and still face the wrong way everywhere, and that is what an eye
 * sees first.
 */
export function distanceReport(cloud, head, normals = null) {
  const region = regionOf(head.landmarks), parts = new Map()
  const fresh = () => ({ n: 0, abs: 0, signed: 0, list: [], turn: 0, turns: 0, turnList: [] })
  const all = fresh(), F = head.F, h = 0.5
  for (let i = 0; i < cloud.length; i += 3) {
    const x = cloud[i], y = cloud[i + 1], z = cloud[i + 2]
    if (z < -190) continue   // the cut at the base of the neck is not a surface
    const value = F(x, y, z), name = region(x, y, z)
    let part = parts.get(name); if (!part) { part = fresh(); parts.set(name, part) }
    let angle = null
    if (normals && (i / 3) % 5 === 0) {
      const gx = F(x + h, y, z) - F(x - h, y, z), gy = F(x, y + h, z) - F(x, y - h, z), gz = F(x, y, z + h) - F(x, y, z - h), gl = Math.hypot(gx, gy, gz)
      if (gl > 1e-9) angle = Math.acos(Math.max(-1, Math.min(1, (gx * normals[i] + gy * normals[i + 1] + gz * normals[i + 2]) / gl))) * 180 / Math.PI
    }
    for (const bucket of [all, part]) {
      bucket.n++; bucket.abs += Math.abs(value); bucket.signed += value; if (bucket.n % 7 === 0) bucket.list.push(Math.abs(value))
      if (angle !== null) { bucket.turn += angle; bucket.turns++; if (bucket.turns % 3 === 0) bucket.turnList.push(angle) }
    }
  }
  const r2 = value => Math.round(value * 100) / 100
  const row = bucket => {
    const sorted = bucket.list.sort((p, q) => p - q), turns = bucket.turnList.sort((p, q) => p - q)
    return { points: bucket.n, mean_mm: r2(bucket.abs / bucket.n), bias_mm: r2(bucket.signed / bucket.n), p95_mm: r2(sorted[Math.floor(sorted.length * 0.95)] ?? 0),
      ...(bucket.turns ? { facing_deg: Math.round(bucket.turn / bucket.turns * 10) / 10, facing_p95_deg: Math.round((turns[Math.floor(turns.length * 0.95)] ?? 0) * 10) / 10 } : {}) }
  }
  return { all: row(all), parts: Object.fromEntries([...parts.entries()].sort((p, q) => q[1].abs / q[1].n - p[1].abs / p[1].n).map(([name, bucket]) => [name, row(bucket)])) }
}

/** Sizes the atlas is built with and no instrument here reads back (on the atlas or on a sculpt). */
export const BUILT_IN = ['noseBreadth', 'lipLength', 'interpupillaryDistance', 'nasalRootBreadth', 'maximumFrontalBreadth']

/** A scorecard: each measured dimension against the survey, in standard deviations from the mean. */
export function scoreHead(measured, sex = 'men') {
  const rows = [], norms = SURVEY[sex].dims
  for (const [name, [mean, sd]] of Object.entries(norms)) {
    const value = measured.dims[name]
    if (value === undefined) continue
    rows.push(value === null ? { name, mean, sd, value: null, z: null } : { name, mean, sd, value, off: round1(value - mean), z: Math.round((value - mean) / sd * 100) / 100 })
  }
  const scored = rows.filter(row => row.z !== null), abs = scored.map(row => Math.abs(row.z))
  const features = Object.entries(measured.profile).map(([name, at]) => ({ name, present: at !== null }))
  return {
    rows, measured: scored.length, missing: rows.filter(row => row.z === null).map(row => row.name),
    within_1_sd: abs.filter(value => value <= 1).length, within_half_sd: abs.filter(value => value <= 0.5).length,
    mean_abs_z: scored.length ? Math.round(abs.reduce((sum, value) => sum + value, 0) / scored.length * 100) / 100 : null, worst: scored.sort((p, q) => Math.abs(q.z) - Math.abs(p.z)).slice(0, 3).map(row => `${row.name} ${row.z > 0 ? '+' : ''}${row.z} SD`),
    features_present: features.filter(feature => feature.present).length, features_missing: features.filter(feature => !feature.present).map(feature => feature.name),
  }
}

/**
 * Fit the free sizes until the instruments read the survey's means. One size per dimension, corrected by the measured
 * miss with a gain under one, measure again: the same loop the sculpting uses.
 */
export function fitHead(sex = 'men', { rounds = 8, step = 2, log = () => {} } = {}) {
  const norms = SURVEY[sex].dims
  let free = {}
  // dimension -> [free size, how much the size moves per millimetre of miss]
  const drive = { headBreadth: ['headHalfBreadth', 0.5], headLength: ['headHalfLength', 0.5], bitragionCoronalArc: ['vertexHeight', 0.45], headCircumference: ['squareness', 0.012],
    bitragionFrontalArc: ['glabellaDepth', 0.45], bizygomaticBreadth: ['zygionHalf', 0.5], bigonialBreadth: ['gonionHalf', 0.5], mentonSellionLength: ['mentonDrop', 0.9],
    subnasaleSellionLength: ['subnasaleDrop', 0.9], noseProtrusion: ['tipForward', 0.9], neckCircumference: ['neckScale', 0.0022],
    bitragionSubnasaleArc: ['cheekForward', 0.5], bitragionChinArc: ['jawFullness', 0.35], minimumFrontalBreadth: ['templeHalf', 0.5] }
  let last
  for (let round = 0; round < rounds; round++) {
    const head = buildHead(sex, free), measured = measureHead(cloudOf(head.F, head.bounds, step), head.landmarks, { slab: Math.max(1.5, step * 0.8), bin: Math.max(1, step) })
    last = { head, measured }
    const miss = Object.fromEntries(Object.keys(drive).map(name => [name, measured.dims[name] === null ? null : norms[name][0] - measured.dims[name]]))
    log({ round, worst: Object.entries(miss).filter(([, value]) => value !== null).sort((p, q) => Math.abs(q[1]) - Math.abs(p[1])).slice(0, 4).map(([name, value]) => `${name} ${value.toFixed(1)}`) })
    if (round === rounds - 1) break
    const next = { ...head.params }
    for (const [name, [size, gain]] of Object.entries(drive)) if (miss[name] !== null) next[size] += Math.max(-6 / gain * gain, Math.min(6, miss[name])) * gain * 0.8
    next.squareness = Math.min(3.2, Math.max(2, next.squareness)); next.cheekForward = Math.min(10, Math.max(-8, next.cheekForward)); next.jawFullness = Math.min(8, Math.max(-6, next.jawFullness)); next.templeHalf = Math.min(8, Math.max(-8, next.templeHalf))
    free = next
  }
  return { free: Object.fromEntries(Object.entries(last.head.params).map(([key, value]) => [key, Math.round(value * 1000) / 1000])), measured: last.measured }
}

// ------------------------------------------------------------------------------------------------------- pictures
const crcTable = (() => { const table = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; table[n] = c >>> 0 } return table })()
const crc = buffer => { let c = 0xffffffff; for (const byte of buffer) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
/** Write an 8-bit greyscale PNG. */
export function writePng(file, width, height, grey) {
  const raw = Buffer.alloc((width + 1) * height)
  for (let j = 0; j < height; j++) { raw[j * (width + 1)] = 0; for (let i = 0; i < width; i++) raw[j * (width + 1) + 1 + i] = grey[j * width + i] }
  const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), body.length + 4); return out }
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 0
  fs.writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]))
}
/** A white-on-black mask of a depth map (the outline target measure_capture compares against). */
export const maskOf = map => Uint8Array.from(map.values, value => Number.isNaN(value) ? 0 : 255)
/** A lit picture of a depth map, to look at. */
export function shadeOf(map, light = [-0.45, 0.5, 0.74]) {
  const { cols, rows, step, values } = map, out = new Uint8Array(cols * rows)
  const at = (i, j) => values[Math.max(0, Math.min(rows - 1, j)) * cols + Math.max(0, Math.min(cols - 1, i))]
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const here = at(i, j); if (Number.isNaN(here)) { out[j * cols + i] = 18; continue }
    const e = at(i + 1, j), w = at(i - 1, j), n = at(i, j - 1), s = at(i, j + 1)
    const du = ((Number.isNaN(e) ? here : e) - (Number.isNaN(w) ? here : w)) / (2 * step), dv = ((Number.isNaN(n) ? here : n) - (Number.isNaN(s) ? here : s)) / (2 * step)
    const len = Math.hypot(du, dv, 1), lit = (-du * light[0] - dv * light[1] + light[2]) / len / Math.hypot(...light)
    out[j * cols + i] = Math.round(40 + 205 * Math.max(0, lit))
  }
  return out
}

/** The fitted sizes, written by `node atlas.mjs fit` (so building the atlas does not need the fit each time). */
export const FITTED = (() => { try { return JSON.parse(fs.readFileSync(new URL('./atlas-fit.json', import.meta.url), 'utf8')) } catch { return {} } })()
/** The atlas for a sex, with its fitted sizes. */
export const atlas = (sex = 'men') => buildHead(sex, FITTED[sex]?.free ?? {})

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop()) && process.argv[2]) {
  const [, , command, a1, a2] = process.argv
  if (command === 'fit') {
    const out = {}
    for (const sex of ['men', 'women']) { const fit = fitHead(sex, { rounds: 9, step: 2, log: row => console.error(sex, JSON.stringify(row)) }); out[sex] = { free: fit.free } }
    fs.writeFileSync(new URL('./atlas-fit.json', import.meta.url), JSON.stringify(out, null, 1) + '\n')
    console.log('wrote atlas-fit.json')
  } else if (command === 'score') {
    const sex = a1 ?? 'men', head = atlas(sex), measured = measureHead(cloudOf(head.F, head.bounds, Number(a2 ?? 1)), head.landmarks)
    console.log(JSON.stringify({ sex, ...scoreHead(measured, sex), extra: measured.extra, profile: measured.profile }, null, 1))
  } else if (command === 'preview') {
    const sex = a2 ?? 'men', head = atlas(sex), dir = a1
    for (const [name, view] of [['front', VIEWS.front], ['right', VIEWS.right], ['three_quarter', turned(40)]]) {
      const map = depthMap(head.F, view, { u0: -130, u1: 130, v0: head.bounds.z[0], v1: head.bounds.z[1], step: 1 })
      writePng(`${dir}/atlas_${sex}_${name}.png`, map.cols, map.rows, shadeOf(map))
    }
    console.log('wrote previews to', dir)
  }
}
