import * as THREE from 'three';

// Enemy hulls, modelled in key units: x and y span exactly [-.5, .5] of the key at z = 0,
// +z points at the player. Everything ahead of z = 0 is tucked in far enough that
// perspective never pushes it past the z = 0 outline.
//
// aMat per face: 0 hull, 1 finger-hue trim, 2 eye (white-hot core), 3 windows.
// The upper left is where the key legend sits, so no variant puts light there.

export const CARRIER_HALF = 3.32; // carrier half length, in key heights

class Hull {
  constructor() { this.p = []; this.n = []; this.m = []; }

  tri(a, b, c, mat) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    for (const q of [a, b, c]) { this.p.push(...q); this.n.push(nx, ny, nz); this.m.push(mat); }
  }

  /** Join polygons (counter-clockwise seen from the front) from back to front, then cap the front. */
  loft(rings, mats, cap = 0) {
    for (let r = 0; r + 1 < rings.length; r++) {
      const [A, za] = rings[r], [B, zb] = rings[r + 1];
      for (let i = 0; i < A.length; i++) {
        const j = (i + 1) % A.length;
        const a = [...A[i], za], b = [...A[j], za], c = [...B[j], zb], d = [...B[i], zb];
        this.tri(a, b, c, mats[r] ?? 0);
        this.tri(a, c, d, mats[r] ?? 0);
      }
    }
    const [F, z] = rings.at(-1);
    for (let i = 1; i + 1 < F.length; i++) this.tri([...F[0], z], [...F[i], z], [...F[i + 1], z], cap);
    return this;
  }

  /** Same shape on both sides. fn gets a point mapper that keeps the winding right. */
  mirror(fn) {
    fn((poly) => poly);
    fn((poly) => poly.map(([x, y]) => [-x, y]).reverse());
    return this;
  }

  geometry(scaleX = 1) {
    const g = new THREE.BufferGeometry();
    if (scaleX !== 1) for (let i = 0; i < this.p.length; i += 3) { this.p[i] *= scaleX; this.n[i] /= scaleX; }
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('aMat', new THREE.Float32BufferAttribute(this.m, 1));
    g.computeBoundingSphere();
    return g;
  }
}

/** Rectangle with cut corners. */
const plate = (cx, cy, hw, hh, c) => [
  [cx + hw, cy + hh - c], [cx + hw - c, cy + hh], [cx - hw + c, cy + hh], [cx - hw, cy + hh - c],
  [cx - hw, cy - hh + c], [cx - hw + c, cy - hh], [cx + hw - c, cy - hh], [cx + hw, cy - hh + c],
];
const disc = (cx, cy, r, n = 8, sy = 1) => Array.from({ length: n }, (_, i) => {
  const a = ((i + 0.5) / n) * Math.PI * 2;
  return [cx + Math.cos(a) * r, cy + Math.sin(a) * r * sy];
});

function eye(h, x, y, r, z, n = 8, sy = 1) {
  h.loft([[disc(x, y, r * 1.45, n, sy), z - 0.1], [disc(x, y, r * 1.3, n, sy), z + 0.05], [disc(x, y, r, n, sy), z + 0.02]], [0, 1], 2);
}

/** Brute: a slab-faced ram with a wide glowing maw. */
function brute() {
  const h = new Hull();
  h.loft([[plate(0, 0, 0.34, 0.34, 0.12), -0.9], [plate(0, 0, 0.47, 0.47, 0.09), -0.16], [plate(0, 0, 0.5, 0.5, 0.09), 0], [plate(0, 0, 0.45, 0.45, 0.08), 0.1]], [0, 0, 1], 0);
  h.loft([[plate(0, 0.09, 0.36, 0.3, 0.1), 0.1], [plate(0, 0.1, 0.24, 0.2, 0.08), 0.34]], [0], 0);
  // jaw
  h.loft([[plate(0, -0.27, 0.34, 0.1, 0.05), 0.1], [plate(0, -0.27, 0.31, 0.075, 0.04), 0.26], [plate(0, -0.27, 0.25, 0.034, 0.02), 0.2]], [0, 1], 2);
  h.mirror((m) => h.loft([[m([[0.45, 0.02], [0.45, 0.2], [0.38, 0.2], [0.38, 0.02]]), 0.08], [m([[0.44, 0.04], [0.44, 0.18], [0.395, 0.18], [0.395, 0.04]]), 0.2]], [0], 0));
  return h.geometry();
}

/** Lancer: a slim cockpit slung between two tall blade panels. */
function lancer() {
  const h = new Hull();
  h.loft([[plate(0, 0, 0.3, 0.24, 0.1), -0.8], [plate(0, 0, 0.42, 0.44, 0.12), -0.1], [plate(0, 0, 0.39, 0.42, 0.14), 0.02]], [0, 0], 0);
  h.mirror((m) => {
    h.loft([[m(plate(0.43, 0, 0.04, 0.42, 0.03)), -0.6], [m(plate(0.43, 0, 0.07, 0.5, 0.05)), 0], [m(plate(0.425, 0, 0.05, 0.46, 0.04)), 0.16]], [0, 0], 0);
    h.loft([[m(plate(0.435, -0.12, 0.022, 0.3, 0.01)), 0.16], [m(plate(0.435, -0.12, 0.014, 0.28, 0.008)), 0.2]], [1], 1);
  });
  h.loft([[disc(0, 0, 0.3, 8), 0], [disc(0, 0, 0.25, 8), 0.24], [disc(0, 0.02, 0.15, 8), 0.4]], [0, 0], 0);
  eye(h, 0.03, -0.2, 0.095, 0.3, 6);
  return h.geometry();
}

/** Hornet: four claws reaching for the corners around a sunken core. */
function hornet() {
  const h = new Hull();
  h.loft([[plate(0, 0, 0.22, 0.22, 0.08), -1], [plate(0, 0, 0.43, 0.43, 0.2), -0.14], [plate(0, 0, 0.4, 0.4, 0.2), 0]], [0, 0], 0);
  const claw = (m, s) => {
    const y = (p) => (s > 0 ? p : p.map(([x, v]) => [x, -v]).reverse());
    h.loft([
      [m(y([[0.42, 0.16], [0.42, 0.42], [0.16, 0.42], [0.1, 0.1]])), -0.3],
      [m(y([[0.5, 0.13], [0.5, 0.42], [0.42, 0.5], [0.13, 0.5]])), 0],
      [m(y([[0.45, 0.17], [0.45, 0.4], [0.4, 0.45], [0.17, 0.45]])), 0.24],
    ], [0, s < 0 ? 1 : 0], 0);
  };
  h.mirror((m) => { claw(m, 1); claw(m, -1); });
  h.loft([[plate(0, 0.02, 0.2, 0.3, 0.1), 0], [plate(0, 0.05, 0.13, 0.2, 0.08), 0.3]], [0], 0);
  eye(h, 0, -0.17, 0.1, 0.26, 4, 0.8);
  // right-hand sensor bar, clear of the legend
  h.loft([[plate(0.29, 0.02, 0.06, 0.03, 0.01), 0], [plate(0.29, 0.02, 0.045, 0.018, 0.008), 0.14]], [1], 1);
  return h.geometry();
}

/** Carrier for the space bar: bow command block, gun decks and wingtip nacelles. */
function carrier() {
  const h = new Hull();
  const L = CARRIER_HALF;
  h.loft([[plate(0, 0, L * 0.62, 0.2, 0.1), -1.6], [plate(0, 0, L - 0.2, 0.36, 0.16), -0.2], [plate(0, 0, L - 0.22, 0.4, 0.18), 0], [plate(0, 0, L - 0.42, 0.24, 0.1), 0.18]], [0, 1, 3], 0);
  // keel light runs the length of the ship
  h.loft([[plate(0, -0.05, L - 0.7, 0.05, 0.02), 0.16], [plate(0, -0.05, L - 0.74, 0.026, 0.012), 0.24]], [0], 1);
  // command block
  h.loft([[plate(0, 0, 0.72, 0.5, 0.14), -0.3], [plate(0, 0, 0.7, 0.5, 0.14), 0], [plate(0, 0.02, 0.5, 0.36, 0.12), 0.42]], [0, 0], 0);
  h.loft([[plate(0, -0.08, 0.36, 0.12, 0.05), 0.4], [plate(0, -0.08, 0.33, 0.09, 0.04), 0.5], [plate(0, -0.08, 0.27, 0.045, 0.02), 0.46]], [0, 1], 2);
  h.mirror((m) => {
    // nacelle
    h.loft([[m(plate(L - 0.26, 0, 0.18, 0.4, 0.12)), -0.9], [m(plate(L - 0.24, 0, 0.24, 0.5, 0.12)), 0], [m(plate(L - 0.26, 0, 0.18, 0.4, 0.1)), 0.2]], [0, 1], 0);
    h.loft([[m(disc(L - 0.28, 0, 0.15, 8)), 0.18], [m(disc(L - 0.28, 0, 0.12, 8)), 0.27], [m(disc(L - 0.28, 0, 0.075, 8)), 0.22]], [0, 1], 2);
    // gun decks
    for (const x of [1.18, 2.02]) {
      h.loft([[m(plate(x, 0.04, 0.32, 0.42, 0.12)), -0.1], [m(plate(x, 0.04, 0.3, 0.4, 0.12)), 0.1], [m(plate(x, 0.08, 0.2, 0.24, 0.08)), 0.32]], [0, 0], 0);
      h.loft([[m(plate(x, -0.2, 0.18, 0.05, 0.02)), 0.1], [m(plate(x, -0.2, 0.15, 0.03, 0.01)), 0.28]], [0], 1);
    }
  });
  return h.geometry(0.5 / L);
}

export const buildHulls = () => ({ small: [brute(), lancer(), hornet()], wide: carrier() });
