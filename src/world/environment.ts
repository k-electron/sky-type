import * as THREE from 'three';
import { FOV, type Layout } from '../layout.ts';
import { CLIP, COMMON } from './env-glsl.ts';
import type { FrameState, Stage } from './types.ts';

// A canyon of smooth towers in night mist. The camera never moves: the city streams past it
// along z, and banking only ever rolls around the view axis, so the vanishing point stays put. Nothing solid comes closer to that axis
// than the ships do, so scenery can never pass in front of one.

const LENGTH = 1900; // the city repeats after this many units
const WALL = 72; // half-width of the canyon
const STREET = -78;

const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const instanced = (
  base: THREE.BufferGeometry,
  attrs: Record<string, [data: number[], size: number]>,
  count: number,
) => {
  const g = new THREE.InstancedBufferGeometry();
  g.index = base.index;
  for (const k in base.attributes) g.setAttribute(k, base.attributes[k]);
  for (const [name, [data, size]] of Object.entries(attrs))
    g.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array(data), size));
  g.instanceCount = count;
  return g;
};

// ---- sky -----------------------------------------------------------------
const SKY_FRAG = /* glsl */ `
${COMMON}
uniform float uSpace, uTravel;
/** Above the air: stars drifting outwards, the planet's edge where the horizon was, and the sun on it. */
vec3 space(vec2 p) {
  vec3 c = vec3(.0016, .0022, .0052);
  // a faint river of dust
  float river = exp(-pow((p.y * .8 - p.x * .55 - .15) * 1.9, 2.));
  c += vec3(.012, .014, .026) * river * (.4 + noise(p * 3.1 + 7.) * noise(p * 7. + 3.) * 2.4);
  for (int i = 0; i < 3; i++) {
    float f = fract(float(i) / 3. + uTravel * .00045), zoom = mix(26., 7., f); // each layer swells past, then starts over far away
    vec2 g = p * zoom + float(i) * 17.3, id = floor(g), at = vec2(hash2(id + 1.7), hash2(id + 9.2)) * .7 + .15;
    float s = hash2(id + 4.4), d = length(g - id - at) / zoom;
    float size = .0011 + .0016 * s * s;
    c += mix(vec3(.62, .76, 1.), vec3(1., .84, .66), step(.8, hash2(id + 6.1))) * step(.62, s) * smoothstep(size * 1.6, size * .3, d) * s * s * 1.1 * smoothstep(0., .25, f) * smoothstep(1., .75, f);
  }
  float R = 3.1, top = -uLift, d = length(p - vec2(0., top - R)) - R;
  vec2 sun = p - vec2(0., top + .012);
  float near = exp(-dot(sun * vec2(.55, 1.), sun * vec2(.55, 1.)) * 2.2), px = fwidth(p.y);
  vec3 air = mix(vec3(.05, .16, .42), vec3(.95, .50, .24), near * near);
  vec3 sky = c + air * exp(-max(d, 0.) * 9.) * (.10 + .55 * near) + vec3(.75, .88, 1.) * exp(-max(d, 0.) * 55.) * (.10 + .8 * near);
  sky += vec3(1., .80, .56) * (1. * smoothstep(.052, .040, length(sun)) + .30 * exp(-length(sun) * 9.));
  // the night side, with the cities still lit
  vec2 land = vec2(p.x * 1.6, (p.y - top) * 5.5) * (1. - .16 * (p.y - top));
  float where = smoothstep(.45, .80, noise(land * 1.5 + 3.)), web = smoothstep(.62, .95, noise(land * 46.)) * smoothstep(.35, .75, noise(land * 9.)) + .7 * smoothstep(.74, .98, noise(land * 95.));
  vec3 ground = vec3(.0026, .0040, .0076) + vec3(1., .70, .40) * where * web * .10 + air * exp(d * 16.) * (.05 + .30 * near);
  return mix(ground, sky, smoothstep(-px, px, d));
}
float bar(float x, float w, float aa) { return 1. - smoothstep(w - aa, w + aa, abs(x)); }
/** A slim tower that swells gently towards its foot. */
float blade(vec2 p, float w, float h, float aa) { return bar(p.x, w * (.35 + .65 * pow(clamp(1. - p.y / h, 0., 1.), .55)), aa) * step(0., p.y) * (1. - smoothstep(h - aa, h + aa, p.y)); }
void main() {
  vec2 q = screenPos();
  vec3 c = haze(q);
  float aa = fwidth(q.y) + .0004;

  // high, slow cloud
  if (q.y > .0) {
    vec2 k = vec2(q.x / (q.y + .35), 1. / (q.y + .35)) * vec2(1.1, 2.2);
    float n = noise(k * 1.6 + vec2(uTime * .012, uTime * .035)) * .6 + noise(k * 3.7 - vec2(uTime * .015, 0.)) * .4;
    c += mix(vec3(.020, .025, .032), vec3(.34, .19, .15), uDawn) * smoothstep(.38, 1., n) * smoothstep(.04, .5, q.y);
  }

  // orbital ring: one hairline over the whole city, fading out at its ends
  float ringR = length((q - vec2(0., -1.29)) * vec2(.80, 1.));
  c += mix(vec3(.075, .092, .11), vec3(.8, .6, .45), uDawn) * bar(ringR - 1.70, .0012, aa) * exp(-q.x * q.x * 1.6);

  // far skyline in two layers of mist, then the tower the pilot is headed for
  vec3 mass = mix(vec3(.011, .014, .019), vec3(.10, .062, .066), uDawn);
  for (int i = 0; i < 10; i++) {
    float f = float(i), r = hash1(f + 3.);
    float x = (f - 4.5) * .115 + (r - .5) * .06;
    float t = blade(q - vec2(x, 0.), .012 + .018 * hash1(f + 9.), .08 + .22 * r * r, aa);
    c = mix(c, mix(mass, c, .72), t * smoothstep(.0, .14, q.y));
  }
  float spire = blade(q, .026, .44, aa);
  c = mix(c, mix(mass, c, .38), spire * smoothstep(.0, .18, q.y));
  float rise = pow(max(0., .5 + .5 * sin(q.y * 9. - uTime * 1.3)), 8.);
  c += PALE * bar(q.x, .0009, aa) * step(.05, q.y) * (1. - smoothstep(.30, .44, q.y)) * (.10 + (.14 + .30 * uHeat) * rise + .5 * uDawn);

  if (uSpace > 0.) c = mix(c, space(aheadPos()), uSpace);
  gl_FragColor = vec4(grain(c), 1.);
}`;

// ---- cloud on the way up, and the dark a new run fades in from. Over the city, under ships and cockpit. ----
const VEIL_FRAG = /* glsl */ `
${COMMON}
uniform float uCloud, uBlack, uTravel;
void main() {
  vec2 p = aheadPos();
  float r = length(p) + .02;
  vec2 dir = p / r;
  // wisps stream out from dead ahead
  float k = log(r) * .9 - uTravel * .016;
  float n = noise(p * 1.4 + 5.) * .35 + noise(dir * 1.7 + vec2(k, -k)) * .35 + noise(dir * 4.5 + vec2(-k * 1.7, k * 1.7)) * .2 + noise(dir * 11. + vec2(k * 3., -k * 3.)) * .1;
  // the sun is below by now: gold underneath, blue above, and open sky thinning the mist ahead
  vec3 lit = mix(vec3(.62, .36, .20), vec3(.17, .21, .33), smoothstep(-1.1, .25, p.y));
  vec3 c = lit * mix(.34, 1.05, smoothstep(.25, .75, n)) * (.72 + .5 * exp(-r * 1.6));
  float a = clamp(uCloud * (1.35 - .5 * n * (1. - uCloud)) - .5 * n * (1. - uCloud) * step(uCloud, .999), 0., 1.);
  gl_FragColor = vec4(mix(c, vec3(0.), uBlack), max(a, uBlack));
}`;

// ---- towers and skybridges -----------------------------------------------
const TOWER_VERT = /* glsl */ `
attribute vec3 aPos; attribute vec3 aSize; attribute vec2 aSeed;
uniform float uScroll, uAlt; varying float vDepth; varying vec3 vEye;
varying vec4 vClip; varying vec3 vN; varying vec3 vW; varying vec2 vF; varying float vTop; varying vec2 vSeed;
void main() {
  float s = aSeed.x, up = position.y + .5, solid = 1. - aSeed.y;
  vec3 p = position * aSize;
  float taper = mix(1., .58 + .42 * fract(s * 9.3), up * up * solid);
  p.xz *= taper;
  // roofs are cut at a slant, falling away from the street
  float slant = solid * (fract(s * 5.7) - .25) * .9 * step(.45, fract(s * 3.1));
  p.y += up * -sign(aPos.x) * position.x * aSize.x * slant;
  float z = mod(aPos.z + uScroll, ${LENGTH.toFixed(1)}) - ${(LENGTH - 90).toFixed(1)};
  vec3 w = vec3(aPos.x + p.x, aPos.y + p.y, z + p.z);
  vN = normalize(vec3(normal.x / aSize.x, normal.y / aSize.y, normal.z / aSize.z));
  vF = vec2(uv.x * 2. * (aSize.x + aSize.z), w.y); vTop = aPos.y + aSize.y * .5 - w.y; vSeed = aSeed;
  vW = w; vEye = vec3(0., uAlt, 0.) - w;
  vec4 seen = modelViewMatrix * vec4(w, 1.);
  vDepth = -seen.z;
  gl_Position = projectionMatrix * seen;
  if (aSeed.y > .5 && uAlt > 14.) gl_Position = vec4(2., 2., 2., 1.); // the way up is clear of bridges
  ${CLIP}
}`;
const TOWER_FRAG = /* glsl */ `
${COMMON}
varying vec3 vN; varying vec3 vW; varying vec2 vF; varying float vTop; varying vec2 vSeed; varying float vDepth; varying vec3 vEye; uniform float uAlt;
void main() {
  vec2 q = screenPos();
  float s = vSeed.x, bridge = vSeed.y, depth = vDepth;
  vec3 n = normalize(vN), v = normalize(vEye);
  float roof = step(.6, abs(n.y));

  // dark glass: almost nothing face on, a soft sheen of lit mist at a grazing angle
  float graze = pow(clamp(1. - abs(dot(n, v)), 0., 1.), 3.);
  vec3 c = vec3(.0036, .0046, .0066) * (1. + .5 * n.y);
  c += haze(vec2(q.x * .5, abs(q.y) * .6 + .12)) * (.10 + .62 * graze);

  // floors: long unbroken bands of glazing, lit a few storeys at a time
  float storey = mix(2.3, 3.6, fract(s * 7.3));
  float fy = (vF.y + 78.) / storey, id = floor(fy), fw = fwidth(fy);
  float along = noise(vec2(vF.x * .035 + s * 50., id * .9 + s * 91.));
  float zone = smoothstep(.36, .66, noise(vec2(id * .13, s * 37.)));
  float on = step(.35, hash1(id * 1.7 + s * 97.)) * smoothstep(.36, .62, along);
  float band = smoothstep(.36 - fw, .36 + fw, .5 - abs(fract(fy) - .5));
  // up close the band divides into rooms, some dark, a few bright
  float fx = vF.x / 1.9, room = hash2(vec2(floor(fx), id) + s * 61.);
  float rooms = mix(step(.18, room) * (.55 + .7 * step(.88, room)) * smoothstep(.03, .07, .5 - abs(fract(fx) - .5)), .62, smoothstep(.25, .8, fwidth(fx)));
  float lit = mix(on * band * zone * rooms, .07 * zone, smoothstep(.35, 1.1, fw));
  vec3 lamp = mix(PALE, WARM, step(.80, hash1(id * .37 + s * 13.)) * .8);
  c += lamp * lit * (1. - roof) * (1. - bridge) * (.12 + .42 * pow(hash1(id + s * 5.), 2.5)) * (1. - .55 * uDawn);

  // some towers carry one thin seam of light from street to roof; a pulse climbs it with the streak
  float at = (.18 + .64 * fract(s * 17.)) * 40.;
  float aw = fwidth(vF.x) + .02;
  float seam = (1. - smoothstep(.16, .16 + aw, abs(mod(vF.x, 74.) - at))) * min(1., .30 / aw);
  float climb = pow(max(0., .5 + .5 * sin(vF.y * .035 - uTime * 1.9 + s * 30.)), 8.);
  c += PALE * seam * step(.70, fract(s * 13.7)) * (1. - bridge) * (1. - roof) * (.26 + climb * (.25 + 1.8 * uHeat));
  // skybridges: a slim dark span with one lit edge
  float ay = fwidth(vF.y) + .02;
  c += PALE * bridge * (1. - roof) * (1. - smoothstep(.12, .12 + ay, abs(vTop - 4.2))) * min(1., .25 / ay) * .55;

  c *= quiet(q);
  // Sunlight grades with height and with closeness to the sun, so no wall turns into a flat sheet.
  float toSun = exp(-length((q - SUN) * vec2(.8, 1.)) * 1.9);
  float lift = smoothstep(-70., 120., vW.y);
  c += vec3(1., .56, .28) * uDawn * toSun * lift * (.02 + .75 * graze) * (1. - roof);
  c += vec3(.016, .014, .018) * uDawn * lift;
  // mist: thicker with distance, and thicker again near the ground
  float fog = 1. - exp(-pow(max(depth, 0.) * mix(.0036, .0017, smoothstep(30., 260., uAlt)), 1.15));
  float low = exp(-max(vW.y + 78., 0.) * .022) * (1. - exp(-max(depth, 0.) * .006));
  c = mix(c, haze(q), clamp(fog + low * .6 * (1. - fog), 0., 1.));
  c = mix(c, haze(q), bridge * smoothstep(0., 12., uAlt));
  gl_FragColor = vec4(grain(c), 1.);
}`;

// ---- light blades and glass displays ----------------------------------------------
const SIGN_VERT = /* glsl */ `
attribute vec3 aPos; attribute vec2 aSize; attribute vec4 aLook;
uniform float uScroll;
varying vec4 vClip; varying vec2 vP; varying vec2 vSize; varying vec4 vLook; varying float vDepth;
void main() {
  float z = mod(aPos.z + uScroll, ${LENGTH.toFixed(1)}) - ${(LENGTH - 90).toFixed(1)};
  vP = position.xy * aSize; vSize = aSize; vLook = aLook; vDepth = -z;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(aPos.xy + vP, z, 1.);
  ${CLIP}
}`;
// aLook: warmth, seed, kind (0 blade, 1 display)
const SIGN_FRAG = /* glsl */ `
${COMMON}
varying vec2 vP; varying vec2 vSize; varying vec4 vLook; varying float vDepth;
void main() {
  vec2 q = screenPos();
  vec2 u = vP / vSize + .5;
  float seed = vLook.y;
  vec3 hue = mix(PALE, WARM, step(.78, vLook.x));
  float hush = quiet(q);
  float fade = exp(-pow(max(vDepth, 0.) * .0024, 1.3)) * smoothstep(8., 46., vDepth);
  float a;
  if (vLook.z < .5) { // a hairline of light with a soft falloff around it
    float w = fwidth(vP.x) + .001, x = abs(vP.x);
    a = (1. - smoothstep(.10, .10 + w, x)) * min(1., .2 / w) + .10 * exp(-x * 2.4) * (1. - smoothstep(.35, .5, abs(u.x - .5)));
    a *= smoothstep(0., .25, u.y) * smoothstep(0., .08, 1. - u.y) * .8;
  } else { // a curtain of fine vertical strands with slow waves of light falling through it
    float k = vP.x / .55, strand = floor(k), w = fwidth(k);
    float line = mix(1. - smoothstep(.10, .10 + w, abs(fract(k) - .5)), .26, smoothstep(.4, 1.1, w));
    float wave = noise(vec2(strand * .11 + seed * 40., u.y * 2.4 + uTime * .35 + seed * 9.));
    a = line * (.05 + .75 * smoothstep(.45, .95, wave)) * smoothstep(0., .45, u.y) * smoothstep(0., .12, 1. - u.y) * .5;
  }
  gl_FragColor = vec4(hue * a * fade * hush * (.8 + .5 * uHeat) * (1. - .55 * uDawn), 0.);
}`;

// ---- flying traffic ----------------------------------------------------------
const CAR_VERT = /* glsl */ `
attribute vec3 aPos; attribute vec3 aLane; // aLane: own speed, length, hue
uniform float uScroll, uTime, uSpeed;
varying vec4 vClip; varying vec2 vQ; varying float vHue; varying float vDepth;
void main() {
  float z = mod(aPos.z + uScroll + uTime * aLane.x, ${LENGTH.toFixed(1)}) - ${(LENGTH - 30).toFixed(1)};
  float len = aLane.y * (1. + 2.2 * uSpeed);
  // a ribbon along the direction of travel, widened towards the camera so it never thins to nothing
  float d = max(4., -z);
  float half_ = .20 + d * .00070;
  vec3 a = vec3(aPos.xy, z);
  vec2 radial = normalize(aPos.xy);
  a.z += position.y * len;
  a.xy += vec2(-radial.y, radial.x) * position.x * half_ * 2.;
  vQ = position.xy * 2.; vHue = aLane.z; vDepth = -a.z;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(a, 1.);
  ${CLIP}
}`;
const CAR_FRAG = /* glsl */ `
${COMMON}
varying vec2 vQ; varying float vHue; varying float vDepth;
void main() {
  vec2 q = screenPos();
  // the head is the end nearest the camera for oncoming traffic
  float along = vHue > .5 ? vQ.y : -vQ.y;
  float tail = pow(clamp(along * .5 + .5, 0., 1.), 2.6);
  float core = pow(clamp(1. - abs(vQ.x), 0., 1.), 2.) * tail;
  vec3 hue = vHue > .5 ? PALE : vec3(.62, .40, .30);
  float fade = exp(-max(vDepth, 0.) * .0017) * smoothstep(8., 60., vDepth);
  gl_FragColor = vec4(hue * core * fade * quiet(q) * .75 * (1. - .5 * uDawn), 1.);
}`;

// ---- street ------------------------------------------------------------------
const STREET_VERT = /* glsl */ `
varying vec4 vClip; varying vec3 vW; varying float vDepth;
void main() { vW = position; vec4 seen = modelViewMatrix * vec4(position, 1.); vDepth = -seen.z; gl_Position = projectionMatrix * seen; ${CLIP} }`;
const STREET_FRAG = /* glsl */ `
${COMMON}
uniform float uStreet, uAlt;
varying vec3 vW; varying float vDepth;
void main() {
  vec2 q = screenPos();
  float d = vDepth;
  vec2 w = vec2(vW.x, vW.z - uStreet);
  // wet ground: pale light from the mist, smeared towards the viewer
  float smear = noise(vec2(w.x * .10, w.y * .008)) * noise(vec2(w.x * .31 + 9., w.y * .014));
  vec3 c = vec3(.0030, .0038, .0054) + (vec3(.060, .074, .088) + uEcho * .15) * smoothstep(.14, .62, smear);
  // guide lines set into the road, one continuous hairline each
  float lane = abs(fract(w.x / 44. + .5) - .5) * 44., lw = fwidth(w.x);
  c += PALE * (1. - smoothstep(.10, .10 + lw * 1.5, lane)) * min(1., .5 / lw) * (.22 + 1.5 * uHeat * pow(max(0., .5 + .5 * sin(w.y * .030)), 10.)); // on a streak, pulses race in from the horizon
  c *= quiet(q) * 1.3;
  float fog = 1. - exp(-pow(max(d, 0.) * mix(.0036, .0017, smoothstep(30., 260., uAlt)), 1.15)), low = 1. - exp(-max(d, 0.) * .006); // the same mist as the towers' feet
  fog += low * .6 * (1. - fog);
  gl_FragColor = vec4(mix(c, haze(q), clamp(fog, 0., 1.)), 1.);
}`;

// ---- god rays, laid over the whole city at the end of the level --------------------
const RAY_FRAG = /* glsl */ `
${COMMON}
uniform float uSpace;
void main() {
  vec2 q = screenPos(), s = q - SUN;
  float r = length(s);
  vec2 dir = s / max(r, 1e-4); // noise on the direction itself, so there is no seam where an angle wraps
  float n = noise(dir * 5.5 + uTime * .05) * .6 + noise(dir * 13. - uTime * .07) * .4;
  float shaft = smoothstep(.40, .78, n);
  float a = (1. - uSpace) * shaft * exp(-r * 1.25) * smoothstep(.05, .22, r) * smoothstep(-.12, .22, q.y);
  gl_FragColor = vec4(vec3(1., .62, .34) * a * .45 * uDawn, 1.);
}`;

// ---- rain ----------------------------------------------------------------------
const RAIN_VERT = /* glsl */ `
float fall(float a, float b, float x) { return 1. - smoothstep(a, b, x); } // 1 to 0; smoothstep itself needs a < b
attribute vec4 aDrop; // angle, radius, z, rate
uniform float uRain, uTime, uSpeed, uStreak;
varying vec4 vClip; varying float vA;
void main() {
  float z = mod(aDrop.z + uRain * aDrop.w, 260.) - 262.;
  vec3 p = vec3(cos(aDrop.x) * aDrop.y, sin(aDrop.x) * aDrop.y, z);
  float len = mix(2.5, 34., uStreak * uStreak);
  p += vec3(-.05, .22, -1.) * len * position.x; // position.x is 0 at the head, 1 at the tail
  vA = (1. - position.x) * fall(150., 262., -z) * smoothstep(2., 22., -z) * mix(.55, 1., aDrop.w - .6);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.);
  ${CLIP}
}`;
const RAIN_FRAG = /* glsl */ `
${COMMON}
uniform float uStreak;
varying float vA;
void main() {
  vec2 q = screenPos();
  vec3 c = mix(vec3(.17, .20, .23), vec3(.30, .35, .40), uHeat);
  gl_FragColor = vec4(c * vA * mix(.07, 1., smoothstep(-.02, .32, q.y)) * smoothstep(.10, .55, length(q)) * (.30 + .30 * uStreak + .75 * uHeat * uHeat) * (1. - .8 * uDawn), 1.);
}`;

export function createEnvironment({ scene, layout }: Stage) {
  const root = new THREE.Group(); // rolls about the view axis
  const nose = new THREE.Group(); // pitches
  const city = new THREE.Group(); // drops away as we climb
  scene.add(root);
  root.add(nose);
  nose.add(city);

  const shared = {
    uAspect: { value: 1.6 },
    uAxis: { value: 0 },
    uTime: { value: 0 },
    uSpeed: { value: 0.3 },
    uHeat: { value: 0 },
    uDawn: { value: 0 },
    uScroll: { value: 0 },
    uStreet: { value: 0 },
    uRain: { value: 0 },
    uStreak: { value: 0.3 },
    uEcho: { value: new THREE.Color(0) },
    uLift: { value: 0 },
    uAlt: { value: 0 },
    uCloud: { value: 0 },
    uSpace: { value: 0 },
    uTravel: { value: 0 },
    uBlack: { value: 0 },
  };
  const make = (
    vertexShader: string,
    fragmentShader: string,
    extra: THREE.ShaderMaterialParameters = {},
  ) => new THREE.ShaderMaterial({ vertexShader, fragmentShader, uniforms: shared, ...extra });
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, order: number) => {
    const m = new THREE.Mesh(geo, mat);
    m.frustumCulled = false;
    m.renderOrder = order;
    city.add(m);
    return m;
  };
  const additive = {
    transparent: true,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneFactor,
    side: THREE.DoubleSide,
  };

  // sky: one triangle over the whole screen, never banked
  const tri = new THREE.BufferGeometry();
  tri.setAttribute(
    'position',
    new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3),
  );
  const sky = new THREE.Mesh(
    tri,
    make(
      `varying vec4 vClip; void main() { gl_Position = vec4(position.xy, 1., 1.); ${CLIP} }`,
      SKY_FRAG,
      { depthTest: false, depthWrite: false },
    ),
  );
  sky.frustumCulled = false;
  sky.renderOrder = -100;
  scene.add(sky);

  // Unit prism with a squircle footprint, so towers have no hard corners at any proportion.
  function monolith(seg = 44, n = 5) {
    const pos: number[] = [],
      nor: number[] = [],
      uv: number[] = [],
      idx: number[] = [],
      ring: [x: number, z: number, run: number][] = [];
    const p = (v: number) => Math.sign(v) * Math.abs(v) ** (2 / n),
      g = (v: number) => Math.sign(v) * Math.abs(v * 2) ** (n - 1);
    let run = 0;
    for (let i = 0; i <= seg; i++) {
      const a = (i / seg) * Math.PI * 2,
        x = p(Math.cos(a)) / 2,
        z = p(Math.sin(a)) / 2;
      if (i) run += Math.hypot(x - ring[i - 1][0], z - ring[i - 1][1]);
      ring.push([x, z, run]);
    }
    for (const [x, z, r] of ring)
      for (const y of [-0.5, 0.5]) {
        pos.push(x, y, z);
        nor.push(g(x), 0, g(z));
        uv.push(r / run, y);
      }
    for (let i = 0; i < seg; i++) {
      const k = i * 2;
      idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
    }
    for (const y of [-0.5, 0.5]) {
      const c = pos.length / 3;
      pos.push(0, y, 0);
      nor.push(0, y, 0);
      uv.push(0, y);
      for (const [x, z, r] of ring) {
        pos.push(x, y, z);
        nor.push(0, y, 0);
        uv.push(r / run, y);
      }
      for (let i = 1; i <= seg; i++) idx.push(c, c + i, c + i + 1);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    return geo;
  }

  // towers
  {
    const r = rng(7),
      pos: number[] = [],
      size: number[] = [],
      seed: number[] = [];
    const push = (
      x: number,
      bottom: number,
      topY: number,
      z: number,
      w: number,
      d: number,
      s: number,
      b = 0,
    ) => {
      pos.push(x, (bottom + topY) / 2, z);
      size.push(w, topY - bottom, d);
      seed.push(s, b);
    };
    for (const side of [-1, 1]) {
      for (let z = 0; z < LENGTH; ) {
        // front row: broken up so the mist shows through
        const d = 24 + r() * 34,
          w = 24 + r() * 22;
        const topY = r() < 0.3 ? -30 + r() * 28 : 12 + r() ** 1.5 * 130;
        push(side * (WALL + w / 2 + r() * 10), STREET, topY, z + d / 2, w, d, r());
        z += d + (r() < 0.4 ? 26 + r() * 34 : 7 + r() * 8);
      }
      for (let z = 10; z < LENGTH; ) {
        // second row
        const d = 34 + r() * 44,
          w = 36 + r() * 34;
        push(side * (142 + r() * 40), STREET, 70 + r() ** 1.3 * 210, z + d / 2, w, d, r());
        z += d + 26 + r() * 60;
      }
      for (let z = 30; z < LENGTH; ) {
        // skyline
        const d = 50 + r() * 60,
          w = 60 + r() * 50;
        push(side * (280 + r() * 120), STREET, 150 + r() * 280, z + d / 2, w, d, r());
        z += d + 80 + r() * 110;
      }
    }
    for (let z = 160; z < LENGTH; z += 380 + r() * 200) {
      // skybridges, always overhead
      const y = 52 + r() * 50;
      push(0, y, y + 5, z, WALL * 2 + 40, 9 + r() * 6, 0.5, 1);
    }
    add(
      instanced(monolith(), { aPos: [pos, 3], aSize: [size, 3], aSeed: [seed, 2] }, pos.length / 3),
      make(TOWER_VERT, TOWER_FRAG, { side: THREE.DoubleSide }),
      -90,
    );
  }

  // light blades standing off the canyon walls, and now and then a pane of drifting light
  {
    const r = rng(23),
      pos: number[] = [],
      size: number[] = [],
      look: number[] = [];
    for (const side of [-1, 1])
      for (let z = 20; z < LENGTH; z += 44 + r() * 58) {
        const pane = r() < 0.24;
        const w = pane ? 14 + r() * 12 : 3,
          h = pane ? 30 + r() * 26 : 26 + r() * 52;
        pos.push(
          side * (WALL + (pane ? 4 - w / 2 : -2 - r() * 6)),
          pane ? 40 + r() * 34 : -26 + r() * 56,
          z,
        );
        size.push(w, h);
        look.push(r(), r(), pane ? 1 : 0, 0);
      }
    add(
      instanced(
        new THREE.PlaneGeometry(1, 1),
        { aPos: [pos, 3], aSize: [size, 2], aLook: [look, 4] },
        pos.length / 3,
      ),
      make(SIGN_VERT, SIGN_FRAG, additive),
      -80,
    );
  }

  // traffic: a few busy lanes per side plus the road far below
  {
    const r = rng(41),
      pos: number[] = [],
      lane: number[] = [];
    const lanes: [x: number, y: number, dir: number, count: number][] = [];
    for (const side of [-1, 1]) {
      lanes.push(
        [side * 34, 24, side, 46],
        [side * 44, 40, -side, 34],
        [side * 50, 9, side, 34],
        [side * 38, -22, -side, 34],
        [side * 52, -40, side, 30],
      );
      lanes.push([side * 11, STREET + 3, side, 40], [side * 33, STREET + 3, side, 36]);
    }
    for (const [x, y, dir, n] of lanes)
      for (let i = 0; i < n; i++) {
        pos.push(x + (r() - 0.5) * 3, y + (r() - 0.5) * 2, r() * LENGTH);
        lane.push(dir > 0 ? -30 - r() * 14 : 60 + r() * 30, 7 + r() * 9, dir > 0 ? 0 : 1);
      }
    add(
      instanced(
        new THREE.PlaneGeometry(1, 1),
        { aPos: [pos, 3], aLane: [lane, 3] },
        pos.length / 3,
      ),
      make(CAR_VERT, CAR_FRAG, additive),
      -70,
    );
  }

  // street
  {
    const g = new THREE.BufferGeometry();
    const w = 420,
      f = -2600,
      n = 5;
    g.setAttribute(
      'position',
      new THREE.Float32BufferAttribute(
        [-w, STREET, n, w, STREET, n, w, STREET, f, -w, STREET, f],
        3,
      ),
    );
    g.setIndex([0, 1, 2, 0, 2, 3]);
    add(g, make(STREET_VERT, STREET_FRAG, { side: THREE.DoubleSide }), -95);
  }

  // rain. Every drop stays further from the view axis than any ship, so none crosses one.
  let rain: THREE.LineSegments;
  {
    const r = rng(77),
      pos: number[] = [],
      drop: number[] = [];
    for (let i = 0; i < 300; i++) {
      const d = [r() * Math.PI * 2, 15 + r() ** 0.7 * 60, r() * 260, 0.7 + r() * 0.6];
      for (const end of [0, 1]) {
        pos.push(end, 0, 0);
        drop.push(...d);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('aDrop', new THREE.Float32BufferAttribute(drop, 4));
    rain = new THREE.LineSegments(g, make(RAIN_VERT, RAIN_FRAG, additive));
    rain.frustumCulled = false;
    rain.renderOrder = -60;
    root.add(rain);
  }

  // just outside the windscreen, so the frame stays in front. No ships are left by now.
  const rays = new THREE.Mesh(
    tri,
    make(
      `varying vec4 vClip; void main() { vec4 d = projectionMatrix * vec4(0., 0., -9., 1.); gl_Position = vec4(position.xy, d.z / d.w, 1.); ${CLIP} }`,
      RAY_FRAG,
      additive,
    ),
  );
  rays.frustumCulled = false;
  rays.renderOrder = -50;
  rays.visible = false;
  scene.add(rays);
  const veil = new THREE.Mesh(
    tri,
    make(rays.material.vertexShader, VEIL_FRAG, { transparent: true, depthWrite: false }),
  );
  veil.frustumCulled = false;
  veil.renderOrder = -40;
  veil.visible = false;
  scene.add(veil);

  let dawn = 0,
    dawning = false,
    bank = 0;
  const echo = new THREE.Color(0),
    hue = new THREE.Color();
  const env = {
    resize(l: Layout) {
      shared.uAspect.value = l.width / l.height;
      shared.uAxis.value = 1 - 2 * (l.vanish.y / l.height);
    },
    celebrate() {
      dawning = true;
    },
    /** Somewhere else at once, back in the city or up in space: no flight there, just out of the dark. */
    arrive() {
      dawn = 0;
      dawning = false;
      shared.uBlack.value = 1;
    },
    /** A kill lights the wet street and the mist in its own colour, more so on a streak. */
    hit(color: number, heat: number) {
      echo.lerp(hue.setHex(color).multiplyScalar(0.25 + 0.75 * heat), 0.5);
    },
    update(dt: number, t: number, s: FrameState) {
      if (s.phase === 'intro' || s.phase === 'ready') dawning = false;
      dawn = Math.max(0, Math.min(1, dawn + (dawning ? dt / 2 : -dt / 0.7)));
      const up = s.ascent,
        level = 70 + 250 * s.speed + 110 * s.heat;
      const v = up.t > 0 ? Math.max(level, up.speed) * Math.cos(up.pitch) : level;
      nose.rotation.x = -up.pitch;
      city.position.y = -up.altitude;
      shared.uLift.value = Math.tan(up.pitch) / Math.tan((FOV * Math.PI) / 360);
      shared.uAlt.value = up.altitude;
      shared.uCloud.value = up.cloud;
      shared.uSpace.value = up.space;
      shared.uTravel.value = up.travel;
      shared.uBlack.value = Math.max(0, shared.uBlack.value - dt / 0.5);
      veil.visible = up.cloud > 0 || shared.uBlack.value > 0;
      nose.visible = up.space < 1; // the cloud covers the moment it goes
      rain.visible = up.altitude < 60;
      shared.uTime.value = t;
      shared.uSpeed.value = s.speed;
      echo.multiplyScalar(Math.exp(-dt * 1.6));
      const k = Math.min(1, dt * 5),
        e = shared.uEcho.value; // eased, so fast typing glows instead of flickering
      e.r += (echo.r - e.r) * k;
      e.g += (echo.g - e.g) * k;
      e.b += (echo.b - e.b) * k;
      shared.uHeat.value += (s.heat - shared.uHeat.value) * Math.min(1, dt * 2.5);
      shared.uDawn.value = dawn * dawn * (3 - 2 * dawn);
      rays.visible = dawn > 0 && up.space < 1;
      shared.uScroll.value = (shared.uScroll.value + v * dt) % LENGTH;
      shared.uStreet.value = (shared.uStreet.value + v * dt) % 2e5; // its noise has no period, so wrap about once in ten minutes
      shared.uRain.value += v * 0.9 * dt;
      const streak = s.calm ? 0.25 : 0.2 + 0.45 * s.speed + 0.35 * s.heat;
      shared.uStreak.value += (streak - shared.uStreak.value) * Math.min(1, dt * 3);
      const want = s.calm ? 0 : Math.max(-1, Math.min(1, s.lean)) * 0.075;
      bank += (want - bank) * Math.min(1, dt * 4);
      root.rotation.z = bank;
    },
  };
  env.resize(layout);
  return env;
}
