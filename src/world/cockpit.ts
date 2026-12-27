import * as THREE from 'three';
import { FOV, type Hand, type Layout, muzzle } from '../layout.ts';
import type { FrameState, Stage } from './types.ts';

// The pilot's side of the glass: one smooth dark shell around a visor-shaped window, and two
// slim guns. Its outline is laid out in screen px and unprojected, so it closes around the HUD
// at any aspect ratio and stays clear of the keyboard, the text strip and every ship's path.
// Greys only: saturated colour belongs to keys, ships and lasers.

const TAN = Math.tan((FOV * Math.PI) / 360);
const AROUND = 320; // samples round the window

/** A gun, muzzle at its origin, remembering where it rests and which way it kicks. */
interface Gun extends THREE.Group {
  userData: { tip: THREE.Vector3; back: THREE.Vector3 };
}

// Cross-section of the shell, from the edge of the glass outwards: [offset in text units, depth].
// A rounded lip, a flat, one shallow step, then a slow sweep back past the pilot.
// The shell stays beyond the muzzles (depth 5) and nearer than shoot range (12).
const PROFILE = [
  [0, 7.3],
  [0, 6.95],
  [0.008, 6.72],
  [0.03, 6.56],
  [0.07, 6.46],
  [0.12, 6.41],
  [0.18, 6.4],
  [0.27, 6.39],
  [0.31, 6.37],
  [0.35, 6.31],
  [0.4, 6.27],
  [0.6, 6.25],
  [1.2, 6.2],
  [2.2, 6.08],
  [4, 5.9],
  [9, 5.6],
  [26, 5.3],
];

const vert = /* glsl */ `
attribute vec2 aAt; // offset from the glass in text units, height on screen from 0 (bottom) to 1
varying vec3 vN; varying vec3 vP; varying vec2 vAt;
void main() {
  vec4 p = modelMatrix * vec4(position, 1.);
  vP = p.xyz; vAt = aAt; vN = mat3(modelMatrix) * normal;
  gl_Position = projectionMatrix * viewMatrix * p;
}`;

// Its own fixed light instead of scene lights, so the cockpit cannot change how ships look.
const frag = /* glsl */ `
uniform vec3 uBase, uMuzzle; uniform float uPass, uHeat, uDawn, uFlashL, uFlashR, uGloss, uShell;
varying vec3 vN; varying vec3 vP; varying vec2 vAt;
vec3 lamp(vec3 n, vec3 v, vec3 at, vec3 col, float drop) {
  vec3 d = at - vP; float r = length(d); d /= r;
  float wrap = max(dot(n, d) * .75 + .25, 0.); // satin: light rolls round the form with no hard edge
  float sheen = pow(max(dot(n, normalize(d + v)), 0.), 14.) * uGloss;
  return col * (wrap * wrap * uBase + sheen * .035) / (1. + r * r * drop);
}
void main() {
  vec3 n = normalize(vN), v = normalize(-vP);
  if (dot(n, v) < 0.) n = -n;
  vec3 city = mix(vec3(.80, .92, 1.10), vec3(1.45, 1.02, .72), uDawn);
  vec3 c = uBase * vec3(.92, .98, 1.10) * (.16 + .16 * (n.y * .5 + .5));
  c += lamp(n, v, vec3(0., 2.6, -15.), city * (2.4 + .5 * uHeat + 1.2 * uDawn), .004);
  // a passing building's light slides back along the shell now and then
  float band = pow(max(0., .5 + .5 * sin(uPass - vP.z * .5 + vP.y * .35)), 9.);
  c += lamp(n, v, vec3(sign(vP.x) * 1.2, 3., -8.), city * band * .8, .02);
  c += lamp(n, v, vec3(-uMuzzle.x, uMuzzle.y, uMuzzle.z - .5), vec3(1.) * uFlashL * 9., .8);
  c += lamp(n, v, vec3(uMuzzle.x, uMuzzle.y, uMuzzle.z - .5), vec3(1.) * uFlashR * 9., .8);
  float rim = pow(clamp(1. - dot(n, v), 0., 1.), 3.);
  c += city * rim * .020;
  // the one light on board: a hairline set into the step, gone before it reaches the keyboard
  float w = fwidth(vAt.x);
  float hair = (1. - smoothstep(.5, 1.4, abs(vAt.x - .33) / max(w, 1e-5))) * uShell;
  c += city * hair * smoothstep(.34, .72, vAt.y) * (1. - .75 * smoothstep(.9, .985, vAt.y)) * (.13 + .16 * uHeat);
  gl_FragColor = vec4(c, 1.);
}`;

export function createCockpit({ scene, layout }: Stage) {
  const root = new THREE.Group();
  scene.add(root);
  const u = {
    uPass: { value: 0 },
    uHeat: { value: 0 },
    uDawn: { value: 0 },
    uFlashL: { value: 0 },
    uFlashR: { value: 0 },
    uMuzzle: { value: new THREE.Vector3(4, -0.6, -5) },
  };
  const skin = (r: number, g: number, b: number, gloss: number, shell: number) =>
    new THREE.ShaderMaterial({
      vertexShader: vert,
      fragmentShader: frag,
      side: THREE.DoubleSide,
      uniforms: {
        ...u,
        uBase: { value: new THREE.Color(r, g, b) },
        uGloss: { value: gloss },
        uShell: { value: shell },
      },
    });
  const shellMat = skin(0.02, 0.022, 0.026, 0.7, 1);
  const gunMat = skin(0.105, 0.112, 0.126, 3.2, 0);
  const bores = {
    L: new THREE.MeshBasicMaterial({ color: 0 }),
    R: new THREE.MeshBasicMaterial({ color: 0 }),
  };

  const guns: Record<Hand, Gun | null> = { L: null, R: null }; // build() makes them
  const kick = { L: 0, R: 0 };
  let l = layout;

  /** px on screen -> point at depth d */
  const at = (x: number, y: number, d: number) => {
    const k = (2 * d * TAN) / l.height;
    return new THREE.Vector3((x - l.width / 2) * k, (l.vanish.y - y) * k, -d);
  };

  /** The window's left half in px, top centre to bottom centre. Convex, so offsets never cross. */
  function visor(s: number) {
    const { width: W, height: H, board, u: key } = l;
    const mid = W / 2,
      top = H * 0.02,
      side = W * 0.011,
      low = board.top + board.h;
    const V = (x: number, y: number) => new THREE.Vector2(x, y);
    const bend = (a: THREE.Vector2, b: THREE.Vector2, c: THREE.Vector2, d: THREE.Vector2) =>
      new THREE.CubicBezierCurve(a, b, c, d);
    // the corners cut in just far enough to stand behind the two stats
    const c = V(s * 2.95, s * 2.02),
      run = V(0.89, -0.45);
    const shoulder = V(side, Math.max(H * 0.4, s * 4.6)),
      hip = V(side, H * 0.62);
    const toe = V(board.left - key * 0.1, low + H * 0.013);
    const path = new THREE.CurvePath<THREE.Vector2>();
    path.add(
      bend(
        V(mid, top),
        V(mid - (mid - s * 6) * 0.9, top),
        c.clone().addScaledVector(run, s * 2.2),
        c,
      ),
    );
    path.add(bend(c, c.clone().addScaledVector(run, -s * 1.5), V(side, s * 3.6), shoulder));
    path.add(new THREE.LineCurve(shoulder, hip));
    path.add(
      bend(
        hip,
        V(side, H * 0.86),
        V(board.left - Math.max(key * 1.5, board.left * 0.42), low - H * 0.004),
        toe,
      ),
    );
    path.add(
      bend(
        toe,
        V(board.left + key * 2, low + H * 0.024),
        V(mid - key * 2, low + H * 0.026),
        V(mid, low + H * 0.026),
      ),
    );
    return path;
  }

  function shell(s: number) {
    const half = visor(s).getSpacedPoints(AROUND / 2); // top centre .. bottom centre
    const loop = [
      ...half,
      ...half
        .slice(1, -1)
        .reverse()
        .map((p) => new THREE.Vector2(l.width - p.x, p.y)),
    ];
    const n = loop.length,
      rows = PROFILE.length;
    const pos: number[] = [],
      look: number[] = [],
      index: number[] = [];
    loop.forEach((p, i) => {
      const a = loop[(i + n - 1) % n],
        b = loop[(i + 1) % n];
      const t = b.clone().sub(a).normalize();
      for (const [off, d] of PROFILE) {
        const o = off * s;
        const q = at(p.x + t.y * -o, p.y + t.x * o, d); // outward
        pos.push(q.x, q.y, q.z);
        look.push(off, 1 - p.y / l.height);
      }
      const j = ((i + 1) % n) * rows,
        k = i * rows;
      for (let r = 0; r < rows - 1; r++)
        index.push(k + r, k + r + 1, j + r, j + r, k + r + 1, j + r + 1);
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('aAt', new THREE.Float32BufferAttribute(look, 2));
    g.setIndex(index);
    g.computeVertexNormals();
    return g;
  }

  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, parent: THREE.Object3D = root) => {
    const m = new THREE.Mesh(geo, mat);
    m.frustumCulled = false;
    parent.add(m);
    return m;
  };

  // Radius along the barrel from the muzzle back, one turned piece.
  const BARREL = [
    [0.026, 0.0],
    [0.04, 0.006],
    [0.046, 0.03],
    [0.046, 0.15],
    [0.036, 0.19],
    [0.036, 0.62],
    [0.044, 0.72],
    [0.085, 0.98],
    [0.12, 1.35],
    [0.135, 1.9],
    [0.14, 4.5],
  ];

  function build() {
    root.traverse((o) => (o as Partial<THREE.Mesh>).geometry?.dispose()); // the meshes have one
    root.clear();
    const s = Math.min(l.u, l.width / 22); // matches the overlay's text unit
    add(shell(s), shellMat);
    // The tip is exactly the muzzle the lasers leave from.
    for (const hand of ['L', 'R'] as const) {
      const tip = new THREE.Vector3().copy(muzzle(l, hand));
      const out = hand === 'L' ? -1 : 1,
        k = 5 * TAN;
      const tail = new THREE.Vector3(tip.x + out * k * 0.22, tip.y - k * 0.26, tip.z + 1.2);
      const g = new THREE.Group() as Gun; // userData follows
      g.position.copy(tip);
      g.lookAt(tail); // local +z runs back along the barrel
      const turned = new THREE.LatheGeometry(
        BARREL.map(([r, z]) => new THREE.Vector2(r * 1.4, z)),
        28,
      );
      turned.rotateX(Math.PI / 2);
      add(turned, gunMat, g);
      add(
        new THREE.CircleGeometry(0.037, 20).rotateY(Math.PI).translate(0, 0, 0.002),
        bores[hand],
        g,
      );
      g.userData = { tip, back: tail.clone().sub(tip).normalize() };
      guns[hand] = g;
      root.add(g);
    }
    u.uMuzzle.value.copy(muzzle(l, 'R'));
  }

  const cockpit = {
    resize(next: Layout) {
      l = next;
      build();
    },
    recoil(hand: Hand) {
      kick[hand] = 1;
    },
    update(dt: number, _t: number, s: FrameState) {
      u.uPass.value += dt * (0.8 + 3 * s.speed + 1.2 * s.heat);
      u.uHeat.value += (s.heat - u.uHeat.value) * Math.min(1, dt * 3);
      u.uDawn.value +=
        ((s.phase === 'done' ? 1 - 0.75 * s.ascent.space : 0) - u.uDawn.value) *
        Math.min(1, dt * 1.6);
      for (const h of ['L', 'R'] as const) {
        kick[h] *= Math.exp(-dt / 0.032);
        if (kick[h] < 0.004) kick[h] = 0;
        const g = guns[h] as Gun,
          k = kick[h];
        g.position.copy(g.userData.tip).addScaledVector(g.userData.back, k * 0.07);
        u[`uFlash${h}`].value = k;
        bores[h].color.setRGB(0.05 + 1.5 * k, 0.055 + 1.5 * k, 0.065 + 1.5 * k);
      }
    },
  };
  build();
  return cockpit;
}
