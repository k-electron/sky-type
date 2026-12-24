import * as THREE from 'three';
import { FOV, muzzle } from '../layout.js';

// The pilot's side of the glass. Everything here is real geometry placed by unprojecting
// screen points, so the frame closes around the HUD at any aspect ratio. The window in the
// frame is cut wide of the keyboard, the text strip and every ship's path.

const FRAME_D = 6.4; // beyond the muzzles (depth 5), nearer than shoot range (12)
const FRAME_T = 0.32, FRAME_B = 0.04;
const TAN = Math.tan((FOV * Math.PI) / 360);

const hullVert = /* glsl */ `
varying vec3 vN; varying vec3 vP; varying vec3 vL;
void main() {
  vec4 p = modelMatrix * vec4(position, 1.);
  vP = p.xyz; vL = position; vN = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * p;
}`;

// Lit by its own fixed rig instead of scene lights, so the cockpit cannot change how ships look:
// city glow through the windscreen, cool fill from above, passing signs, and gun flash.
const hullFrag = /* glsl */ `
uniform vec3 uBase; uniform float uPass, uHeat, uDawn, uFlashL, uFlashR, uGloss, uRib; uniform vec3 uMuzzle;
varying vec3 vN; varying vec3 vP; varying vec3 vL;
float h(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
vec3 lamp(vec3 n, vec3 v, vec3 at, vec3 col, float fall) {
  vec3 d = at - vP; float r = length(d); d /= r;
  float diff = max(dot(n, d), 0.), spec = pow(max(dot(n, normalize(d + v)), 0.), 38.) * uGloss;
  return col * (diff * uBase * 4. + spec * .5) / (1. + r * r * fall);
}
void main() {
  vec3 n = vN / max(length(vN), 1e-4), v = normalize(-vP);
  if (!gl_FrontFacing) n = -n;
  // panel seams and scuffs
  vec2 g = vL.xy * 1.9; vec2 f = abs(fract(g) - .5); vec2 w = fwidth(g);
  float seam = 1. - min(smoothstep(0., w.x * 1.4, .5 - f.x), smoothstep(0., w.y * 1.4, .5 - f.y));
  float plate = h(floor(g));
  vec3 base = uBase * (.75 + .5 * plate) * (1. - .55 * seam);
  float up = n.y * .5 + .5;
  vec3 c = base * mix(vec3(.30, .10, .42), vec3(.30, .38, 1.05), up) * 1.5;
  // structural ribs across the thickness of the frame
  float rib = smoothstep(.30, .36, abs(fract((vL.x + vL.y) * 1.25) - .5));
  c *= 1. - .38 * uRib * (1. - rib);
  vec3 city = mix(vec3(.85, .10, .72), vec3(1.6, .75, .38), uDawn);
  c += lamp(n, v, vec3(0., 1.2, -17.), city * (.52 + .25 * uHeat + .45 * uDawn), .006);
  // light from signs sliding back over the hull as they pass
  float band = pow(max(0., .5 + .5 * sin(uPass - vP.z * .55 + clamp(vP.x * .6, -1., 1.) * 1.3)), 7.);
  c += lamp(n, v, vec3(clamp(vP.x * .6, -1., 1.) * 1.5, 3.5, -8.), vec3(.32, .30, 1.) * band * 2.2, .02);
  c += lamp(n, v, vec3(-uMuzzle.x, uMuzzle.y, uMuzzle.z - .6), vec3(.75, .85, 1.) * uFlashL * 5., .55);
  c += lamp(n, v, vec3(uMuzzle.x, uMuzzle.y, uMuzzle.z - .6), vec3(.75, .85, 1.) * uFlashR * 5., .55);
  float rim = pow(clamp(1. - dot(n, v), 0., 1.), 4.);
  c += city * rim * .045;
  gl_FragColor = vec4(c, 1.);
}`;

const trimFrag = /* glsl */ `
uniform vec3 uColor; uniform float uHeat, uDawn, uTime;
varying vec3 vL;
void main() {
  float flow = pow(max(0., .5 + .5 * sin(vL.x * 1.1 + vL.y * 2.2 - uTime * 2.2)), 10.);
  gl_FragColor = vec4(uColor * (.55 + .35 * uHeat + flow * (.5 + 1.1 * uHeat)) * (1. - .3 * uDawn), 1.);
}`;

const screenFrag = /* glsl */ `
uniform float uTime, uHeat; uniform float uKind; varying vec2 vUv;
float h(float n) { return fract(sin(n * 91.3458) * 47453.5453); }
void main() {
  vec2 u = vUv; vec3 ink = vec3(.10, .16, .62); float a = 0.;
  vec2 fw = fwidth(u);
  if (uKind < .5) { // spectrum
    float i = floor(u.x * 14.), v = .12 + (.35 + .5 * uHeat) * abs(sin(uTime * (1.5 + h(i) * 3.) + i)) * h(i + 3.);
    a = step(abs(fract(u.x * 14.) - .5), .32) * step(u.y, v + .08) * step(.08, u.y) * step(.25, fract(u.y * 16.));
  } else if (uKind < 1.5) { // attitude contours
    vec2 p = (u - .5) * vec2(2., 1.6); float r = length(p);
    a = (1. - smoothstep(0., fw.y * 3.5, abs(r - .6))) + (1. - smoothstep(0., fw.y * 3.5, abs(r - .34))) * .6;
    float ang = atan(p.y, p.x) - uTime * 1.3;
    a += step(r, .6) * pow(clamp(fract(-ang / 6.2832), 0., 1.), 5.) * .7;
  } else { // log lines
    float row = floor(u.y * 9. + floor(uTime * 1.6)); float len = .25 + .65 * h(row);
    a = step(abs(fract(u.y * 9.) - .5), .2) * step(.08, u.x) * step(u.x, len) * step(.35, h(floor(u.x * 26.) + row * 7.));
    ink = vec3(.30, .10, .62);
  }
  vec2 e = min(u, 1. - u);
  float edge = 1. - smoothstep(0., 1., min(e.x / fw.x, e.y / fw.y) * .5);
  gl_FragColor = vec4(vec3(.004, .005, .018) + ink * (a * .62 + edge * .35) * (.85 + .15 * sin(u.y * 180.)), 1.);
}`;

export function createCockpit({ scene, layout }) {
  const root = new THREE.Group();
  scene.add(root);
  const u = {
    uPass: { value: 0 }, uHeat: { value: 0 }, uDawn: { value: 0 }, uTime: { value: 0 },
    uFlashL: { value: 0 }, uFlashR: { value: 0 }, uMuzzle: { value: new THREE.Vector3(4, -0.6, -5) },
  };
  const hull = (color, gloss, ribs = 0) => new THREE.ShaderMaterial({ vertexShader: hullVert, fragmentShader: hullFrag, uniforms: { ...u, uBase: { value: new THREE.Color(color) }, uGloss: { value: gloss }, uRib: { value: ribs } } });
  const frameMat = hull(0x1a1830, 0.5, 1);
  const consoleMat = hull(0x15142a, 0.8, 0);
  const gunMat = hull(0x3d3d5a, 2.4);
  const local = 'varying vec3 vL; void main() { vL = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }';
  const trim = (r, g, b) => new THREE.ShaderMaterial({ vertexShader: local, fragmentShader: trimFrag, uniforms: { ...u, uColor: { value: new THREE.Color(r, g, b) } } });
  const violet = trim(0.34, 0.10, 0.95);
  const magenta = trim(0.85, 0.05, 0.48);
  const uvVert = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }';
  const screens = [0, 1, 2].map((k) => new THREE.ShaderMaterial({ vertexShader: uvVert, fragmentShader: screenFrag, uniforms: { ...u, uKind: { value: k } }, side: THREE.DoubleSide }));
  const heatMats = { L: new THREE.MeshBasicMaterial({ color: 0x000000 }), R: new THREE.MeshBasicMaterial({ color: 0x000000 }) };

  const guns = { L: null, R: null };
  const kick = { L: 0, R: 0 };
  let l = layout;

  // px on screen -> point at depth d
  const at = (x, y, d) => {
    const k = (2 * d * TAN) / l.height;
    return new THREE.Vector3((x - l.width / 2) * k, (l.height / 2 - y) * k, -d);
  };
  const add = (geo, mat, parent = root) => { const m = new THREE.Mesh(geo, mat); m.frustumCulled = false; parent.add(m); return m; };

  /** Trim: a thin tube following a polyline. */
  function wire(points, r, mat, parent) {
    const path = new THREE.CurvePath();
    for (let i = 1; i < points.length; i++) path.add(new THREE.LineCurve3(points[i - 1], points[i]));
    add(new THREE.TubeGeometry(path, points.length * 14, r, 5), mat, parent);
  }

  /** Solid slab from a screen-space outline, optionally with a window cut out. Front face at depth d. */
  function slab(outline, d, thick, bevel, mat, hole) {
    const flat = (at_) => (p) => { const v = at(p[0], p[1], at_); return new THREE.Vector2(v.x, v.y); };
    const shape = new THREE.Shape(outline.map(flat(d)));
    // the far edge of a window is what limits the view, so that is the edge laid out in px
    if (hole) shape.holes.push(new THREE.Path(hole.map(flat(d + thick + 2 * bevel))));
    const g = new THREE.ExtrudeGeometry(shape, { depth: thick, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelOffset: -bevel, bevelSegments: 2 });
    g.translate(0, 0, -d - thick);
    return add(g, mat);
  }

  function build() {
    root.traverse((o) => o.geometry?.dispose());
    root.clear();
    const { width: W, height: H, board, u: key } = l;
    const mid = W / 2;
    const bl = board.left, bb = board.top + board.h;
    const s = Math.min(key, W / 22); // matches the overlay's text unit
    const mirror = (pts) => pts.map(([x, y]) => [W - x, y]);

    // Windscreen. Corner housings sit behind the two stats; the brow clears the strip.
    const side = W * 0.034;
    const left = [
      [mid, H * 0.03], [s * 4.9, H * 0.03], [s * 3.9, s * 1.95], [side + s * 0.9, s * 1.95], [side, s * 3.0],
      [side, H * 0.66], [bl - key * 1.15, H * 0.885], [bl - key * 0.55, bb + H * 0.012], [mid, bb + H * 0.012],
    ];
    const right = mirror(left).reverse();
    const win = [...left, ...right.slice(1, -1)];
    const m = W * 0.25;
    slab([[-m, -m], [W + m, -m], [W + m, H + m], [-m, H + m]], FRAME_D, FRAME_T, FRAME_B, frameMat, win);
    const line = (pts, d, r, mat) => wire(pts.map(([x, y]) => at(x, y, d)), r, mat);
    const back = FRAME_D + FRAME_T + 2 * FRAME_B;
    const rimLine = (pts, r, mat) => wire(pts.map(([x, y]) => { const v = at(x, y, back); v.z = -FRAME_D + 0.02; return v; }), r, mat);
    const inset = left.slice(1, 6), low = left.slice(5);
    for (const f of [(p) => p, mirror]) {
      rimLine(f(inset), 0.010, violet);
      rimLine(f(low), 0.012, magenta);
    }

    // Side consoles: angled blocks that step out of the frame below the guns.
    for (const [f, sign] of [[(p) => p, -1], [mirror, 1]]) {
      const gap = bl - key * 1.5;
      const top = H * 0.795;
      const o = [[-W * 0.1, H * 0.70], [W * 0.012, H * 0.70], [Math.max(W * 0.03, gap * 0.45), top], [gap, H * 0.925], [gap + key * 0.35, H * 1.1], [-W * 0.1, H * 1.1]];
      slab(sign < 0 ? o : f(o).reverse(), 5.6, 0.5, 0.05, consoleMat);
      line(f(o.slice(1, 5)), 5.5, 0.008, violet);
      const sw = gap * 0.42, sh = H * 0.075;
      const quad = (x, y, w, h, mat) => {
        const a = f([[x, y]])[0];
        const k = (2 * 5.5 * TAN) / H;
        const p = add(new THREE.PlaneGeometry(w * k, h * k), mat);
        p.position.copy(at(a[0], a[1], 5.5));
        return p;
      };
      if (gap > W * 0.05) {
        quad(gap * 0.33, H * 0.893, sw, sh, screens[sign < 0 ? 0 : 1]);
        quad(gap * 0.33 + sw * 0.5 + gap * 0.12, H * 0.925, gap * 0.14, sh * 0.5, screens[2]);
        for (let i = 0; i < 4; i++) { // toggles
          const a = f([[gap * (0.16 + i * 0.13), H * 0.962]])[0];
          const b = add(new THREE.CylinderGeometry(0.030, 0.038, 0.12, 10), gunMat);
          b.position.copy(at(a[0], a[1], 5.46));
          b.rotation.x = Math.PI / 2 - 0.5;
        }
      }
    }

    // Dashboard lip below the keyboard: a rounded rail the projector sits in.
    {
      const a = at(bl - key * 0.2, bb + H * 0.031, 5.4), b = at(W - bl + key * 0.2, bb + H * 0.031, 5.4);
      const rail = add(new THREE.CapsuleGeometry(0.055, b.x - a.x, 4, 10), gunMat);
      rail.rotation.z = Math.PI / 2;
      rail.position.set(0, a.y, a.z);
      wire([at(bl, bb + H * 0.0175, 5.35), at(W - bl, bb + H * 0.0175, 5.35)], 0.0065, violet);
    }

    // Wing cannons. The tip is exactly the muzzle the lasers leave from.
    for (const hand of ['L', 'R']) {
      const tip = new THREE.Vector3().copy(muzzle(l, hand));
      const sx = hand === 'L' ? -1 : 1;
      const k = 5 * TAN;
      const tail = new THREE.Vector3(tip.x + sx * k * 0.20, tip.y - k * 0.34, tip.z + 1.1);
      const g = new THREE.Group();
      g.position.copy(tip);
      g.lookAt(tail); // local +z runs back along the barrel
      const len = tip.distanceTo(tail);
      const G = 1.75; // calibre
      const ring = (r1, r2, h, z, mat, seg = 14) => { const c = add(new THREE.CylinderGeometry(r2 * G, r1 * G, h, seg), mat, g); c.rotation.x = Math.PI / 2; c.position.z = z; return c; };
      ring(0.052, 0.052, 0.10, 0.05, gunMat);
      ring(0.034, 0.034, 0.012, -0.004, heatMats[hand]); // bore
      ring(0.034, 0.042, 0.62, 0.40, gunMat);
      for (let i = 0; i < 4; i++) ring(0.060, 0.060, 0.028, 0.20 + i * 0.085, i % 2 ? heatMats[hand] : gunMat);
      ring(0.085, 0.13, 0.30, 0.80, consoleMat, 8);
      ring(0.13, 0.15, len, 0.92 + len / 2, consoleMat, 8);
      const fin = add(new THREE.BoxGeometry(0.03, 0.17, 0.62), gunMat, g);
      fin.position.set(0, 0.28, 1.1);
      const glow = add(new THREE.BoxGeometry(0.012, 0.012, 0.6), magenta, g);
      glow.position.set(0, 0.372, 1.1);
      g.userData = { tip, back: tail.clone().sub(tip).normalize() };
      guns[hand] = g;
      root.add(g);
    }
    u.uMuzzle.value.copy(muzzle(l, 'R'));
  }

  const cockpit = {
    resize(next) { l = next; build(); },
    recoil(hand) { kick[hand] = 1; },
    update(dt, t, s) {
      u.uTime.value = t;
      u.uPass.value += dt * (1.2 + 5 * s.speed + 2 * s.heat);
      u.uHeat.value += (s.heat - u.uHeat.value) * Math.min(1, dt * 3);
      u.uDawn.value += ((s.phase === 'done' ? 1 : 0) - u.uDawn.value) * Math.min(1, dt * 1.6);
      for (const h of ['L', 'R']) {
        kick[h] *= Math.exp(-dt / 0.032);
        if (kick[h] < 0.004) kick[h] = 0;
        const g = guns[h];
        g.position.copy(g.userData.tip).addScaledVector(g.userData.back, kick[h] * 0.19);
        u['uFlash' + h].value = kick[h];
        const m = heatMats[h].color, k = kick[h];
        m.setRGB(0.16 + 1.6 * k, 0.07 + 1.1 * k, 0.60 + 1.7 * k);
      }
    },
  };
  build();
  return cockpit;
}
