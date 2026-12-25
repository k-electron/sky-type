import * as THREE from 'three';
import { COMMON, CLIP } from './env-glsl.js';

// A megacity canyon flown at night. The camera never moves: the city streams past it
// along z, and banking only ever rolls around the view axis, so the vanishing point
// stays on the exact centre of the screen. Nothing solid comes closer to that axis
// than the ships do, so scenery can never pass in front of one.

const LENGTH = 1900; // the city repeats after this many units
const WALL = 72; // half-width of the canyon
const STREET = -78;

const rng = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const instanced = (base, attrs, count) => {
  const g = new THREE.InstancedBufferGeometry();
  g.index = base.index;
  for (const k in base.attributes) g.setAttribute(k, base.attributes[k]);
  for (const [name, [data, size]] of Object.entries(attrs)) g.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array(data), size));
  g.instanceCount = count;
  return g;
};

// ---- sky -----------------------------------------------------------------
const SKY_FRAG = /* glsl */ `
${COMMON}
float bar(float x, float w, float aa) { return 1. - smoothstep(w - aa, w + aa, abs(x)); }
void main() {
  vec2 q = screenPos();
  vec3 c = haze(q);
  float aa = fwidth(q.y) + .0004;

  // low cloud, lit from the city underneath
  if (q.y > .0) {
    vec2 k = vec2(q.x / (q.y + .35), 1. / (q.y + .35)) * vec2(1.7, 2.6);
    float n = noise(k * 1.6 + vec2(uTime * .015, uTime * .05)) * .6 + noise(k * 3.7 - vec2(uTime * .02, 0.)) * .4;
    float cloud = smoothstep(.42, .95, n) * smoothstep(.04, .45, q.y);
    c += mix(vec3(.060, .014, .085), vec3(.55, .20, .22), uDawn) * cloud;
  }

  // orbital ring: one thin arc over the whole city
  vec2 o = q - vec2(.0, -1.02);
  float ringR = length(o * vec2(.80, 1.));
  float ring = bar(ringR - 1.70, .0035, aa) + .35 * bar(ringR - 1.722, .0012, aa);
  float ticks = step(.35, fract(atan(o.x, o.y) * 42. + uTime * .03));
  c += mix(vec3(.10, .12, .42), vec3(.9, .55, .45), uDawn) * ring * (.35 + .65 * ticks) * smoothstep(.15, .5, q.y);

  // the arcology at the end of the street: where the pilot is headed
  float h = q.y;
  float w = .010 + .050 * pow(clamp(1. - h / .56, 0., 1.), 1.7) + .012 * step(h, .30) + .016 * step(h, .17);
  float spire = bar(q.x, w, aa) * step(0., h) * (1. - smoothstep(.555, .56, h));
  float twin = bar(abs(q.x) - .088, .013 + .010 * step(h, .15), aa) * step(0., h) * (1. - smoothstep(.255, .26, h));
  float deck = bar(h - .205, .0045, aa) * bar(q.x, .10, aa) + bar(h - .120, .006, aa) * bar(q.x, .125, aa);
  float body = clamp(spire + twin + deck, 0., 1.) * smoothstep(.015, .15, h);
  vec3 mass = mix(vec3(.010, .007, .030), vec3(.10, .035, .09), uDawn);
  c = mix(c, mix(mass, c, .34 + .5 * exp(-h * 9.)), body);
  vec2 wc = vec2(q.x * 190., h * 120.);
  float win = step(.52, hash2(floor(wc))) * step(.25, fract(wc.y)) * step(.2, fract(wc.x)) * step(.3, hash1(floor(wc.y))) * body;
  c += mix(vec3(.12, .055, .26), vec3(.35, .16, .12), uDawn) * win * smoothstep(.04, .16, h) * .7;
  float spine = bar(q.x, .0013, aa) * step(.05, h) * (1. - smoothstep(.60, .61, h));
  c += vec3(.55, .20, .95) * spine * (.45 + .4 * uHeat + 1.2 * uDawn);
  float beacon = exp(-length((q - vec2(0., .61)) * vec2(1., 1.)) * 95.);
  c += vec3(1.1, .10, .35) * beacon * (.55 + .45 * sin(uTime * 2.1));

  // searchlights
  if (q.y > .04) {
    for (int i = 0; i < 4; i++) {
      float f = float(i);
      vec2 b = q - vec2((f - 1.5) * .34, .03);
      float a = atan(b.x, b.y) - .55 * sin(uTime * (.11 + f * .031) + f * 2.1);
      float beam = exp(-a * a * 1500.) * exp(-length(b) * 1.5);
      c += mix(vec3(.075, .060, .26), vec3(.4, .24, .16), uDawn) * beam;
    }
  }

  // the sun comes up behind the arcology, which stays a silhouette against it
  if (uDawn > .001) {
    float r = length(q - SUN + vec2(0., .16 * (1. - uDawn)));
    float low = smoothstep(.05, .20, q.y); // melts into the haze where the street ends
    float disc = 1. - smoothstep(.205, .205 + aa * 1.5, r);
    float slats = smoothstep(.0, .012, abs(fract((q.y - uTime * .006) * 26.) - .5) - .10 - 1.6 * max(0., SUN.y - q.y));
    c += vec3(2.3, 1.05, .34) * disc * mix(.25, 1., slats) * uDawn * low * (1. - .93 * body);
    c += vec3(1.2, .42, .16) * exp(-max(r - .205, 0.) * 11.) * uDawn * low * (1. - .7 * body);
  }
  gl_FragColor = vec4(c, 1.);
}`;

// ---- towers and skybridges -----------------------------------------------
const TOWER_VERT = /* glsl */ `
attribute vec3 aPos; attribute vec3 aSize; attribute vec2 aSeed;
uniform float uScroll;
varying vec4 vClip; varying vec3 vP; varying vec3 vN; varying vec3 vSize; varying vec2 vSeed; varying float vDepth; varying float vY;
void main() {
  vec3 p = position * aSize;
  float z = mod(aPos.z + uScroll, ${LENGTH.toFixed(1)}) - ${(LENGTH - 90).toFixed(1)};
  vec3 w = vec3(aPos.x + p.x, aPos.y + p.y, z + p.z);
  vP = p; vN = normal; vSize = aSize; vSeed = aSeed; vDepth = -w.z; vY = w.y;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(w, 1.);
  ${CLIP}
}`;
const TOWER_FRAG = /* glsl */ `
${COMMON}
varying vec3 vP; varying vec3 vN; varying vec3 vSize; varying vec2 vSeed; varying float vDepth; varying float vY;
void main() {
  vec2 q = screenPos();
  float s = vSeed.x, bridge = vSeed.y;
  bool xFace = abs(vN.x) > .5;
  vec2 f = xFace ? vP.zy : vP.xy;
  vec2 halfF = (xFace ? vSize.zy : vSize.xy) * .5;
  float flat_ = step(.5, abs(vN.y));

  vec3 tint = s < .58 ? vec3(.07, .12, .62) : s < .84 ? vec3(.24, .09, .66) : vec3(.62, .06, .38);
  vec3 wall = vec3(.0045, .0042, .014) + tint * .014 * (xFace ? 1. : .55);
  // street light climbing the lower floors
  wall += vec3(.050, .008, .060) * exp(-max(vY + 78., 0.) * .035);
  vec3 c = wall;

  // windows, faded to their average before they are small enough to shimmer
  vec2 cell = mix(vec2(1.7, 2.5), vec2(3.6, 2.0), step(.6, fract(s * 7.3)));
  vec2 g = (f + halfF) / cell;
  vec2 id = floor(g), u = fract(g);
  vec2 fw = fwidth(g);
  float room = hash2(id + s * 311.);
  float floorOn = step(.38, hash1(id.y * 1.7 + s * 97.));
  // lit rooms gather in blocks, so facades read as buildings instead of static
  float block = smoothstep(.34, .66, noise(id * vec2(.16, .10) + s * 91.));
  float on = step(.62, room) * mix(.12, 1., floorOn) * mix(.10, 1., block);
  vec2 m = smoothstep(vec2(.14) - fw * .5, vec2(.14) + fw * .5, u) * smoothstep(vec2(.14) - fw * .5, vec2(.14) + fw * .5, 1. - u);
  float px = max(fw.x, fw.y);
  float lit = mix(on * m.x * m.y, .085, smoothstep(.30, .95, px));
  vec3 glass = mix(tint, vec3(.50, .48, .95), step(.93, room) * .7) * (.22 + .85 * fract(room * 17.));
  c += glass * lit * (1. - flat_) * (.95 - .55 * uDawn);
  // sunrise reflections: panes that face down the street flare gold nearer the sun
  float toSun = exp(-length((q - SUN) * vec2(.8, 1.)) * 1.9);
  float pane = mix(step(.52, fract(room * 31.)) * m.x * m.y, .30, smoothstep(.30, .95, px));

  // neon: corner tubes on some, belt lines on others, and a pulse that climbs with the streak
  float edge = halfF.x - abs(f.x);
  float aa = fwidth(f.x) + .02;
  float tube = (1. - smoothstep(.35, .35 + aa, abs(edge - 1.))) * min(1., .5 / aa);
  float hasTube = step(.62, fract(s * 13.7)) * (1. - bridge);
  float climb = pow(max(0., .5 + .5 * sin(vY * .045 - uTime * 2.4 + s * 30.)), 6.);
  c += tint * tube * hasTube * (1. + climb * (1. + 2. * uHeat)) * mix(.55, 1.7, smoothstep(40., 260., vDepth)) * (1. - flat_);
  float ay = fwidth(f.y) + .02;
  float crown = (1. - smoothstep(.45, .45 + ay, abs(halfF.y - f.y - 1.6))) * min(1., .7 / ay);
  c += tint * crown * step(.45, fract(s * 5.1)) * 1.7 * (1. - flat_) * (1. - bridge);
  // skybridges: a lit underside line and a glazed deck
  float under = (1. - smoothstep(.30, .30 + ay, abs(f.y + halfF.y - .9))) * min(1., .6 / ay);
  c += vec3(.85, .10, .62) * under * bridge * (1. - flat_) * (1.3 + uHeat);

  c *= quiet(q);
  // Sunlight grades with height and with closeness to the sun, so no wall turns into a flat
  // sheet of colour. Faces turned to the camera are backlit and stay dark.
  float lift = smoothstep(-70., 120., vY);
  vec3 sun = vec3(1., .40, .15) * uDawn * toSun * lift * (1. - flat_);
  c += sun * (xFace ? .20 + 1.5 * pane : .02);
  c += vec3(.012, .006, .030) * uDawn * lift;
  float fog = 1. - exp(-pow(max(vDepth, 0.) * mix(.00165, .0021, uDawn), 1.25));
  c = mix(c, haze(q), clamp(fog, 0., 1.));
  gl_FragColor = vec4(c, 1.);
}`;

// ---- neon signs ------------------------------------------------------------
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
// Invented glyphs: strokes picked at random on a small lattice. aLook: hue, seed, columns, style
const SIGN_FRAG = /* glsl */ `
${COMMON}
varying vec2 vP; varying vec2 vSize; varying vec4 vLook; varying float vDepth;
float seg(vec2 p, vec2 a, vec2 b) { vec2 d = b - a; return length(p - a - d * clamp(dot(p - a, d) / dot(d, d), 0., 1.)); }
void main() {
  vec2 q = screenPos();
  float seed = vLook.y;
  vec3 hue = vLook.x < .4 ? vec3(1., .07, .52) : vLook.x < .75 ? vec3(.17, .20, 1.) : vec3(.56, .10, 1.);
  vec2 cells = vec2(vLook.z, max(1., floor(vLook.z * vSize.y / vSize.x + .5)));
  vec2 margin = vec2(min(vSize.x, vSize.y) * .10);
  vec2 g = (vP + vSize * .5 - margin) / (vSize - margin * 2.) * cells;
  float px = fwidth(g.y) + 1e-4;
  float ink = 0.;
  if (g.x > 0. && g.y > 0. && g.x < cells.x && g.y < cells.y) {
    if (vLook.w < .72) {
      vec2 id = floor(g), u = (fract(g) - .5) * 1.28;
      float k = hash2(id + seed * 57.), d = 9.;
      if (k > .30) d = min(d, seg(u, vec2(-.38, .38), vec2(.38, .38)));
      if (fract(k * 7.) > .45) d = min(d, seg(u, vec2(-.38, 0.), vec2(.38, 0.)));
      if (fract(k * 13.) > .40) d = min(d, seg(u, vec2(-.38, -.40), vec2(.38, -.40)));
      if (fract(k * 19.) > .42) d = min(d, seg(u, vec2(-.36, .38), vec2(-.36, -.40)));
      if (fract(k * 29.) > .50) d = min(d, seg(u, vec2(.36, .38), vec2(.36, -.10)));
      if (fract(k * 37.) > .55) d = min(d, seg(u, vec2(0., .46), vec2(0., -.40)));
      if (fract(k * 43.) > .72) d = min(d, seg(u, vec2(.05, 0.), vec2(.40, -.46)));
      ink = 1. - smoothstep(.055, .055 + px * 1.3 + .02, d);
      ink = mix(ink, .30, smoothstep(.16, .5, px));
    } else {
      // holo panel: drifting contour bands
      vec2 n = vP / vSize.x;
      float w = noise(n * 3. + vec2(seed * 9., uTime * .25)) + .5 * noise(n * 7. - uTime * .18);
      ink = fall(.0, .10, abs(fract(w * 5.) - .5) - .12) * .55 * (.6 + .4 * sin(vP.y * 5.));
    }
  }
  vec2 e = vSize * .5 - abs(vP);
  float ed = min(e.x, e.y), ew = fwidth(vP.x) + .02;
  float frame = (1. - smoothstep(.22, .22 + ew, abs(ed - .35))) * min(1., .4 / ew);
  float flick = seed > .86 ? step(.12, hash1(floor(uTime * 9.) + seed)) : 1.;
  float hush = quiet(q);
  float power = flick * hush * hush * (1. - .55 * uDawn);
  float fade = exp(-pow(max(vDepth, 0.) * .0019, 1.4)) * smoothstep(6., 30., vDepth);
  vec3 c = hue * (ink * 2.1 + frame * 1.3 + .05) * power * (.85 + .5 * uHeat);
  float back = .62;
  gl_FragColor = vec4(c * fade, back * fade);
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
  float half_ = .34 + d * .00085;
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
  vec3 hue = vHue > .5 ? vec3(.42, .46, 1.) : vec3(1., .045, .22);
  float fade = exp(-max(vDepth, 0.) * .0017) * smoothstep(8., 60., vDepth);
  gl_FragColor = vec4(hue * core * fade * quiet(q) * 1.9 * (1. - .5 * uDawn), 1.);
}`;

// ---- street ------------------------------------------------------------------
const STREET_VERT = /* glsl */ `
varying vec4 vClip; varying vec3 vW;
void main() { vW = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); ${CLIP} }`;
const STREET_FRAG = /* glsl */ `
${COMMON}
uniform float uStreet;
varying vec3 vW;
void main() {
  vec2 q = screenPos();
  float d = -vW.z;
  vec2 w = vec2(vW.x, vW.z - uStreet);
  // wet road: sign light smeared towards the viewer, broken up by puddles
  float smear = noise(vec2(w.x * .16, w.y * .012)) * noise(vec2(w.x * .43 + 9., w.y * .02));
  float puddle = smoothstep(.35, .75, noise(w * vec2(.05, .035)));
  vec3 lamp = mix(vec3(.10, .07, .62), vec3(.70, .05, .42), smoothstep(.35, .65, noise(vec2(w.x * .05, w.y * .006 + 4.))));
  vec3 c = vec3(.004, .004, .012) + lamp * smoothstep(.16, .5, smear) * (.22 + .75 * puddle);
  c += lamp * .20 * exp(-abs(abs(w.x) - 60.) * .11);
  float lane = abs(fract(w.x / 22. + .5) - .5) * 22.;
  float dash = step(.5, fract(w.y / 26.));
  c += vec3(.16, .14, .5) * (1. - smoothstep(.3, .3 + fwidth(w.x) * 1.5, lane)) * dash * .5;
  c *= quiet(q) * 1.15;
  float fog = 1. - exp(-pow(max(d, 0.) * .0021, 1.2));
  gl_FragColor = vec4(mix(c, haze(q), clamp(fog, 0., 1.)), 1.);
}`;

// ---- god rays, laid over the whole city at the end of the level --------------------
const RAY_FRAG = /* glsl */ `
${COMMON}
void main() {
  vec2 q = screenPos(), s = q - SUN;
  float r = length(s);
  vec2 dir = s / max(r, 1e-4); // noise on the direction itself, so there is no seam where an angle wraps
  float n = noise(dir * 5.5 + uTime * .05) * .6 + noise(dir * 13. - uTime * .07) * .4;
  float shaft = smoothstep(.40, .78, n);
  float a = shaft * exp(-r * 1.25) * smoothstep(.05, .22, r) * smoothstep(-.12, .22, q.y);
  gl_FragColor = vec4(vec3(1., .46, .18) * a * .85 * uDawn, 1.);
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
  vec3 c = mix(vec3(.20, .20, .52), vec3(.50, .22, .85), uHeat);
  gl_FragColor = vec4(c * vA * mix(.07, 1., smoothstep(-.02, .32, q.y)) * smoothstep(.10, .55, length(q)) * (.55 + .7 * uStreak) * (1. - .8 * uDawn), 1.);
}`;

export function createEnvironment({ scene, layout }) {
  const root = new THREE.Group();
  scene.add(root);

  const shared = {
    uAspect: { value: 1.6 }, uAxis: { value: 0 }, uTime: { value: 0 }, uSpeed: { value: 0.3 }, uHeat: { value: 0 }, uDawn: { value: 0 },
    uScroll: { value: 0 }, uStreet: { value: 0 }, uRain: { value: 0 }, uStreak: { value: 0.3 },
  };
  const make = (vertexShader, fragmentShader, extra = {}) => new THREE.ShaderMaterial({ vertexShader, fragmentShader, uniforms: shared, ...extra });
  const add = (geo, mat, order) => {
    const m = new THREE.Mesh(geo, mat);
    m.frustumCulled = false;
    m.renderOrder = order;
    root.add(m);
    return m;
  };
  const additive = { transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, side: THREE.DoubleSide };

  // sky: one triangle over the whole screen, never banked
  const tri = new THREE.BufferGeometry();
  tri.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  const sky = new THREE.Mesh(tri, make(`varying vec4 vClip; void main() { gl_Position = vec4(position.xy, 1., 1.); ${CLIP} }`, SKY_FRAG, { depthTest: false, depthWrite: false }));
  sky.frustumCulled = false;
  sky.renderOrder = -100;
  scene.add(sky);

  // towers
  {
    const r = rng(7), pos = [], size = [], seed = [];
    const push = (x, bottom, topY, z, w, d, s, b = 0) => { pos.push(x, (bottom + topY) / 2, z); size.push(w, topY - bottom, d); seed.push(s, b); };
    for (const side of [-1, 1]) {
      for (let z = 0; z < LENGTH; ) { // front row: lower, broken up so the sky shows through
        const d = 26 + r() * 40, w = 26 + r() * 22, s = r();
        const topY = r() < 0.22 ? -20 + r() * 25 : 18 + r() ** 1.6 * 105;
        const x = side * (WALL + w / 2 + r() * 6);
        push(x, STREET, topY, z + d / 2, w, d, s);
        if (topY > 30 && r() < 0.75) push(x + side * w * 0.08, topY, topY + 12 + r() * 34, z + d / 2, w * 0.62, d * 0.6, s);
        if (topY > 60 && r() < 0.6) push(x, topY, topY + 40 + r() * 40, z + d / 2, 1.4, 1.4, s);
        z += d + (r() < 0.3 ? 18 + r() * 22 : 3);
      }
      for (let z = 10; z < LENGTH; ) { // second row
        const d = 40 + r() * 50, w = 44 + r() * 34, s = r(), x = side * (138 + r() * 34), topY = 70 + r() ** 1.3 * 190;
        push(x, STREET, topY, z + d / 2, w, d, s);
        if (r() < 0.6) push(x, topY, topY + 25 + r() * 50, z + d / 2, w * 0.55, d * 0.55, s);
        z += d + 14 + r() * 50;
      }
      for (let z = 30; z < LENGTH; ) { // skyline
        const d = 60 + r() * 60, w = 70 + r() * 50, x = side * (270 + r() * 110);
        push(x, STREET, 150 + r() * 260, z + d / 2, w, d, r());
        z += d + 60 + r() * 90;
      }
    }
    for (let z = 120, n = 0; z < LENGTH; z += 230 + r() * 120, n++) { // skybridges, always overhead
      const y = 44 + r() * 46;
      push(0, y, y + 5 + r() * 4, z, WALL * 2 + 30, 9 + r() * 8, 0.6 + r() * 0.4, 1);
    }
    add(instanced(new THREE.BoxGeometry(1, 1, 1), { aPos: [pos, 3], aSize: [size, 3], aSeed: [seed, 2] }, pos.length / 3), make(TOWER_VERT, TOWER_FRAG), -90);
  }

  // signs, standing out from the canyon walls to face the street
  {
    const r = rng(23), pos = [], size = [], look = [];
    for (const side of [-1, 1]) for (let z = 20; z < LENGTH; z += 26 + r() * 34) {
      const big = r() < 0.2, tall = r() < 0.7;
      const w = big ? 20 + r() * 10 : tall ? 5 + r() * 4 : 13 + r() * 9;
      const h = big ? 28 + r() * 16 : tall ? 20 + r() * 20 : 5 + r() * 4;
      pos.push(side * (WALL + 2 - w / 2), big ? 26 + r() * 34 : -6 + r() * 60, z);
      size.push(w, h);
      look.push(r(), r(), big ? 3 : tall ? 1 : Math.round(w / h), big ? 0.5 + r() * 0.5 : r() * 0.7);
    }
    add(instanced(new THREE.PlaneGeometry(1, 1), { aPos: [pos, 3], aSize: [size, 2], aLook: [look, 4] }, pos.length / 3),
      make(SIGN_VERT, SIGN_FRAG, { transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor }), -80);
  }

  // traffic: a few busy lanes per side plus the road far below
  {
    const r = rng(41), pos = [], lane = [];
    const lanes = [];
    for (const side of [-1, 1]) {
      lanes.push([side * 34, 24, side, 46], [side * 44, 40, -side, 34], [side * 50, 9, side, 34], [side * 38, -22, -side, 34], [side * 52, -40, side, 30]);
      lanes.push([side * 11, STREET + 3, side, 40], [side * 33, STREET + 3, side, 36]);
    }
    for (const [x, y, dir, n] of lanes) for (let i = 0; i < n; i++) {
      pos.push(x + (r() - 0.5) * 3, y + (r() - 0.5) * 2, r() * LENGTH);
      lane.push(dir > 0 ? -30 - r() * 14 : 60 + r() * 30, 7 + r() * 9, dir > 0 ? 0 : 1);
    }
    add(instanced(new THREE.PlaneGeometry(1, 1), { aPos: [pos, 3], aLane: [lane, 3] }, pos.length / 3), make(CAR_VERT, CAR_FRAG, additive), -70);
  }

  // street
  {
    const g = new THREE.BufferGeometry();
    const w = 420, f = -2600, n = 5;
    g.setAttribute('position', new THREE.Float32BufferAttribute([-w, STREET, n, w, STREET, n, w, STREET, f, -w, STREET, f], 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    add(g, make(STREET_VERT, STREET_FRAG, { side: THREE.DoubleSide }), -95);
  }

  // rain. Every drop stays further from the view axis than any ship, so none crosses one.
  let rain;
  {
    const r = rng(77), pos = [], drop = [];
    for (let i = 0; i < 410; i++) {
      const d = [r() * Math.PI * 2, 15 + r() ** 0.7 * 60, r() * 260, 0.7 + r() * 0.6];
      for (const end of [0, 1]) { pos.push(end, 0, 0); drop.push(...d); }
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
  const rays = new THREE.Mesh(tri, make(`varying vec4 vClip; void main() { vec4 d = projectionMatrix * vec4(0., 0., -9., 1.); gl_Position = vec4(position.xy, d.z / d.w, 1.); ${CLIP} }`, RAY_FRAG, additive));
  rays.frustumCulled = false;
  rays.renderOrder = -50;
  rays.visible = false;
  scene.add(rays);

  let dawn = 0, dawning = false, bank = 0;
  const env = {
    resize(l) { shared.uAspect.value = l.width / l.height; shared.uAxis.value = 1 - 2 * (l.vanish.y / l.height); },
    celebrate() { dawning = true; },
    update(dt, t, s) {
      if (s.phase === 'intro' || s.phase === 'ready') dawning = false;
      dawn = Math.max(0, Math.min(1, dawn + (dawning ? dt / 2 : -dt / 0.7)));
      const v = 70 + 250 * s.speed + 110 * s.heat;
      shared.uTime.value = t;
      shared.uSpeed.value = s.speed;
      shared.uHeat.value += (s.heat - shared.uHeat.value) * Math.min(1, dt * 2.5);
      shared.uDawn.value = dawn * dawn * (3 - 2 * dawn);
      rays.visible = dawn > 0;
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
