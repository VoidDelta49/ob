import * as THREE from 'three';
import { HAND_B64, POS_SCALE } from './hand-data.js';

// Floating hands: the bridge hand on the cloth (or rail) and the grip hand on the butt, VR style (no arms).
// The mesh is the rigged WebXR "generic-hand" (the Oculus-style hand, MIT, see hand-data.js), smoothed with one level of
// Phong-tessellated subdivision so silhouettes stay round up close, and shaded as skin: per-channel wrapped diffuse
// (red light scatters furthest under the skin), sheen for the fine fuzz, nails glossier and paler, knuckles redder.
// The bridge hand is the same right-hand mesh reflected across the cue's vertical plane, so one mesh serves both.

// Joint order (matches tools/pack-hand.mjs). Joint frames follow WebXR: −Z along the bone toward the tip,
// +Y out of the palm side, +X toward the thumb side. A joint's rotation moves its own segment and everything distal.
const N = 25;
const PARENT = [-1, 0, 1, 2, 3, 0, 5, 6, 7, 8, 0, 10, 11, 12, 13, 0, 15, 16, 17, 18, 0, 20, 21, 22, 23];
export const J = { wrist: 0, thumb: 1, index: 5, middle: 10, ring: 15, pinky: 20 }; // + 0 metacarpal, 1 proximal, 2 (intermediate), …

function decode() {
  const bin = Uint8Array.from(atob(HAND_B64), (c) => c.charCodeAt(0));
  const dv = new DataView(bin.buffer);
  const nV = dv.getUint32(0, true), nI = dv.getUint32(4, true);
  let o = 8;
  const rest = new Float32Array(N * 7);
  for (let i = 0; i < N * 7; i++, o += 4) rest[i] = dv.getFloat32(o, true);
  const pos = new Float32Array(nV * 3), nrm = new Float32Array(nV * 3);
  for (let i = 0; i < nV * 3; i++, o += 2) pos[i] = dv.getInt16(o, true) * POS_SCALE;
  for (let i = 0; i < nV * 3; i++, o += 1) nrm[i] = dv.getInt8(o) / 127;
  const jnt = bin.slice(o, o + nV * 4); o += nV * 4;
  const wgt = bin.slice(o, o + nV * 4); o += nV * 4;
  const idx = new Uint32Array(nI);
  for (let i = 0; i < nI; i++, o += 2) idx[i] = dv.getUint16(o, true);
  return { nV, rest, pos, nrm, jnt, wgt, idx };
}

// Weld vertices split by UV seams (the game has no use for UVs), then one level of subdivision: each edge midpoint is
// pulled onto the average of its two end vertices' tangent planes (Phong tessellation), so the coarse polygons round off.
function smooth({ nV, pos, nrm, jnt, wgt, idx }) {
  const map = new Int32Array(nV), seen = new Map();
  const P = [], Nn = [], W = []; // welded: positions, normal sums, weight maps
  for (let v = 0; v < nV; v++) {
    const k = `${Math.round(pos[v * 3] * 1e5)},${Math.round(pos[v * 3 + 1] * 1e5)},${Math.round(pos[v * 3 + 2] * 1e5)}`;
    let w = seen.get(k);
    if (w === undefined) {
      w = P.length / 3; seen.set(k, w);
      P.push(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]); Nn.push(0, 0, 0);
      const m = new Map();
      for (let q = 0; q < 4; q++) if (wgt[v * 4 + q]) m.set(jnt[v * 4 + q], (m.get(jnt[v * 4 + q]) || 0) + wgt[v * 4 + q] / 255);
      W.push(m);
    }
    Nn[w * 3] += nrm[v * 3]; Nn[w * 3 + 1] += nrm[v * 3 + 1]; Nn[w * 3 + 2] += nrm[v * 3 + 2];
    map[v] = w;
  }
  for (let w = 0; w < Nn.length; w += 3) { const l = Math.hypot(Nn[w], Nn[w + 1], Nn[w + 2]) || 1; Nn[w] /= l; Nn[w + 1] /= l; Nn[w + 2] /= l; }
  const nBase = P.length / 3; // welded original vertices come first; the solver uses only these
  const edges = new Map();
  const mid = (a, b) => {
    const k = a < b ? a * 65536 + b : b * 65536 + a;
    let m = edges.get(k);
    if (m !== undefined) return m;
    m = P.length / 3; edges.set(k, m);
    const p = [0, 1, 2].map((c) => (P[a * 3 + c] + P[b * 3 + c]) / 2);
    const proj = (v) => { const d = (p[0] - P[v * 3]) * Nn[v * 3] + (p[1] - P[v * 3 + 1]) * Nn[v * 3 + 1] + (p[2] - P[v * 3 + 2]) * Nn[v * 3 + 2]; return [0, 1, 2].map((c) => p[c] - d * Nn[v * 3 + c]); };
    const pa = proj(a), pb = proj(b), A = 0.75;
    P.push(...[0, 1, 2].map((c) => p[c] * (1 - A) + ((pa[c] + pb[c]) / 2) * A));
    const n = [0, 1, 2].map((c) => Nn[a * 3 + c] + Nn[b * 3 + c]), l = Math.hypot(...n) || 1;
    Nn.push(n[0] / l, n[1] / l, n[2] / l);
    const wm = new Map();
    for (const [j, x] of W[a]) wm.set(j, x / 2);
    for (const [j, x] of W[b]) wm.set(j, (wm.get(j) || 0) + x / 2);
    W.push(wm);
    return m;
  };
  const tri = [];
  for (let t = 0; t < idx.length; t += 3) {
    const a = map[idx[t]], b = map[idx[t + 1]], c = map[idx[t + 2]];
    if (a === b || b === c || a === c) continue;
    const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a);
    tri.push(a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca);
  }
  const n = P.length / 3, J4 = new Uint16Array(n * 4), W4 = new Float32Array(n * 4);
  W.forEach((m, v) => {
    const top = [...m].sort((x, y) => y[1] - x[1]).slice(0, 4), s = top.reduce((acc, e) => acc + e[1], 0) || 1;
    top.forEach(([j, x], q) => { J4[v * 4 + q] = j; W4[v * 4 + q] = x / s; });
  });
  return { pos: new Float32Array(P), nrm: new Float32Array(Nn), J4, W4, idx: tri, nBase };
}

const SKIN = new THREE.Color(0xc3907a), PALM = new THREE.Color(0xd3a48e), KNUCKLE = new THREE.Color(0xb27a68), NAIL = new THREE.Color(0xe6cdc2);

// Per-vertex skin tone and roughness from where the vertex sits on its bone (rest pose): nails on the back of the last
// segment, redder knuckles over the joints, a paler palm and finger pads.
function skinColours(g, rest) {
  const n = g.pos.length / 3, col = new Float32Array(n * 3), rough = new Float32Array(n);
  const bp = [], bq = [];
  for (let i = 0; i < N; i++) { bp.push(new THREE.Vector3().fromArray(rest, i * 7)); bq.push(new THREE.Quaternion().fromArray(rest, i * 7 + 3).invert()); }
  const segLen = (i) => bp[i].distanceTo(bp[i + 1]);
  const v = new THREE.Vector3(), c = new THREE.Color();
  const sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  for (let k = 0; k < n; k++) {
    let j = g.J4[k * 4];
    for (let q = 1; q < 4; q++) if (g.W4[k * 4 + q] > g.W4[k * 4]) j = g.J4[k * 4 + q];
    v.fromArray(g.pos, k * 3).sub(bp[j]).applyQuaternion(bq[j]); // bone-local: −z distal, +y palmar
    const finger = j > 0 && (j - 1) % 5 !== 4; // not the wrist, not a tip
    let palm = 0, nail = 0, knuckle = 0;
    // palm side: normal pointing along the bone's +Y
    const nl = new THREE.Vector3().fromArray(g.nrm, k * 3).applyQuaternion(bq[j]);
    palm = sstep(0.1, 0.6, nl.y);
    const isDistal = j === 3 || (j >= 5 && (j - 5) % 5 === 3);
    if (isDistal) {
      const len = segLen(j), t = -v.z / len;
      nail = sstep(-0.35, -0.75, nl.y) * sstep(0.18, 0.4, t) * (1 - sstep(1.05, 1.2, t)) * sstep(-0.004, -0.0065, v.y) * (1 - sstep(0.0055, 0.0075, Math.abs(v.x)));
    }
    if (finger && j !== 0) knuckle = sstep(-0.2, -0.7, nl.y) * (1 - sstep(0.004, 0.012, Math.abs(v.z))) ; // over the joint itself
    c.copy(SKIN).lerp(PALM, palm * 0.8).lerp(KNUCKLE, knuckle * 0.55).lerp(NAIL, nail);
    col[k * 3] = c.r; col[k * 3 + 1] = c.g; col[k * 3 + 2] = c.b;
    rough[k] = 0.52 - 0.12 * palm * 0 - 0.3 * nail + 0.06 * knuckle;
  }
  return { col, rough };
}

let shared = null;
function sharedGeometry() {
  if (shared) return shared;
  const raw = decode(), g = smooth(raw);
  const { col, rough } = skinColours(g, raw.rest);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(g.pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(g.nrm, 3));
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(g.J4, 4));
  geo.setAttribute('skinWeight', new THREE.BufferAttribute(g.W4, 4));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('rough', new THREE.BufferAttribute(rough, 1));
  geo.setIndex(g.idx);
  geo.userData.nBase = g.nBase;
  shared = { geo, rest: raw.rest };
  return shared;
}

function skinMaterial() {
  const mat = new THREE.MeshPhysicalMaterial({
    vertexColors: true, roughness: 0.5, specularIntensity: 0.55, sheen: 0.35, sheenRoughness: 0.6, sheenColor: new THREE.Color(0xffd2bd), transparent: true,
  });
  mat.onBeforeCompile = (sh) => {
    const lights = THREE.ShaderChunk.lights_physical_pars_fragment.replace(
      'reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseColor );',
      // wrapped diffuse per channel: light bleeds past the terminator, red the furthest (subsurface scattering, cheaply)
      `{ float nl = dot( geometryNormal, directLight.direction ); vec3 w = vec3( 0.32, 0.13, 0.09 );
         vec3 wl = clamp( ( nl + w ) / ( ( 1.0 + w ) * ( 1.0 + w ) ), 0.0, 1.0 );
         reflectedLight.directDiffuse += directLight.color * wl * BRDF_Lambert( material.diffuseColor ); }`);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float rough;\nvarying float vRough;\nvarying vec3 vRest;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRough = rough;\nvRest = position;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
varying float vRough;
varying vec3 vRest;
float hash3( vec3 p ) { p = fract( p * 0.3183099 + 0.1 ); p *= 17.0; return fract( p.x * p.y * p.z * ( p.x + p.y + p.z ) ); }
float vnoise( vec3 x ) {
  vec3 i = floor( x ), f = fract( x ); f = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( mix( hash3( i ), hash3( i + vec3( 1, 0, 0 ) ), f.x ), mix( hash3( i + vec3( 0, 1, 0 ) ), hash3( i + vec3( 1, 1, 0 ) ), f.x ), f.y ),
              mix( mix( hash3( i + vec3( 0, 0, 1 ) ), hash3( i + vec3( 1, 0, 1 ) ), f.x ), mix( hash3( i + vec3( 0, 1, 1 ) ), hash3( i + vec3( 1, 1, 1 ) ), f.x ), f.y ), f.z );
}`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = vRough;')
      // mottled tone: blotchy redness at a few-centimetre scale
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= vec3( 1.0, 0.97, 0.96 ) + vec3( 0.0, 0.03, 0.04 ) * vnoise( vRest * 60.0 );')
      // micro relief in bind-pose space (moves with the skin): pores + fine creases, faded out once it would alias
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
{
  float fw = length( fwidth( vRest ) );
  float amp = 0.00012 * clamp( 1.0 - fw * 900.0, 0.0, 1.0 );
  float h = amp * ( 0.6 * vnoise( vRest * 1400.0 ) + 0.4 * vnoise( vRest * vec3( 500.0, 2600.0, 500.0 ) ) );
  vec2 dH = vec2( dFdx( h ), dFdy( h ) );
  vec3 sx = dFdx( - vViewPosition ), sy = dFdy( - vViewPosition );
  vec3 r1 = cross( sy, normal ), r2 = cross( normal, sx );
  float det = dot( sx, r1 ) * faceDirection;
  normal = normalize( abs( det ) * normal - sign( det ) * ( dH.x * r1 + dH.y * r2 ) );
}`)
      .replace('#include <lights_physical_pars_fragment>', lights);
  };
  mat.customProgramCacheKey = () => 'skin';
  return mat;
}

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _v = new THREE.Vector3();

class Hand {
  constructor() {
    const { geo, rest } = sharedGeometry();
    this.root = new THREE.Group();
    this.root.matrixAutoUpdate = false;
    this.mat = skinMaterial();
    this.restW = []; // rest world (armature) matrices
    this.local = []; // rest transform relative to the parent joint
    this.bones = [];
    for (let i = 0; i < N; i++) {
      const b = new THREE.Bone();
      b.position.fromArray(rest, i * 7); b.quaternion.fromArray(rest, i * 7 + 3);
      b.updateMatrix(); this.restW.push(b.matrix.clone());
      this.bones.push(b); this.root.add(b);
    }
    for (let i = 0; i < N; i++) this.local.push(PARENT[i] < 0 ? this.restW[i].clone() : this.restW[PARENT[i]].clone().invert().multiply(this.restW[i]));
    this.mesh = new THREE.SkinnedMesh(geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = true; this.mesh.receiveShadow = true;
    this.root.add(this.mesh);
    this.root.updateMatrixWorld(true);
    this.mesh.bind(new THREE.Skeleton(this.bones), new THREE.Matrix4());
    this.posed = this.restW.map((m) => m.clone()); // posed armature-space matrices
    this.restInv = this.restW.map((m) => m.clone().invert());
    // hand frame from the rest pose: origin at the wrist, F toward the middle knuckle, P out of the palm, T = F × P (thumb side)
    const w = new THREE.Vector3().setFromMatrixPosition(this.restW[0]);
    const F = new THREE.Vector3().setFromMatrixPosition(this.restW[J.middle + 1]).sub(w).normalize();
    const P = new THREE.Vector3(0, 1, 0).applyQuaternion(new THREE.Quaternion().setFromRotationMatrix(this.restW[0]));
    P.addScaledVector(F, -P.dot(F)).normalize();
    const T = new THREE.Vector3().crossVectors(F, P);
    this.frameInv = new THREE.Matrix4().makeBasis(T, P, F).setPosition(w).invert();
    this.place = new THREE.Matrix4();
    this.opacity = 1;
  }
  // pose: array of [joint, curl, spread, twist] (radians; curl bends toward the palm, spread toward the pinky)
  setPose(pose) {
    const rot = new Array(N).fill(null);
    for (const [j, c, s = 0, t = 0] of pose) rot[j] = _q.setFromEuler(_e.set(c, s, t, 'YXZ')).clone();
    for (let i = 0; i < N; i++) {
      const m = this.posed[i];
      if (PARENT[i] < 0) m.copy(this.local[i]); else m.multiplyMatrices(this.posed[PARENT[i]], this.local[i]);
      if (rot[i]) m.multiply(_m.makeRotationFromQuaternion(rot[i]));
      this.bones[i].matrix.copy(m);
      m.decompose(this.bones[i].position, this.bones[i].quaternion, this.bones[i].scale);
    }
    // CPU-skinned vertices in armature space: the placement code fits the cue against the real skin, not the joints
    const g = this.mesh.geometry, P = g.attributes.position.array, SI = g.attributes.skinIndex.array, SW = g.attributes.skinWeight.array;
    const n = g.userData.nBase, mats = this.posed.map((m, i) => m.clone().multiply(this.restInv[i]).elements);
    if (!this.verts) this.verts = new Float32Array(n * 3);
    const V = this.verts;
    for (let v = 0; v < n; v++) {
      const x = P[v * 3], y = P[v * 3 + 1], z = P[v * 3 + 2];
      let ox = 0, oy = 0, oz = 0;
      for (let q = 0; q < 4; q++) {
        const w = SW[v * 4 + q];
        if (!w) continue;
        const e = mats[SI[v * 4 + q]];
        ox += w * (e[0] * x + e[4] * y + e[8] * z + e[12]); oy += w * (e[1] * x + e[5] * y + e[9] * z + e[13]); oz += w * (e[2] * x + e[6] * y + e[10] * z + e[14]);
      }
      V[v * 3] = ox; V[v * 3 + 1] = oy; V[v * 3 + 2] = oz;
    }
  }
  // posed skin vertices in world space (current placement)
  worldVerts() {
    const V = this.verts, n = V.length;
    if (!this.wv) this.wv = new Float32Array(n);
    const e = this.root.matrix.elements, W = this.wv;
    for (let i = 0; i < n; i += 3) {
      const x = V[i], y = V[i + 1], z = V[i + 2];
      W[i] = e[0] * x + e[4] * y + e[8] * z + e[12]; W[i + 1] = e[1] * x + e[5] * y + e[9] * z + e[13]; W[i + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
    }
    return W;
  }
  // Place the hand: palm normal P, finger direction F (world, unit, perpendicular), wrist at o. With `mirror` (a unit
  // normal) the right-hand mesh becomes a left hand: it is laid out with reflected axes, then reflected across the plane
  // through o with that normal, so the left hand's palm and fingers end up along P and F.
  setFrame(P, F, o, mirror = null) {
    if (!mirror) {
      this.place.makeBasis(_v.crossVectors(F, P), P, F).setPosition(o);
    } else {
      const n = mirror;
      const R = _m.set(
        1 - 2 * n.x * n.x, -2 * n.x * n.y, -2 * n.x * n.z, 0,
        -2 * n.y * n.x, 1 - 2 * n.y * n.y, -2 * n.y * n.z, 0,
        -2 * n.z * n.x, -2 * n.z * n.y, 1 - 2 * n.z * n.z, 0, 0, 0, 0, 1);
      const rP = P.clone().transformDirection(R), rF = F.clone().transformDirection(R);
      this.place.makeBasis(_v.crossVectors(rF, rP), rP, rF).setPosition(0, 0, 0).premultiply(R).setPosition(o);
    }
    this.root.matrix.multiplyMatrices(this.place, this.frameInv);
    this.root.matrixWorldNeedsUpdate = true;
  }
  joint(i, out = new THREE.Vector3()) { return out.setFromMatrixPosition(this.posed[i]).applyMatrix4(this.root.matrix); }
  setOpacity(o) {
    if (o === this.opacity) return;
    this.opacity = o;
    this.mat.opacity = o; this.mat.depthWrite = o > 0.6; this.mesh.castShadow = o > 0.5;
  }
}

// ---------- poses ----------
// Each finger's joints in order: metacarpal (palm arch), proximal (knuckle), intermediate, distal.
const finger = (f, mc, mcp, pip, dip, spread = 0, twist = 0) => [[f, mc], [f + 1, mcp, -spread, twist], [f + 2, pip], [f + 3, dip]];
export const POSES = {
  // Open (V) bridge: fingers spread and clawed into the cloth, knuckles up, thumb pressed against the index knuckle;
  // the cue rides in the groove between them.
  open: [
    ...finger(J.index, 0.05, 0.45, 0.55, 0.25, -0.12),
    ...finger(J.middle, 0.04, 0.5, 0.6, 0.25, 0.02),
    ...finger(J.ring, 0.06, 0.5, 0.6, 0.25, 0.14),
    ...finger(J.pinky, 0.1, 0.45, 0.55, 0.25, 0.3),
    [J.thumb, -0.5, -0.7, 0.8], [J.thumb + 1, 0], [J.thumb + 2, 0.05],
  ],
  // Closed bridge: the index finger loops over the cue and meets the thumb; the other three fingers spread flat.
  closed: [
    ...finger(J.index, 0.05, 0.25, 1.65, 1.0, -0.1),
    ...finger(J.middle, 0.04, 0.35, 0.35, 0.15, 0.04),
    ...finger(J.ring, 0.06, 0.35, 0.35, 0.15, 0.16),
    ...finger(J.pinky, 0.1, 0.35, 0.3, 0.15, 0.32),
    [J.thumb, -0.4, -1.2, 0.6], [J.thumb + 1, 0.05], [J.thumb + 2, 0.1],
  ],
  // Rail bridge: flat on the rail, the cue slides between the index finger and the tucked thumb.
  rail: [
    ...finger(J.index, 0.03, 0.15, 0.3, 0.15, -0.1),
    ...finger(J.middle, 0.03, 0.2, 0.3, 0.15, 0.03),
    ...finger(J.ring, 0.04, 0.2, 0.3, 0.15, 0.14),
    ...finger(J.pinky, 0.06, 0.2, 0.3, 0.15, 0.28),
    [J.thumb, -0.5, -1.0, -0.2], [J.thumb + 1, 0], [J.thumb + 2, 0.05],
  ],
  // Loose cradle grip on the butt: thumb and first two fingers do the holding, ring and pinky barely close.
  grip: [
    ...finger(J.index, 0.05, 0.55, 1.0, 0.45, -0.05),
    ...finger(J.middle, 0.05, 0.6, 1.05, 0.45, 0),
    ...finger(J.ring, 0.08, 0.65, 1.05, 0.45, 0.06),
    ...finger(J.pinky, 0.12, 0.7, 1.0, 0.45, 0.14),
    [J.thumb, -0.1, -0.9, -1.4], [J.thumb + 1, 0.1], [J.thumb + 2, 0.15],
  ],
};

const UP = new THREE.Vector3(0, 1, 0);
const CUE_R = (t) => 0.0064 + (0.0146 - 0.0064) * Math.min(1, t / 1.47); // cue radius t metres behind the tip
const GRIP = 1.1; // grip hand: metres behind the tip

// The widest opening in the skin around a line: of the vertices within `slab` of point c along d, find the point of the
// cross-section plane furthest from all of them, up to `cap` (past that, the one nearest the start wins, so the search
// can't wander off into open air). Coarse-to-fine grid around the start point. Returns {p, r}.
function hole(W, c, d, slab, start, span, cap) {
  const u = new THREE.Vector3(), v = new THREE.Vector3();
  u.crossVectors(d, Math.abs(d.y) < 0.9 ? UP : new THREE.Vector3(1, 0, 0)).normalize(); v.crossVectors(d, u);
  const pts = [];
  for (let i = 0; i < W.length; i += 3) {
    const x = W[i] - c.x, y = W[i + 1] - c.y, z = W[i + 2] - c.z;
    if (Math.abs(x * d.x + y * d.y + z * d.z) > slab) continue;
    pts.push(x * u.x + y * u.y + z * u.z, x * v.x + y * v.y + z * v.z);
  }
  const s0 = start.clone().sub(c);
  const su = s0.dot(u), sv = s0.dot(v);
  let bu = su, bv = sv, best = -Infinity, br = 0, step = span / 4;
  for (let lvl = 0; lvl < 5; lvl++, step /= 3) {
    const cu = bu, cv = bv;
    for (let a = -4; a <= 4; a++) for (let b = -4; b <= 4; b++) {
      const pu = cu + a * step, pv = cv + b * step;
      let r = cap;
      for (let i = 0; i < pts.length; i += 2) r = Math.min(r, Math.hypot(pts[i] - pu, pts[i + 1] - pv));
      const score = r - 0.05 * Math.hypot(pu - su, pv - sv);
      if (score > best) { best = score; br = r; bu = pu; bv = pv; }
    }
  }
  return { p: c.clone().addScaledVector(u, bu).addScaledVector(v, bv), r: br };
}

export function createHands() {
  const bridge = new Hand(), grip = new Hand();
  const group = new THREE.Group();
  group.add(bridge.root, grip.root);
  let kind = null, gripHole = null;
  grip.setPose(POSES.grip);

  // Lay the bridge hand on the surface (cloth or rail top) with the cue resting in its groove (open / rail: the V on
  // top of the hand; closed: inside the index-finger loop) `dist` behind the tip. The hand pivots on its fingertips: the
  // heel rises until the groove meets the cue, so a raised butt gets a taller bridge, up to standing on the fingertips.
  // Everything is measured on the skinned vertices, so the cue sits on skin rather than through it.
  // The solve only depends on the cue's height, elevation and the bridge distance, not on the aim direction or where the
  // cue ball is, so it runs in a canonical frame (aiming along +x from the origin) and is cached; each frame just turns
  // and moves the cached hand into place. Dragging the aim costs a matrix multiply.
  const cache = new Map();
  function placeBridge({ contact, dx, dz, elev }, k, dist, surfaceY) {
    const key = [k, Math.round(contact.y * 5000), Math.round(elev * 500), Math.round(dist * 500), surfaceY].join();
    let M = cache.get(key);
    if (!M) {
      if (cache.size > 96) cache.clear();
      solveBridge({ contact: new THREE.Vector3(0, contact.y, 0), dx: 1, dz: 0, elev }, k, dist, surfaceY);
      M = bridge.root.matrix.clone();
      cache.set(key, M);
    }
    bridge.root.matrix.makeRotationY(Math.atan2(-dz, dx)).setPosition(contact.x, 0, contact.z).multiply(M);
    bridge.root.matrixWorldNeedsUpdate = true;
  }
  function solveBridge({ contact, dx, dz, elev }, k, dist, surfaceY) {
    if (k !== kind) { bridge.setPose(POSES[k]); kind = k; }
    const spec = BRIDGE_SPEC[k];
    const a = new THREE.Vector3(dx, 0, dz), r = new THREE.Vector3(-dz, 0, dx);
    const tanE = Math.tan(elev);
    if (tanE > 1e-3) dist = Math.min(dist, Math.max(0.07, (surfaceY + spec.hMax - contact.y) / tanE));
    const d = new THREE.Vector3(-dx * Math.cos(elev), Math.sin(elev), -dz * Math.cos(elev)); // tip → butt
    const s = dist / Math.max(0.05, Math.cos(elev)), cr = CUE_R(s) + 0.0008;
    const cueAt = contact.clone().addScaledVector(d, s); // cue axis above the bridge
    const Fh = a.clone().multiplyScalar(Math.cos(spec.yaw)).addScaledVector(r, -Math.sin(spec.yaw));
    const side = new THREE.Vector3().crossVectors(Fh, UP);
    const G = new THREE.Vector3(), off = new THREE.Vector3();
    let feet = 0;
    // place at pitch p, groove on the cue line; returns how far the cue sits above where it would rest (≥0: hand too low)
    const at = (p) => {
      const F = Fh.clone().multiplyScalar(Math.cos(p)).addScaledVector(UP, -Math.sin(p));
      const P = new THREE.Vector3().crossVectors(side, F).negate().applyAxisAngle(F, spec.roll);
      bridge.setFrame(P, F, new THREE.Vector3());
      spec.groove(bridge, G);
      const W = bridge.worldVerts();
      feet = Infinity;
      for (let i = 1; i < W.length; i += 3) feet = Math.min(feet, W[i]);
      let gap;
      if (spec.loop) {
        // closed: centre the loop's opening on the cue axis (the loop is what holds the cue)
        // the loop's opening, found once in hand space (it barely moves with the pitch)
        if (!spec.hole) spec.hole = hole(W, G, d, 0.012, G, 0.025, cr + 0.002).p.applyMatrix4(bridge.root.matrix.clone().invert());
        const h = spec.hole.clone().applyMatrix4(bridge.root.matrix);
        off.set(cueAt.x - h.x, cueAt.y - h.y, cueAt.z - h.z);
        gap = off.y - (surfaceY - feet);
      } else {
        // V: slide the groove under the cue line, then find the height at which the skin just touches the cue
        off.set(cueAt.x - G.x, 0, cueAt.z - G.z);
        let dy = Infinity;
        for (let i = 0; i < W.length; i += 3) {
          const x = W[i] + off.x - contact.x, z = W[i + 2] + off.z - contact.z;
          const along = -(x * dx + z * dz), lat = x * r.x + z * r.z; // horizontal distance behind the contact / to the side
          if (Math.abs(lat) >= cr || along < 0) continue;
          const axisY = contact.y + along * tanE, need = axisY - Math.sqrt(cr * cr - lat * lat) / Math.cos(elev);
          dy = Math.min(dy, need - W[i + 1]);
        }
        off.y = dy;
        gap = dy - (surfaceY - feet);
      }
      return gap;
    };
    let p0 = spec.pitch[0], p1 = spec.pitch[1];
    const g0 = at(p0), g1 = at(p1);
    let p;
    if (g0 <= 0) p = p0; else if (g1 >= 0) p = p1;
    else { for (let i = 0; i < 12; i++) { const m = (p0 + p1) / 2; if (at(m) > 0) p0 = m; else p1 = m; } p = (p0 + p1) / 2; }
    at(p);
    // floating hands: when the cue is out of reach the hand hovers under it; when the cue is lower than the flattest
    // bridge allows, the hand sinks a few mm into the cloth (out of sight) rather than let the cue pass through it
    const y = Math.max(off.y, surfaceY - feet - 0.006);
    bridge.root.matrix.premultiply(new THREE.Matrix4().makeTranslation(off.x, y, off.z));
    bridge.root.matrixWorldNeedsUpdate = true;
  }

  function placeGrip(tipPos, back) {
    const T = back.clone().negate();
    const F = UP.clone().addScaledVector(back, -UP.dot(back)).normalize().negate(); // fingers hang down
    const P = new THREE.Vector3().crossVectors(T, F);
    grip.setFrame(P, F, new THREE.Vector3(), T);
    if (!gripHole) {
      // the fist's opening, found once in hand space (the cue always runs along the same hand axis)
      const W = grip.worldVerts(), C = new THREE.Vector3();
      for (const j of [J.index + 2, J.middle + 2, J.index + 3, J.middle + 3]) C.add(grip.joint(j, _v));
      C.multiplyScalar(0.25);
      const h = hole(W, C, back, 0.02, C, 0.04, CUE_R(GRIP) + 0.001);
      gripHole = h.p.applyMatrix4(grip.root.matrix.clone().invert());
    }
    const C = gripHole.clone().applyMatrix4(grip.root.matrix);
    const Q = tipPos.clone().addScaledVector(back, GRIP);
    grip.root.matrix.premultiply(new THREE.Matrix4().makeTranslation(Q.x - C.x, Q.y - C.y, Q.z - C.z));
    grip.root.matrixWorldNeedsUpdate = true;
  }

  return { group, bridge, grip, placeBridge, placeGrip };
}

const mid = (h, i, j, out) => out.copy(h.joint(i, _v)).add(h.joint(j)).multiplyScalar(0.5);
// Per bridge: groove (where the cue goes, roughly), the hand's yaw away from the cue line, roll (thumb side up), pitch
// range, the tallest groove it can make (hMax), and whether the cue goes through a loop (closed) or rests in a V.
const BRIDGE_SPEC = {
  open: { groove: (h, out) => mid(h, J.thumb + 2, J.index + 1, out), yaw: 0.45, roll: 0.25, pitch: [0, 1.1], hMax: 0.085 },
  closed: { groove: (h, out) => mid(h, J.index + 2, J.thumb + 3, out), yaw: 0.5, roll: 0.15, pitch: [-0.1, 0.9], hMax: 0.07, loop: true },
  rail: { groove: (h, out) => mid(h, J.thumb + 2, J.index + 1, out), yaw: 0.3, roll: 0.15, pitch: [-0.15, 1.0], hMax: 0.06 },
};
