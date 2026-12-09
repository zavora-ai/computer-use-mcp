// The anatomical head atlas of the blender-sculpt skill: a head built to the survey's means, the instruments that
// measure it (and any sculpt), and the list of its forms as primitives a keyboard can make.
import assert from 'node:assert/strict'
import test from 'node:test'
import { atlas, buildHead, cloudOf, measureHead, scoreHead, distanceReport, meshSamples, profileOf, castDepth, VIEWS, SURVEY, BUILT_IN } from '../skills/blender-sculpt/scripts/atlas.mjs'

const men = atlas('men')
const cloud = cloudOf(men.F, men.bounds, 2)
const measured = measureHead(cloud, men.landmarks, { slab: 1.6, bin: 2 })

test('the atlas reads the survey means on its own calipers and tape', () => {
  const card = scoreHead(measured, 'men')
  assert.equal(card.measured, 14, 'fourteen of the survey\'s dimensions are read by an instrument')
  assert.equal(card.within_1_sd, 14, JSON.stringify(card.worst))
  assert.ok(card.within_half_sd >= 13, `within half a standard deviation: ${card.within_half_sd} (${card.worst.join(', ')})`)
  assert.ok(card.mean_abs_z < 0.25, `mean distance from the mean, in standard deviations: ${card.mean_abs_z}`)
  // the survey's own numbers, as printed in its Table VI
  assert.deepEqual(SURVEY.men.dims.headBreadth, [153.0, 6.0]); assert.deepEqual(SURVEY.women.dims.mentonSellionLength, [113.4, 6.1]); assert.equal(SURVEY.men.n, 2543)
  // what no instrument reads is said, not scored
  for (const name of BUILT_IN) assert.equal(measured.dims[name], undefined, `${name} is built in, not measured`)
})

test('the profile has its ten landmarks, in order from brow to chin', () => {
  const order = ['glabella', 'sellion', 'pronasale', 'subnasale', 'labraleSuperius', 'stomion', 'labraleInferius', 'sublabiale', 'pogonion', 'menton']
  const found = profileOf(cloud, { bin: 2 }).landmarks
  for (const name of order) assert.ok(found[name], `${name} was found`)
  for (let i = 1; i < order.length; i++) assert.ok(found[order[i]][2] < found[order[i - 1]][2], `${order[i]} is below ${order[i - 1]}`)
  // the nose tip is the most forward point of the face; the lips meet behind both lips
  assert.ok(found.pronasale[1] < found.subnasale[1] && found.pronasale[1] < found.glabella[1])
  assert.ok(found.stomion[1] > found.labraleSuperius[1] && found.stomion[1] > found.labraleInferius[1])
})

test('a ball is not a head: the scorecard says what is missing and how far off it is', () => {
  const ball = (x, y, z) => Math.hypot(x, y, z - 20) - 95
  const points = cloudOf(ball, men.bounds, 3)
  const card = scoreHead(measureHead(points, men.landmarks, { slab: 2.4, bin: 3 }), 'men')
  assert.ok(card.features_present <= 4, `a ball has no lips or chin: ${card.features_present} landmarks`)
  assert.ok(card.features_missing.includes('stomion') && card.features_missing.includes('pogonion'))
  const far = distanceReport(points, men)
  assert.ok(far.all.mean_mm > 8, `mean distance ${far.all.mean_mm} mm`)
  assert.ok(far.parts.nose.bias_mm < -1, `where the nose should be, the ball is inside the atlas (${far.parts.nose.bias_mm} mm)`)
})

test('distance is zero on the atlas itself; facing tells a lumpy surface from a smooth one at the same distance', () => {
  const own = distanceReport(cloud, men)
  assert.ok(own.all.mean_mm < 0.05 && own.all.p95_mm < 0.1, JSON.stringify(own.all))
  // a patch of the forehead as triangles, once as it is and once with every other row pushed 1 mm in and out
  const patch = bump => {
    const vertices = [], triangles = [], n = 16
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) {
      const u = -16 + i * 2, v = 60 + j * 2, t = castDepth(men.F, VIEWS.front, u, v)
      vertices.push(u, -t + (bump && j % 2 ? 1 : bump ? -1 : 0), v)
    }
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const a = j * (n + 1) + i, b = a + 1, c = a + n + 1, d = c + 1; triangles.push(a, b, c, b, d, c) }
    return meshSamples(Float32Array.from(vertices), Int32Array.from(triangles), 1)
  }
  const smooth = patch(false), lumpy = patch(true)
  const flat = distanceReport(smooth.points, men, smooth.normals), rough = distanceReport(lumpy.points, men, lumpy.normals)
  assert.ok(flat.all.mean_mm < 0.3 && flat.all.facing_deg < 6, JSON.stringify(flat.all))
  assert.ok(rough.all.mean_mm < 1.1, `the lumpy patch is still within about a millimetre (${rough.all.mean_mm})`)
  assert.ok(rough.all.facing_deg > 30, `and faces the wrong way (${rough.all.facing_deg} degrees)`)
})

test('every additive form is listed as a primitive a keyboard can make', () => {
  const prims = men.prims
  assert.equal(prims.length, 31)
  assert.equal(prims[0].name, 'braincase'); assert.equal(prims.find(prim => prim.name === 'neck').kind, 'Cylinder')
  for (const prim of prims) { assert.equal(prim.c.length, 3); assert.ok(prim.r.every(radius => radius > 2)); assert.ok(prim.rot.length <= 2) }
  // pairs are mirrored: centres across x, rotations about Z (and Y) with the other sign
  const left = prims.find(prim => prim.name === 'mandible L'), right = prims.find(prim => prim.name === 'mandible R')
  assert.equal(left.c[0], -right.c[0]); assert.equal(left.rot[1][1], -right.rot[1][1]); assert.equal(left.rot[0][1], right.rot[0][1])
  // the typed rotations lay the ellipsoid's long axis along the form: rotate the axis as Blender does and compare
  const turn = (v, [axis, degrees]) => {
    const a = degrees * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), [x, y, z] = v
    return axis === 'x' ? [x, y * c - z * s, y * s + z * c] : axis === 'y' ? [x * c + z * s, y, -x * s + z * c] : [x * c - y * s, x * s + y * c, z]
  }
  const laid = prim => { let v = [0, 0, 0]; v[prim.r.indexOf(Math.max(...prim.r))] = 1; for (const step of prim.rot) v = turn(v, step); return v }
  const unit = v => { const l = Math.hypot(...v); return v.map(value => value / l) }, dot = (p, q) => Math.abs(p[0] * q[0] + p[1] * q[1] + p[2] * q[2])
  const L = men.landmarks, q = men.params
  const jaw = unit([15 - (q.gonionHalf - 14), L.pogonion[1] + 17 - -12, L.pogonion[2] + 4 - L.gonion[2]])
  assert.ok(dot(laid(left), jaw) > 0.999, `mandible: ${JSON.stringify(left.rot)}`)
  assert.ok(dot(laid(right), [-jaw[0], jaw[1], jaw[2]]) > 0.999, 'and its mirror')
  const dorsum = prims.find(prim => prim.name === 'nasal dorsum')
  assert.equal(dorsum.rot.length, 1, 'a form in the midline needs one rotation')
  assert.ok(laid(dorsum)[1] * laid(dorsum)[2] > 0, 'the bridge of the nose runs forward as it runs down')
})

test('the sizes follow the column: a woman\'s atlas is smaller where the survey says so', () => {
  const women = buildHead('women')
  assert.ok(women.landmarks.menton[2] > men.landmarks.menton[2], 'a shorter face')
  assert.ok(women.landmarks.pupil[0] < men.landmarks.pupil[0]); assert.ok(women.prims.find(prim => prim.name === 'neck').r[0] < men.prims.find(prim => prim.name === 'neck').r[0])
})
