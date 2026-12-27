import * as THREE from 'three';
import { RANGE, SPACING } from '../layout.ts';
import { buildHulls, type HullShapes } from './fx-hulls.ts';
import type { FrameState, KeyBox, ShaderOf, Ship, Stage } from './types.ts';

const POOL = 12; // convoy shows 8; the rest covers same-frame turnover
const FARTHEST = 7;
const WRECKS = 10;

type Value<T = number> = THREE.IUniform<T>;

/** A material's uniforms before it is cloned and filled: an object may still be null. */
type Template<U extends Record<string, THREE.IUniform>> = {
  [K in keyof U]: Value<U[K]['value'] extends object ? U[K]['value'] | null : U[K]['value']>;
};

type HullUniforms = {
  uFlare: Value;
  uLegend: Value;
  uHue: Value<THREE.Color>;
  uFar: Value;
  uFade: Value;
  uGhost: Value;
  uDock: Value;
  uTime: Value;
  uSeed: Value;
  uSize: Value<THREE.Vector2>;
  uTurn: Value<THREE.Vector3>;
};

/** The ship coming in, shared by every wreck, for them to clear. */
type NextUniforms = { uNext: Value<THREE.Vector4>; uNear: Value };

type WreckUniforms = Omit<HullUniforms, 'uTurn'> &
  NextUniforms & {
    uTurn: Value<THREE.Vector3 | null>; // a living ship's pose: a wreck never makes its own
    uAt: Value<THREE.Vector3>;
    uPush: Value<THREE.Vector3>;
    uAge: Value;
    uLife: Value;
    uForce: Value;
    uSpread: Value;
  };

type LaneUniforms = {
  uHue: Value<THREE.Color>;
  uAt: Value<THREE.Vector2>;
  uNear: Value;
  uLong: Value;
  uWide: Value;
  uPower: Value;
  uTime: Value;
  uTrail: Value;
};

type Ribbon = THREE.Mesh<THREE.PlaneGeometry, ShaderOf<LaneUniforms>>;
/** A mesh wearing a hull, whole or in pieces. */
type HullMesh<U extends Record<string, THREE.IUniform>> = THREE.Mesh<
  HullShapes['whole'],
  ShaderOf<U>
>;

/** A living ship on screen, or a spare one waiting. */
interface Slot {
  /** The ship's place in the text, or -1 while spare. */
  i: number;
  mesh: HullMesh<HullUniforms>;
  u: HullUniforms;
  trail: Ribbon;
  seen: boolean;
  dock: number;
  flare: number;
  /** The colour its hull was last dyed: unset until claimed, then null until it is dyed. */
  shown?: number | null;
}

interface Wreck {
  mesh: HullMesh<WreckUniforms>;
  u: WreckUniforms;
  /** Seconds since the hit. */
  age: number;
  /** The finger colour of the ship it was: unset until a hit, and only a hit wreck is drawn. */
  color?: number;
}

/** A hit on the ship filling a key. */
interface Shatter extends KeyBox {
  i: number;
  code: string;
  color: number;
  from: { x: number; y: number };
  heat?: number;
  rhythm?: number;
}

const hullVert = /* glsl */ `
attribute float aMat;
varying vec3 vN; varying vec3 vP; varying vec3 vW; varying float vM;
uniform vec2 uSize; uniform vec3 uTurn;
void main() {
  vM = aMat;
  vP = vec3(position.xy * uSize / uSize.y, position.z);
  // scale and shear live in the matrix, so light the ship with its own rotation only
  vec3 n = normalize(vec3(normal.xy * uSize.y / uSize, normal.z));
  float c = cos(uTurn.z), s = sin(uTurn.z);
  n.xy = mat2(c, s, -s, c) * n.xy;
  n = normalize(n + vec3(uTurn.y, -uTurn.x, 0.) * n.z);
  vN = n;
  vec4 w = modelMatrix * vec4(position, 1.);
  vW = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

// The same ship coming apart. Lengths are in key heights until the very end; uAge is in seconds.
const wreckVert = /* glsl */ `
attribute float aMat; attribute vec3 aPivot; attribute vec4 aBit;
varying vec3 vN; varying vec3 vP; varying vec3 vW; varying float vM; varying float vHeat; varying float vCut; varying float vLeft;
uniform vec2 uSize; uniform vec3 uAt, uPush; uniform float uAge, uLife, uSeed, uForce, uSpread;
vec3 turn(vec3 p, vec3 a, float r) { return mix(dot(a, p) * a, p, cos(r)) + cross(a, p) * sin(r); }
void main() {
  vM = aMat; vP = position; vCut = aBit.w;
  vec3 r = fract(aBit.xyz + uSeed * vec3(7.1, 3.7, 5.3)); // no two ships break the same way
  float s = max(0., uAge - .03 - abs(aPivot.x) * uSpread), k = clamp(s / (uLife * (.72 + .28 * r.x)), 0., 1.);
  float gone = (1. - exp(-4.5 * s)) / 4.5; // thrown hard, then it drags
  float a = r.y * 6.283;
  vec2 loose = vec2(cos(a), sin(a));
  vec2 out2 = aPivot.xy / max(length(aPivot.xy), .3);
  // out from the middle, on with the shot that did it, and always back from the next ship's key
  vec3 v = vec3(out2 * (5.5 + 4. * r.z) + loose * 2.4, 0.) + uPush * (3. + 3. * r.x);
  v.z -= 5. + 7. * r.z;
  v.y += step(.01, uSpread) * 5.; // the carrier sits at the foot of the screen, so it goes up
  vec3 axis = normalize(vec3(loose, r.x - .5));
  float spin = (r.z > .5 ? 1. : -1.) * (9. + 15. * r.x) * gone;
  float size = 1. - smoothstep(.55, 1., k);
  vec3 p = turn((position - aPivot) * size, axis, spin) + aPivot;
  vN = turn(normal, axis, spin);
  vHeat = exp(-s * 11.); vLeft = 1. - k;
  // whole, it leans along the sight line exactly as the living ship does
  p.xy -= p.z * uAt.xy / -uAt.z;
  p += v * gone * uForce + vec3(0., -5. * s * s, 0.);
  vec3 w = uAt + p * uSize.y;
  vW = w;
  gl_Position = projectionMatrix * vec4(w, 1.);
  // depth as if half as far again: the ship arriving behind it is never covered once it is close
  vec4 deep = projectionMatrix * vec4(w * 1.5, 1.);
  gl_Position.z = deep.z / deep.w * gl_Position.w;
}`;

const hullFrag = /* glsl */ `
#ifdef WRECK
varying float vHeat; varying float vCut; varying float vLeft;
uniform vec4 uNext; uniform float uNear;
#endif
uniform vec3 uHue; uniform float uFlare, uLegend, uGhost, uFar, uFade, uDock, uTime, uSeed; uniform vec2 uSize;
varying vec3 vN; varying vec3 vP; varying vec3 vW; varying float vM;
float hash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1)) + uSeed) * 43758.5453); }
float sq(float x) { return x * x; }
void main() {
  vec3 n = normalize(vN);
  vec3 v = normalize(-vW);
  // Painted in its finger's colour and lit by plain white light, so nothing shifts the hue.
  float up = n.y * .5 + .5;
  float light = .30 + .55 * up * up + .25 * max(n.z, 0.) + .9 * pow(max(dot(n, normalize(vec3(.35, .75, .55))), 0.), 3.);
  // plating
  vec2 cell = vP.xy * 7.;
  float tone = .75 + .5 * hash(floor(cell * vec2(.7, 1.)));
  vec2 g = abs(fract(cell * vec2(.7, 1.)) - .5);
  float seam = smoothstep(.44, .5, max(g.x, g.y)) * (1. - uFar);
  vec3 hull = uHue * .34 * tone * light * (1. - .6 * seam);
  float rim = pow(max(0., 1. - abs(dot(n, v))), 2.5); // MSAA extrapolates varyings: never pow() a negative
  hull += uHue * rim * .3;
  float big = step(3., uSize.x / uSize.y); // the carrier has plenty of plate already
  hull *= mix(1.5, mix(3.2, 1.15, uLegend), uDock); // docked, the plate drops back so the trim and the legend read; with no legend it lights up to say it is in range
  // a few pixels wide, the ship must still say which finger it wants
  hull += uHue * uFar * mix(.55, .3, big);

  float pulse = .5 + .5 * sin(uTime * 9.);
  float sweep = exp(-sq((fract(uTime * .9 + uSeed) * 2.4 - 1.2 - (vP.x + vP.y) * uSize.y / uSize.x) * 6.));
  float power = mix(1.35 - .35 * uFar, .95 + .22 * pulse, uDock);
  // docked, light gathers low and right so the legend in the upper left stays readable
  float quiet = mix(1., .28 + .72 * smoothstep(-.55, .35, vP.x * uSize.y / uSize.x - vP.y), uDock * uLegend);
  vec3 trim = uHue * power * quiet + vec3(1.) * sweep * uDock * .35;
  vec3 hot = mix(uHue, vec3(1.), .3 + .3 * uDock * pulse) * mix(1.15, 1.2, uDock);
  // cabin lights: small square ports along the decks
  vec2 port = vP.xy * vec2(17., 22.);
  vec2 inPort = abs(fract(port) - .5);
  float on = step(.5, hash(floor(port) + 3.)) * step(max(inPort.x, inPort.y), .28);
  vec3 win = hull + mix(uHue, vec3(1.), .25) * max(on, uFar * .5) * .8;

  vec3 col = vM < .5 ? hull : vM < 1.5 ? trim : vM < 2.5 ? hot : win;
#ifdef WRECK
  // white-hot when hit, then the plate cools to its own colour while the torn edges go on glowing
  float torn = smoothstep(.35, 1., vCut) * vLeft;
  float shade = .35 + .65 * pow(max(dot(n, normalize(vec3(.35, .75, .55))), 0.), 1.5); // tumbling, each face catches the light in turn
  col = col * (.5 + .9 * vLeft) + uHue * .5 * shade * shade * vLeft + mix(uHue, vec3(1.), .25 + .5 * vHeat) * (vHeat * mix(.85, .20, big) * (.6 + .4 * shade) + torn * .8);
  // dead metal goes darker than any living ship, sooner where there is a lot of it
  col *= mix(mix(.62, .34, big), 1., smoothstep(0., mix(.35, .55, big), vHeat));
#endif
  col += mix(uHue, vec3(1.), .5) * uFlare * (vM < .5 || vM > 2.5 ? .55 : 1.1);
  // a waiting carrier is only its light lines, so the home row stays clear behind it
  float solid = mix(1., vM < .5 || vM > 2.5 ? .07 : .30, uGhost);
#ifdef WRECK
  // wreckage gives way round the ship coming in next, so it is never lost among the pieces
  vec2 away = max(abs(vW.xy * RANGE / -vW.z - uNext.xy) - uNext.zw * .5, 0.);
  solid *= mix(1., .06 + .94 * smoothstep(.05, 1.1, length(away) / uSize.y), uNear);
#endif
  gl_FragColor = vec4(col, uFade * solid);
}`.replaceAll('RANGE', RANGE.toFixed(1));

// Ribbons lie along the line of travel, edge-on to the radius, so in perspective they
// are straight lines into the vanishing point. x,y,near,far describe the lane.
const laneVert = /* glsl */ `
uniform vec2 uAt; uniform float uNear, uLong, uWide;
varying float vD; varying float vS;
void main() {
  float d = uNear * pow(uLong, uv.y);
  vec2 side = normalize(vec2(-uAt.y, uAt.x));
  vS = uv.x * 2. - 1.;
  vD = d;
  gl_Position = projectionMatrix * vec4(uAt + side * vS * uWide, -d, 1.);
}`;
const laneFrag = /* glsl */ `
uniform vec3 uHue; uniform float uPower, uTime, uNear, uLong, uTrail;
varying float vD; varying float vS;
void main() {
  float k = clamp(log(max(vD, uNear) / uNear) / log(uLong), 0., 1.);
  float across = max(0., 1. - vS * vS);
  float run = .55 + .45 * smoothstep(.35, .65, abs(fract(log(vD) * 3. + uTime * 1.6) - .5) * 2.);
  float a = uTrail > .5 ? across * across * pow(1. - k, 2.2) : across * run * (1. - k * .75);
  gl_FragColor = vec4(uHue * a * uPower, 1.);
}`;

export function createFleet({ scene }: Stage) {
  const hulls = buildHulls();
  const root = new THREE.Group();
  root.name = 'fleet';
  scene.add(root);

  const hullMat = new THREE.ShaderMaterial({
    vertexShader: hullVert,
    fragmentShader: hullFrag,
    transparent: true,
    side: THREE.DoubleSide,
    uniforms: {
      uFlare: { value: 0 },
      uLegend: { value: 1 },
      uHue: { value: null },
      uFar: { value: 0 },
      uFade: { value: 1 },
      uGhost: { value: 0 },
      uDock: { value: 0 },
      uTime: { value: 0 },
      uSeed: { value: 0 },
      uSize: { value: null },
      uTurn: { value: null },
    } satisfies Template<HullUniforms>,
  }) as ShaderOf<Template<HullUniforms>>;
  const laneMat = new THREE.ShaderMaterial({
    vertexShader: laneVert,
    fragmentShader: laneFrag,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uHue: { value: null },
      uAt: { value: null },
      uNear: { value: RANGE },
      uLong: { value: 40 },
      uWide: { value: 0.05 },
      uPower: { value: 0 },
      uTime: { value: 0 },
      uTrail: { value: 0 },
    } satisfies Template<LaneUniforms>,
  }) as ShaderOf<Template<LaneUniforms>>;

  // enough rows that depth stays geometric along the ribbon
  const laneGeo = new THREE.PlaneGeometry(1, 1, 1, 24);
  function ribbon(order: number): Ribbon {
    const mat = laneMat.clone();
    mat.uniforms.uHue.value = new THREE.Color();
    mat.uniforms.uAt.value = new THREE.Vector2();
    const mesh = new THREE.Mesh(laneGeo, mat as ShaderOf<LaneUniforms>);
    mesh.frustumCulled = false;
    mesh.renderOrder = order;
    mesh.visible = false;
    root.add(mesh);
    return mesh;
  }

  const slots = Array.from({ length: POOL }, (): Slot => {
    const mat = hullMat.clone();
    mat.uniforms.uHue.value = new THREE.Color();
    mat.uniforms.uSize.value = new THREE.Vector2(1, 1);
    mat.uniforms.uTurn.value = new THREE.Vector3();
    const mesh = new THREE.Mesh(hulls.small[0].whole, mat as ShaderOf<HullUniforms>);
    mesh.matrixAutoUpdate = false;
    mesh.frustumCulled = false;
    mesh.renderOrder = 12;
    mesh.visible = false;
    root.add(mesh);
    return {
      i: -1,
      mesh,
      u: mat.uniforms as HullUniforms,
      trail: ribbon(11),
      seen: false,
      dock: 0,
      flare: 0,
    };
  });
  const lanes = [ribbon(10), ribbon(10)];

  const S = new THREE.Matrix4(),
    R = new THREE.Matrix4(),
    M = new THREE.Matrix4(),
    E = new THREE.Euler();
  const next: NextUniforms = {
    uNext: { value: new THREE.Vector4(0, -99, 1, 1) },
    uNear: { value: 0 },
  }; // the ship coming in, for the wrecks to clear
  // Ships that have been hit. Each kill takes the oldest wreck, so a flurry never runs out.
  const wreckMat = new THREE.ShaderMaterial({
    vertexShader: wreckVert,
    fragmentShader: hullFrag,
    defines: { WRECK: 1 },
    transparent: true,
    side: THREE.DoubleSide,
    uniforms: {
      ...THREE.UniformsUtils.clone(hullMat.uniforms),
      uAt: { value: null },
      uPush: { value: null },
      uAge: { value: 0 },
      uLife: { value: 1 },
      uForce: { value: 1 },
      uSpread: { value: 0 },
    } satisfies Template<Omit<WreckUniforms, keyof NextUniforms>>,
  }) as ShaderOf<Template<Omit<WreckUniforms, keyof NextUniforms>>>;
  const wrecks = Array.from({ length: WRECKS }, (): Wreck => {
    const mat = wreckMat.clone();
    Object.assign(mat.uniforms, next, {
      uHue: { value: new THREE.Color() },
      uSize: { value: new THREE.Vector2(1, 1) },
      uAt: { value: new THREE.Vector3() },
      uPush: { value: new THREE.Vector3() },
    } satisfies Pick<WreckUniforms, 'uHue' | 'uSize' | 'uAt' | 'uPush'>);
    const mesh = new THREE.Mesh(hulls.small[0].wreck, mat as ShaderOf<WreckUniforms>);
    mesh.frustumCulled = false;
    mesh.renderOrder = 11.5; // before the living, which are drawn over it
    mesh.visible = false;
    mesh.name = 'wreck';
    root.add(mesh);
    return {
      mesh,
      u: mat.uniforms as WreckUniforms,
      age: Infinity,
    };
  });
  let turnOf = 0,
    calmNow = false,
    legendNow = 1;

  const hullOf = (ship: Pick<Shatter, 'w' | 'h' | 'i' | 'code'>) =>
    ship.w > ship.h * 3
      ? hulls.wide
      : hulls.small[(ship.i * 7 + ship.code.charCodeAt(ship.code.length - 1)) % 3];
  // lime is three times as bright as pink at the same value; even them out so bloom treats them alike
  function dye(color: THREE.Color, hex: number) {
    color.setHex(hex);
    return color.multiplyScalar(
      THREE.MathUtils.clamp(
        (0.4 / (0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b)) ** 0.7,
        0.55,
        1.3,
      ),
    );
  }
  const seedOf = (i: number) => (i * 0.618) % 1;

  const slotOf = (i: number) => {
    for (const s of slots) if (s.i === i) return s;
    return null;
  };

  function claim(ship: Ship) {
    const s = slotOf(-1);
    if (!s) return null;
    s.i = ship.i;
    s.dock = s.flare = 0;
    s.mesh.geometry = hullOf(ship).whole;
    s.shown = null;
    s.u.uSeed.value = seedOf(ship.i);
    return s;
  }

  function place(
    s: Slot,
    ship: Ship,
    dt: number,
    t: number,
    calm: boolean | undefined,
    legend: number,
  ) {
    const { x, y, w, h, depth, ahead, i } = ship;
    if (s.shown !== ship.shown) {
      // the finger's colour, until the level drains it
      s.shown = ship.shown;
      dye(s.u.uHue.value, ship.shown);
      s.trail.material.uniforms.uHue.value.setHex(ship.shown);
    }
    // 0 at the key, 1 in open flight. Every wobble is scaled by it, so a docked ship is exact.
    const free = THREE.MathUtils.smoothstep(ahead, 0, 0.8);
    const sway = free * (calm ? 0.4 : 1);
    // the middle distance is where you can see them fly, so that is where they bank hardest
    const flown =
      THREE.MathUtils.smoothstep(ahead, 0.15, 1.1) *
      (1 - THREE.MathUtils.smoothstep(ahead, 3.5, 6)) *
      (calm ? 0.3 : 1);
    const roll =
      Math.sin(t * 1.7 + i * 2.4) * (0.24 * sway + 0.3 * flown) - Math.sign(x) * 0.2 * flown;
    const pitch = Math.sin(t * 1.3 + i * 1.1) * 0.12 * sway - 0.16 * free;
    const yaw = Math.cos(t * 1.1 + i * 1.9) * 0.16 * sway - Math.sign(x) * 0.12 * free;
    R.makeRotationFromEuler(E.set(pitch, yaw, w > h * 3 ? roll * 0.3 : roll));
    S.makeScale(w, h, h);
    M.multiplyMatrices(R, S);
    // Lean the hull's length onto the sight line: at the key you look straight down its nose.
    const e = M.elements;
    const kx = (x / depth) * (1 - free),
      ky = (y / depth) * (1 - free);
    for (let c = 0; c < 12; c += 4) {
      e[c] -= e[c + 2] * kx;
      e[c + 1] -= e[c + 2] * ky;
    }
    e[12] = x;
    e[13] = y;
    e[14] = -depth;
    s.mesh.matrix.copy(M);
    s.mesh.matrixWorldNeedsUpdate = true;

    if (ship.inRange && s.dock === 0) s.flare = 1;
    s.flare *= Math.exp(-dt / 0.13);
    s.dock = ship.inRange ? Math.min(1, s.dock + dt / 0.08) : 0;
    s.u.uFlare.value = s.flare * (1 - legend); // the key's own brackets say it is in range, until they are gone
    s.u.uSize.value.set(w, h);
    s.u.uTurn.value.set(pitch, yaw, roll);
    s.u.uTime.value = calm ? t * 0.35 : t;
    s.u.uDock.value = s.dock;
    s.u.uLegend.value = legend;
    s.u.uFar.value = THREE.MathUtils.smoothstep(ahead, 0, 2.4);
    const fade = 1 - THREE.MathUtils.smoothstep(ahead, FARTHEST - 0.9, FARTHEST);
    // Waiting its turn, the carrier spans half a row of keys someone may be hunting through: ghost it.
    const waiting =
      w > h * 3
        ? THREE.MathUtils.smoothstep(ahead, 0.05, 0.45) *
          (1 - THREE.MathUtils.smoothstep(ahead, 1.2, 2))
        : 0;
    s.u.uFade.value = fade;
    s.u.uGhost.value = waiting;
    s.mesh.visible = true;

    const tr = s.trail.material.uniforms;
    tr.uTrail.value = 1;
    tr.uAt.value.set(x, y);
    tr.uNear.value = depth + h * 0.9;
    tr.uLong.value = 1.55;
    tr.uWide.value = Math.min(w, h * 1.6) * 0.17;
    tr.uPower.value = 0.55 * fade * free * (1 - 0.7 * waiting);
    s.trail.visible = tr.uPower.value > 0.01;
  }

  function lane(mesh: Ribbon, ship: Ship | undefined, power: number, t: number) {
    mesh.visible = !!ship && power > 0.01;
    if (!mesh.visible) return;
    const u = mesh.material.uniforms;
    u.uHue.value.setHex((ship as Ship).shown); // visible only with a ship
    u.uAt.value.set((ship as Ship).x, (ship as Ship).y);
    u.uNear.value = RANGE;
    u.uLong.value = SPACING ** 5.5;
    u.uWide.value = 0.035;
    u.uPower.value = power;
    u.uTime.value = t;
  }

  return {
    /** The ship on this key is hit: it comes apart where it stands. from: the muzzle that fired.
     *  rhythm: seconds between shots; the faster they come, the sooner the sky clears for the next. */
    shatter({ x, y, w, h, i, code, color, from, heat = 0, rhythm = 0.42 }: Shatter) {
      const k = wrecks[turnOf];
      turnOf = (turnOf + 1) % WRECKS;
      const u = k.u,
        wide = w > h * 3;
      k.age = 0;
      k.mesh.geometry = hullOf({ w, h, i, code }).wreck;
      k.color = color;
      u.uSize.value.set(w, h);
      u.uSeed.value = seedOf(i);
      u.uDock.value = 1;
      u.uLegend.value = legendNow;
      u.uAt.value.set(x, y, -RANGE);
      u.uPush.value.set(x - from.x, y - from.y, 0).normalize(); // across the screen: the depth is dealt with apart
      u.uLife.value = (wide ? 0.66 : 0.58) * THREE.MathUtils.clamp(rhythm / 0.26, 0.35, 1);
      u.uSpread.value = wide ? 0.035 : 0.0001; // the carrier goes from the middle outwards
      u.uForce.value = (wide ? 1.1 : 1) * (1 + 0.25 * heat) * (calmNow ? 0.6 : 1);
    },
    update(dt: number, t: number, ships: Ship[], s: FrameState) {
      calmNow = !!s?.calm;
      legendNow = s?.legend ?? 1; // how lit the key's own letter is: without it the ship need not leave room
      for (const k of wrecks) {
        k.mesh.visible = k.age < k.u.uLife.value + 0.15;
        if (!k.mesh.visible) continue;
        k.u.uAge.value = k.age; // the first frame shows it whole and white-hot
        k.u.uTime.value = t;
        // a level can drain the colour while they fall
        const hue = dye(k.u.uHue.value, s?.paint?.(k.color as number) ?? (k.color as number)),
          top = Math.max(hue.r, hue.g, hue.b);
        hue.multiplyScalar(0.6 + 0.4 * (1 - Math.min(hue.r, hue.g, hue.b) / top)); // grey lights all three channels, so it needs less to look as hot
        k.age += dt;
      }
      for (const slot of slots) slot.seen = false;
      for (const ship of ships) {
        const slot = slotOf(ship.i);
        if (slot) slot.seen = true;
      }
      for (const slot of slots)
        if (!slot.seen && slot.i !== -1) {
          slot.i = -1;
          slot.mesh.visible = slot.trail.visible = false;
        }
      for (const ship of ships) {
        const slot = slotOf(ship.i) ?? claim(ship);
        if (slot) place(slot, ship, dt, t, s?.calm, s?.legend ?? 1);
      }
      const near: Ship | undefined = ships[0],
        after: Ship | undefined = ships[1];
      if (near) next.uNext.value.set(near.x, near.y, near.w, near.h);
      next.uNear.value = near ? THREE.MathUtils.clamp(1.6 - 1.6 * near.ahead, 0, 1) : 0;
      lane(lanes[0], near, near ? 0.5 * Math.max(0, 1 - Math.max(0, near.ahead - 1) / 3) : 0, t);
      lane(
        lanes[1],
        after,
        after ? 0.17 * Math.max(0, 1 - Math.max(0, after.ahead - 1) / 3) : 0,
        t,
      );
    },
    resize() {}, // sizes arrive with every ship, every frame
    vertices(i: number) {
      const s = slotOf(i);
      if (!s) return [];
      s.mesh.updateMatrixWorld(true);
      const p = s.mesh.geometry.attributes.position;
      return Array.from({ length: p.count }, (_, k) =>
        new THREE.Vector3().fromBufferAttribute(p, k).applyMatrix4(s.mesh.matrixWorld),
      );
    },
  };
}
