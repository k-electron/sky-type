import * as THREE from 'three';
import { RANGE, FINGER_COLORS, muzzle, worldPerPx } from '../layout.js';

// Lasers and break-ups. Everything is pooled and moved on the GPU: a spawn writes one
// instance into a ring buffer, and the shaders work out the rest from its age.
// The camera sits at the origin and never moves, so world space is view space.

const BEAMS = 16, BURSTS = 48, SPARKS = 1400, SHARDS = 420;
const HUES = Object.values(FINGER_COLORS);

// Screen-space line from a to b, `wide` world units across at each end.
const LINE = /* glsl */ `
vec4 line(vec3 a, vec3 b, float along, float side, float wa, float wb) {
  vec4 ca = projectionMatrix * vec4(a, 1.), cb = projectionMatrix * vec4(b, 1.);
  float aspect = projectionMatrix[1][1] / projectionMatrix[0][0];
  vec2 d = (cb.xy / cb.w - ca.xy / ca.w) * vec2(aspect, 1.);
  d = length(d) > 1e-5 ? normalize(d) : vec2(0., 1.);
  vec4 c = mix(ca, cb, along);
  float w = mix(wa, wb, along);
  c.xy += vec2(-d.y / aspect, d.x) * side * w * projectionMatrix[1][1];
  return c;
}`;

const beamVert = /* glsl */ `
attribute vec3 aA, aB; attribute vec4 aHue; attribute vec4 aLife; // hue.a kind, life: born, length, width, seed
uniform float uNow; uniform vec4 uShip; varying vec2 vUv; varying vec4 vHue; varying float vAge; varying float vSeed; varying vec3 vClip; varying vec4 vShip;
${LINE}
void main() {
  vAge = (uNow - aLife.x) / aLife.y; vHue = aHue; vSeed = aLife.w;
  vUv = vec2(position.x * 2., position.y + .5);
  if (vAge < 0. || vAge >= 1.) { gl_Position = vec4(2., 2., 2., 1.); return; }
  float swell = aHue.a < .5 ? 1. - .5 * vAge * vAge : 1.;
  float tip = aHue.a > .5 && aB.z < -20. ? 4. : 1.; // the stray half still reads in the distance
  gl_Position = line(aA, aB, vUv.y, vUv.x, aLife.z * .34 * swell, aLife.z * swell * tip);
  vec4 lo = projectionMatrix * vec4(uShip.xy - uShip.zw, RANGE, 1.), hi = projectionMatrix * vec4(uShip.xy + uShip.zw, RANGE, 1.);
  vClip = gl_Position.xyw; vShip = vec4(lo.xy / lo.w, hi.xy / hi.w);
}`.replaceAll('RANGE', (-RANGE).toFixed(1));
const beamFrag = /* glsl */ `
uniform float uNow; varying vec2 vUv; varying vec4 vHue; varying float vAge; varying float vSeed; varying vec3 vClip; varying vec4 vShip;
float hash(float n) { return fract(sin(n * 127.1 + vSeed * 311.7) * 43758.5453); }
float fall(float a, float b, float x) { return 1. - smoothstep(a, b, x); } // 1 to 0; smoothstep itself needs a < b
void main() {
  float x = abs(vUv.x), y = vUv.y;
  vec3 col;
  if (vHue.a < .5) { // hit: instant, solid, white-hot
    float ripple = .86 + .14 * sin(y * 46. - uNow * 160. + vSeed * 9.);
    float core = fall(.06, .24, x);
    float body = exp(-x * x * 9.) * ripple;
    float fade = 1. - vAge * vAge;
    col = (vHue.rgb * body * 1.25 + vec3(1.) * core * .6) * fade * fall(.86, 1., x);
  } else { // dud: a ragged red discharge that rips past the empty key, then crumbles from the gun outwards
    float cell = floor(y * 13.);
    float bent = abs(vUv.x + .42 * sin(y * 31. + vSeed * 9. - vAge * 6.) * sin(y * 73. + vAge * 9.));
    float there = step(y, vAge * 6.) * step((vAge - .35) * 1.55, y + .3 * (hash(cell) - .5));
    float flick = .7 + .3 * step(.4, hash(cell + floor(vAge * 14.) * 3.));
    col = (vec3(2.6, .10, .12) * exp(-bent * bent * 11.) + vec3(.9, .34, .26) * fall(.04, .2, bent)) * fall(.8, 1., x) * there * flick * (1. - .5 * vAge);
    // it passes behind the ship still waiting, so a miss never looks like a hit
    vec2 p = vClip.xy / vClip.z, size = vShip.zw - vShip.xy, in2 = min(p - vShip.xy, vShip.zw - p) / size;
    col *= 1. - smoothstep(-.06, .04, min(in2.x, in2.y));
  }
  gl_FragColor = vec4(col, 1.);
}`;

// Key-shaped flash and shock ring. kind 0: hit, 1: dud puff, 2: finale ring.
const burstVert = /* glsl */ `
attribute vec3 aA; attribute vec4 aSize; attribute vec4 aHue; attribute vec2 aLife;
uniform float uNow; varying vec2 vP; varying vec4 vSize; varying vec4 vHue; varying float vAge;
void main() {
  vAge = (uNow - aLife.x) / aLife.y; vHue = aHue; vSize = aSize;
  if (vAge < 0. || vAge >= 1.) { gl_Position = vec4(2., 2., 2., 1.); return; }
  vP = position.xy * 2. * (aSize.xy * .5 + aSize.z * 1.3);
  gl_Position = projectionMatrix * vec4(aA + vec3(vP, 0.), 1.);
}`;
const burstFrag = /* glsl */ `
varying vec2 vP; varying vec4 vSize; varying vec4 vHue; varying float vAge;
float box(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.)) + min(max(q.x, q.y), 0.) - r; }
float sq(float x) { return x * x; } // pow() of a negative base is undefined
void main() {
  float left = clamp(1. - vAge, 0., 1.); // MSAA extrapolates varyings: never pow() a negative
  float out1 = 1. - left * left * left;
  float grow = vSize.z * out1;
  vec3 col = vec3(0.);
  float unit = vSize.y;
  if (vHue.a < .5) {
    float d = box(vP, vSize.xy * .5 + grow, unit * .1 + grow * .8);
    float ring = exp(-sq(d / (unit * .055))) * pow(left, 1.6);
    float flash = pow(max(0., 1. - vAge * 3.6), 2.) * smoothstep(unit * .12, -unit * .45, box(vP, vSize.xy * .5, unit * .1));
    col = vHue.rgb * ring * .8 + mix(vHue.rgb, vec3(1.), .55) * flash * vSize.w;
  } else if (vHue.a < 1.5) {
    float d = length(vP) - (unit * .16 + grow);
    float broken = step(0., sin(atan(vP.y, vP.x) * 7. + 2.));
    col = vHue.rgb * exp(-sq(d / (unit * .035))) * broken * (1. - vAge) * .55;
  } else {
    float d = length(vP) - grow;
    col = vHue.rgb * exp(-sq(d / (unit * (.05 + .12 * vAge)))) * pow(left, 1.8) * 1.4;
  }
  gl_FragColor = vec4(col, 1.);
}`;

const sparkVert = /* glsl */ `
attribute vec3 aA, aV; attribute vec4 aHue; attribute vec4 aLife; // born, length, width, drag
uniform float uNow; varying vec3 vCol; varying vec2 vUv;
${LINE}
vec3 at(float s) { return aA + aV * (1. - exp(-aLife.w * s)) / aLife.w + vec3(0., -2.2 * s * s, 0.); }
void main() {
  float s = uNow - aLife.x, k = s / aLife.y;
  if (k < 0. || k >= 1.) { gl_Position = vec4(2., 2., 2., 1.); return; }
  vUv = vec2(position.x * 2., position.y + .5);
  vCol = mix(aHue.rgb, vec3(1.), aHue.a * (1. - k)) * (1. - k * k) * 1.7;
  gl_Position = line(at(max(0., s - (aLife.y > .45 ? .075 : .028))), at(s), vUv.y, vUv.x, aLife.z * .3, aLife.z * (1. - .6 * k));
}`;
const sparkFrag = /* glsl */ `
varying vec3 vCol; varying vec2 vUv;
void main() { gl_FragColor = vec4(vCol * max(0., 1. - vUv.x * vUv.x) * (.25 + .75 * vUv.y), 1.); }`;

const shardVert = /* glsl */ `
attribute vec3 aA, aV; attribute vec4 aHue; attribute vec4 aLife; attribute vec4 aSpin; // spin axis, rate
uniform float uNow; varying vec3 vN; varying vec3 vHue; varying float vK; varying vec3 vL;
vec3 turn(vec3 p, vec3 a, float r) { return mix(dot(a, p) * a, p, cos(r)) + cross(a, p) * sin(r); }
void main() {
  float s = uNow - aLife.x; vK = s / aLife.y;
  if (vK < 0. || vK >= 1.) { gl_Position = vec4(2., 2., 2., 1.); return; }
  float r = aSpin.w * s + aLife.w * 6.28;
  vL = position; vHue = aHue.rgb;
  vN = turn(normal, aSpin.xyz, r);
  vec3 p = turn(position * vec3(1., .75, .22), aSpin.xyz, r) * aLife.z * (1. - vK * vK);
  vec3 c = aA + aV * (1. - exp(-5. * s)) / 5. + vec3(0., -3. * s * s, 0.);
  gl_Position = projectionMatrix * vec4(c + p, 1.);
}`;
const shardFrag = /* glsl */ `
varying vec3 vN; varying vec3 vHue; varying float vK; varying vec3 vL;
void main() {
  float lit = .35 + .65 * abs(normalize(vN).y);
  float edge = smoothstep(.34, .5, max(abs(vL.x), abs(vL.y)));
  gl_FragColor = vec4(vec3(.07, .08, .13) * lit + vHue * edge * 1.5 * (1. - vK) + vHue * .25 * (1. - vK), 1.);
}`;

/** Ring buffer of instances. `spec` is attribute name -> size. */
class Pool {
  constructor(scene, base, count, spec, material, order) {
    this.count = count;
    this.next = 0;
    this.first = Infinity;
    this.wrote = 0;
    this.geo = new THREE.InstancedBufferGeometry();
    this.geo.index = base.index;
    for (const k in base.attributes) this.geo.setAttribute(k, base.attributes[k]);
    this.geo.instanceCount = count;
    this.a = {};
    this.list = [];
    for (const [name, size] of Object.entries(spec)) {
      const at = new THREE.InstancedBufferAttribute(new Float32Array(count * size), size);
      at.setUsage(THREE.DynamicDrawUsage);
      if (name === 'aLife') for (let i = 0; i < count; i++) at.array[i * size] = -1e3; // long dead
      if (name === 'aLife') for (let i = 0; i < count; i++) at.array[i * size + 1] = 1;
      this.geo.setAttribute(name, at);
      this.a[name] = at;
      this.list.push(at);
    }
    this.mesh = new THREE.Mesh(this.geo, material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = order;
    this.until = 0;
    scene.add(this.mesh);
  }

  take(diesAt) {
    const i = this.next;
    this.next = (i + 1) % this.count;
    this.wrote++;
    this.until = Math.max(this.until, diesAt);
    return i;
  }

  flush(now) {
    this.mesh.visible = now < this.until;
    if (!this.wrote) return;
    const n = Math.min(this.wrote, this.count);
    const start = (this.next - n + this.count) % this.count;
    for (const at of this.list) {
      at.clearUpdateRanges();
      const head = Math.min(n, this.count - start);
      at.addUpdateRange(start * at.itemSize, head * at.itemSize);
      if (head < n) at.addUpdateRange(0, (n - head) * at.itemSize);
      at.needsUpdate = true;
    }
    this.wrote = 0;
  }
}

export function createWeapons({ scene, layout: first }) {
  let layout = first, now = 0, calm = false;
  const uNow = { value: 0 };
  const uShip = { value: new THREE.Vector4(0, -99, 1, 1) }; // the ship a stray shot must pass behind: centre, half size
  const mat = (vertexShader, fragmentShader, extra) => new THREE.ShaderMaterial({ vertexShader, fragmentShader, uniforms: { uNow }, transparent: true,
    depthWrite: false, depthTest: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, ...extra });
  const quad = new THREE.PlaneGeometry(1, 1);
  const chip = new THREE.BoxGeometry(1, 1, 1);

  const shards = new Pool(scene, chip, SHARDS, { aA: 3, aV: 3, aHue: 4, aLife: 4, aSpin: 4 },
    mat(shardVert, shardFrag, { blending: THREE.NormalBlending, depthTest: true, depthWrite: true }), 14);
  const bursts = new Pool(scene, quad, BURSTS, { aA: 3, aSize: 4, aHue: 4, aLife: 2 }, mat(burstVert, burstFrag), 15);
  const sparks = new Pool(scene, quad, SPARKS, { aA: 3, aV: 3, aHue: 4, aLife: 4 }, mat(sparkVert, sparkFrag), 16);
  const beams = new Pool(scene, quad, BEAMS, { aA: 3, aB: 3, aHue: 4, aLife: 4 }, mat(beamVert, beamFrag, { uniforms: { uNow, uShip } }), 17);

  const c = new THREE.Color();
  const DEAD = new THREE.Color(0.75, 0.13, 0.11);
  const rnd = (a = 1, b = -a) => b + Math.random() * (a - b);

  function beam(from, x, y, z, hue, kind, wide, life, delay = 0) {
    const i = beams.take(now + life + delay);
    beams.a.aA.setXYZ(i, from.x, from.y, from.z);
    beams.a.aB.setXYZ(i, x, y, z);
    beams.a.aHue.setXYZW(i, hue.r, hue.g, hue.b, kind);
    beams.a.aLife.setXYZW(i, now + delay, life, wide, Math.random());
  }
  function burst(x, y, z, w, h, grow, flash, hue, kind, life) {
    const i = bursts.take(now + life);
    bursts.a.aA.setXYZ(i, x, y, z);
    bursts.a.aSize.setXYZW(i, w, h, grow, flash);
    bursts.a.aHue.setXYZW(i, hue.r, hue.g, hue.b, kind);
    bursts.a.aLife.setXY(i, now, life);
  }
  function spark(x, y, z, vx, vy, vz, hue, white, life, wide, drag = 6) {
    const i = sparks.take(now + life);
    sparks.a.aA.setXYZ(i, x, y, z);
    sparks.a.aV.setXYZ(i, vx, vy, vz);
    sparks.a.aHue.setXYZW(i, hue.r, hue.g, hue.b, white);
    sparks.a.aLife.setXYZW(i, now, life, wide, drag);
  }
  function shard(x, y, z, vx, vy, vz, hue, life, size) {
    const i = shards.take(now + life);
    const ax = rnd(), ay = rnd(), az = rnd(), l = Math.hypot(ax, ay, az) || 1;
    shards.a.aA.setXYZ(i, x, y, z);
    shards.a.aV.setXYZ(i, vx, vy, vz);
    shards.a.aHue.setXYZW(i, hue.r, hue.g, hue.b, 1);
    shards.a.aLife.setXYZW(i, now, life, size, Math.random());
    shards.a.aSpin.setXYZW(i, ax / l, ay / l, az / l, rnd(22));
  }

  // finale: a fixed chain, stepped from update so it needs no timers
  let chain = -1, chainT = 0;
  const CHAIN = 13;
  function finaleBlast(n) {
    const last = n === CHAIN - 1;
    const z = last ? -30 : -rnd(44, 28);
    const halfH = worldPerPx(layout, -z) * layout.height * 0.5;
    const halfW = (halfH * layout.width) / layout.height;
    const x = last ? 0 : ((n % 2 ? 1 : -1) * rnd(0.6, 0.16)) * halfW;
    const up = worldPerPx(layout, -z) * layout.vanish.y; // sky above the vanishing point
    const y = last ? up * 0.42 : rnd(0.78, 0.2) * up;
    const size = halfH * (last ? 0.5 : rnd(0.26, 0.15)) * (calm ? 0.7 : 1);
    c.setHex(HUES[n % HUES.length]);
    burst(x, y, z, 0, size * 0.5, size * 1.5, 0, c, 2, last ? 1.1 : 0.8);
    if (last) { c.setHex(HUES[3]); burst(x, y, z, 0, size * 0.5, size * 2.2, 0, c, 2, 1.4); }
    const count = (last ? 90 : 46) * (calm ? 0.4 : 1);
    for (let k = 0; k < count; k++) {
      if (last) c.setHex(HUES[k % HUES.length]);
      const a = Math.random() * Math.PI * 2, v = size * rnd(5.5, 1.5);
      const r = size * (last ? 0.5 : 0.15); // start off-centre so the sparks never pile into one white disc
      spark(x + Math.cos(a) * r, y + Math.sin(a) * r, z, Math.cos(a) * v, Math.sin(a) * v, rnd(size * 2), c, 0.2, rnd(1.1, 0.5), size * 0.035, 2.6);
    }
  }

  return {
    hit({ x, y, w, h, color, hand, heat = 0, endsWord }) {
      const z = -RANGE;
      c.setHex(color);
      const wide = h * (0.34 + 0.12 * heat) * (endsWord ? 1.25 : 1);
      beam(muzzle(layout, hand), x, y, z, c, 0, wide, 0.11);

      const ease = calm ? 0.55 : 1;
      const life = 0.34;
      burst(x, y, z, w, h, h * (0.34 + 0.2 * heat) * ease, calm ? 0.05 : 0.1, c, 0, 0.26);
      const across = w / h;
      const pieces = Math.round((across > 3 ? 12 : 4 + 3 * heat) * (calm ? 0.5 : 1)); // splinters: the ship's own parts are thrown by the fleet
      for (let k = 0; k < pieces; k++) {
        const ox = rnd(0.42), oy = rnd(0.42);
        shard(x + ox * w, y + oy * h, z + rnd(0.3) * h, (ox * (across > 3 ? 7 : 11) + rnd(2)) * h * ease, (oy * 11 + rnd(2) + 1) * h * ease, rnd(5, 0) * h * ease,
          c, rnd(life, 0.2), h * rnd(0.15, 0.07));
      }
      const count = Math.round((across > 3 ? 54 : 16 + 20 * heat) * (calm ? 0.5 : 1));
      for (let k = 0; k < count; k++) {
        const a = Math.random() * Math.PI * 2, v = h * rnd(17, 5) * ease;
        spark(x + rnd(0.4) * w, y + rnd(0.3) * h, z, Math.cos(a) * v, Math.sin(a) * v, rnd(4) * h, c, 0.8, rnd(life, 0.16), h * 0.032);
      }
      // a few burning bits arc further out, trailing, thrown on by the shot
      const from = muzzle(layout, hand), away = Math.hypot(x - from.x, y - from.y) || 1;
      const bits = Math.round((across > 3 ? 14 : 5 + 5 * heat) * (calm ? 0.4 : 1));
      for (let k = 0; k < bits; k++) {
        const a = Math.random() * Math.PI * 2, v = h * rnd(11, 5) * ease;
        spark(x + rnd(0.4) * w, y + rnd(0.25) * h, z, Math.cos(a) * v + ((x - from.x) / away) * h * 5, Math.sin(a) * v + ((y - from.y) / away) * h * 5 + h * 2, -rnd(8, 1) * h, c, 0.55, rnd(0.75, 0.46), h * 0.045, 3.4);
      }
    },

    /** ship: where the ship in shoot range is, as from keyInWorld, or null while none is. */
    dud({ x, y, h, hand, ship }) {
      ship ? uShip.value.set(ship.x, ship.y, ship.w / 2, ship.h / 2) : uShip.value.set(0, -99, 1, 1);
      // Two pieces: gun to the empty key, then on down that key's own lane, dying as it goes.
      const z = -RANGE;
      beam(muzzle(layout, hand), x, y, z, DEAD, 1, h * 0.34, 0.34);
      beam({ x, y, z }, x, y, z * 9, DEAD, 1, h * 0.34, 0.4, 0.04);
      burst(x, y, z, h, h, h * 0.18, 0, DEAD, 1, 0.3);
      c.setRGB(0.32, 0.3, 0.36);
      for (let k = 0; k < (calm ? 4 : 9); k++) spark(x + rnd(0.1) * h, y + rnd(0.1) * h, z, rnd(2.4) * h, rnd(2.4, -1) * h, -rnd(26, 6), k % 3 ? c : DEAD, 0, rnd(0.5, 0.25), h * 0.028, 3);
    },

    finale() { chain = 0; chainT = 0; },

    update(dt, t, s) {
      calm = !!s?.calm;
      now += dt;
      uNow.value = now;
      if (chain >= 0) {
        chainT += dt;
        while (chain < CHAIN && chainT >= (chain / (CHAIN - 1)) ** 0.85 * 1.35) finaleBlast(chain++);
        if (chain === CHAIN) chain = -1;
      }
      beams.flush(now); bursts.flush(now); sparks.flush(now); shards.flush(now);
    },
    resize(next) { layout = next; },
  };
}
