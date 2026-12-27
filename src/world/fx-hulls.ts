import * as THREE from 'three';

// Enemy hulls, modelled in key units: x and y span exactly [-.5, .5] of the key at z = 0,
// +z points at the player. Everything ahead of z = 0 is tucked in far enough that
// perspective never pushes it past the z = 0 outline.
//
// aMat per face: 0 hull, 1 finger-hue trim, 2 eye (white-hot core), 3 windows.
// The upper left is where the key legend sits, so no variant puts light there.

export const CARRIER_HALF = 3.32; // carrier half length, in key heights

type Point = [x: number, y: number];
type Vec3 = [x: number, y: number, z: number];
/** A polygon at one depth, or swept: a depth for each of its points. */
type Depth = number | ((x: number, y: number) => number);
type Ring = [poly: Point[], z: Depth];
/** Maps a polygon to one side of the ship, or the other. */
type Side = (poly: Point[]) => Point[];
/** A vertex of the break-up: position, normal, aMat, and how close it is to a cut. */
type Vert = number[];
type Tri = Vert[];

/** A hull's geometry. Its attributes are plain buffers, never interleaved. */
type HullGeometry = THREE.BufferGeometry<Record<string, THREE.BufferAttribute>>;

export interface HullShapes {
  whole: HullGeometry;
  wreck: HullGeometry;
}

class Hull {
  // `declare`: the constructor assigns these, and a plain field would define each as undefined first.
  declare p: number[];
  declare n: number[];
  declare m: number[];
  declare part: number[];
  declare parts: number;

  constructor() {
    this.p = [];
    this.n = [];
    this.m = [];
    this.part = [];
    this.parts = 0;
  }

  tri(a: Vec3, b: Vec3, c: Vec3, mat: number) {
    const ux = b[0] - a[0],
      uy = b[1] - a[1],
      uz = b[2] - a[2];
    const vx = c[0] - a[0],
      vy = c[1] - a[1],
      vz = c[2] - a[2];
    let nx = uy * vz - uz * vy,
      ny = uz * vx - ux * vz,
      nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l;
    ny /= l;
    nz /= l;
    for (const q of [a, b, c]) {
      this.p.push(...q);
      this.n.push(nx, ny, nz);
      this.m.push(mat);
      this.part.push(this.parts);
    }
  }

  /** Join polygons (counter-clockwise seen from the front) from back to front, then cap the front. */
  loft(rings: Ring[], mats: number[], cap = 0) {
    this.parts++; // every loft is a part of its own when the ship breaks up
    // a ring's depth is a number, or a function of x and y for swept shapes
    const at = ([x, y]: Point, z: Depth): Vec3 => [x, y, typeof z === 'function' ? z(x, y) : z];
    for (let r = 0; r + 1 < rings.length; r++) {
      const [A, za] = rings[r],
        [B, zb] = rings[r + 1];
      for (let i = 0; i < A.length; i++) {
        const j = (i + 1) % A.length;
        const a = at(A[i], za),
          b = at(A[j], za),
          c = at(B[j], zb),
          d = at(B[i], zb);
        this.tri(a, b, c, mats[r] ?? 0);
        this.tri(a, c, d, mats[r] ?? 0);
      }
    }
    const [F, z] = rings.at(-1) as Ring;
    for (let i = 1; i + 1 < F.length; i++) this.tri(at(F[0], z), at(F[i], z), at(F[i + 1], z), cap);
    return this;
  }

  /** Same shape on both sides. fn gets a point mapper that keeps the winding right. */
  mirror(fn: (m: Side) => void) {
    fn((poly) => poly);
    fn((poly) => poly.map(([x, y]): Point => [-x, y]).reverse());
    return this;
  }

  /**
   * The same ship in pieces, for the break-up: its own parts, with any longer than `limit` cut
   * across. Built before geometry(), in the hull's own units. aPivot is the middle of the piece,
   * aBit three random numbers per piece and how close a point is to a cut, where metal glows.
   */
  wreck(limit: number) {
    const parts = new Map<number, Tri[]>();
    for (let t = 0; t < this.m.length; t += 3) {
      const verts = [0, 1, 2].map((k) => [
        ...this.p.slice((t + k) * 3, (t + k) * 3 + 3),
        ...this.n.slice((t + k) * 3, (t + k) * 3 + 3),
        this.m[t],
        0,
      ]);
      if (!parts.has(this.part[t])) parts.set(this.part[t], []);
      (parts.get(this.part[t]) as Tri[]).push(verts);
    }
    let seed = 7;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const pieces: Tri[][] = [];
    const cut = (tris: Tri[]) => {
      const span = [0, 1].map((k) => {
        const v = tris.flat().map((q) => q[k]);
        return [Math.min(...v), Math.max(...v)];
      });
      const axis = span[0][1] - span[0][0] > span[1][1] - span[1][0] ? 0 : 1,
        [lo, hi] = span[axis];
      if (hi - lo <= limit) {
        pieces.push(tris);
        return;
      }
      // a slightly crooked plane near the middle, so nothing breaks off square
      const at = lo + (hi - lo) * (0.42 + 0.16 * rnd()),
        tilt = (rnd() - 0.5) * 0.7,
        mid = (span[1 - axis][0] + span[1 - axis][1]) / 2;
      const side = (q: Vert) => q[axis] - at - (q[1 - axis] - mid) * tilt;
      const halves: [Tri[], Tri[]] = [[], []];
      for (const tri of tris)
        for (const s of [0, 1]) {
          const kept: Vert[] = [];
          tri.forEach((a, k) => {
            const b = tri[(k + 1) % 3],
              da = side(a) * (s ? 1 : -1),
              db = side(b) * (s ? 1 : -1);
            if (da >= 0) kept.push(a);
            if (da >= 0 !== db >= 0)
              kept.push([...a.map((v, j) => v + (b[j] - v) * (da / (da - db))).slice(0, 7), 1]);
          });
          for (let k = 1; k + 1 < kept.length; k++) halves[s].push([kept[0], kept[k], kept[k + 1]]);
        }
      for (const h of halves) if (h.length) cut(h);
    };
    for (const tris of parts.values()) cut(tris);
    const out: Record<'position' | 'normal' | 'aMat' | 'aPivot' | 'aBit', number[]> = {
      position: [],
      normal: [],
      aMat: [],
      aPivot: [],
      aBit: [],
    };
    for (const tris of pieces) {
      const all = tris.flat(),
        pivot = [0, 1, 2].map((k) => {
          const v = all.map((q) => q[k]);
          return (Math.min(...v) + Math.max(...v)) / 2;
        });
      const bit = [rnd(), rnd(), rnd()];
      for (const q of all) {
        out.position.push(q[0], q[1], q[2]);
        out.normal.push(q[3], q[4], q[5]);
        out.aMat.push(q[6]);
        out.aPivot.push(...pivot);
        out.aBit.push(...bit, q[7]);
      }
    }
    const g: HullGeometry = new THREE.BufferGeometry();
    for (const [name, list] of Object.entries(out))
      g.setAttribute(
        name,
        new THREE.Float32BufferAttribute(
          list,
          ({ aMat: 1, aBit: 4 } as Record<string, number | undefined>)[name] ?? 3,
        ),
      );
    g.userData.pieces = pieces.length;
    return g;
  }

  geometry(scaleX = 1) {
    const g: HullGeometry = new THREE.BufferGeometry();
    if (scaleX !== 1)
      for (let i = 0; i < this.p.length; i += 3) {
        this.p[i] *= scaleX;
        this.n[i] /= scaleX;
      }
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('aMat', new THREE.Float32BufferAttribute(this.m, 1));
    g.computeBoundingSphere();
    return g;
  }
}

/** Rectangle with cut corners. */
const plate = (cx: number, cy: number, hw: number, hh: number, c: number): Point[] => [
  [cx + hw, cy + hh - c],
  [cx + hw - c, cy + hh],
  [cx - hw + c, cy + hh],
  [cx - hw, cy + hh - c],
  [cx - hw, cy - hh + c],
  [cx - hw + c, cy - hh],
  [cx + hw - c, cy - hh],
  [cx + hw, cy - hh + c],
];
const disc = (cx: number, cy: number, r: number, n = 8, sy = 1) =>
  Array.from({ length: n }, (_, i): Point => {
    const a = ((i + 0.5) / n) * Math.PI * 2;
    return [cx + Math.cos(a) * r, cy + Math.sin(a) * r * sy];
  });

function eye(h: Hull, x: number, y: number, r: number, z: number, n = 8, sy = 1) {
  h.loft(
    [
      [disc(x, y, r * 1.45, n, sy), z - 0.1],
      [disc(x, y, r * 1.3, n, sy), z + 0.05],
      [disc(x, y, r, n, sy), z + 0.02],
    ],
    [0, 1],
    2,
  );
}

const inset = (poly: Point[], k: number) => {
  const cx = poly.reduce((a, p) => a + p[0], 0) / poly.length,
    cy = poly.reduce((a, p) => a + p[1], 0) / poly.length;
  return poly.map(([x, y]): Point => [cx + (x - cx) * k, cy + (y - cy) * k]);
};

/** A wing: thin convex plate whose whole bevelled rim is lit. */
const wing = (
  h: Hull,
  poly: Point[],
  z: (x: number, y: number) => number,
  rim = 0.72,
  thick = 0.1,
) =>
  h.loft(
    [
      [inset(poly, 0.9), (x, y) => z(x, y) - thick * 2],
      [poly, z],
      [inset(poly, rim), (x, y) => z(x, y) + thick],
    ],
    [0, 1],
    0,
  );

/** Talon: two tall blade wings on thin struts, a ball cockpit between them, sky in the gaps. */
function talon() {
  const h = new Hull();
  const flat = () => 0;
  h.mirror((m) => {
    wing(
      h,
      m([
        [0.5, -0.27],
        [0.5, 0.27],
        [0.41, 0.5],
        [0.33, 0.24],
        [0.33, -0.24],
        [0.41, -0.5],
      ]),
      flat,
      0.62,
    );
    h.loft(
      [
        [
          m([
            [0.36, -0.05],
            [0.36, 0.05],
            [0.14, 0.08],
            [0.14, -0.08],
          ]),
          -0.22,
        ],
        [
          m([
            [0.36, -0.025],
            [0.36, 0.025],
            [0.14, 0.05],
            [0.14, -0.05],
          ]),
          0.02,
        ],
      ],
      [0],
      0,
    );
  });
  h.loft(
    [
      [disc(0, 0, 0.1), -0.62],
      [disc(0, 0, 0.215), -0.16],
      [disc(0, 0, 0.215), 0.06],
      [disc(0, 0, 0.14), 0.24],
    ],
    [1, 0, 0],
    0,
  );
  eye(h, 0.02, -0.06, 0.085, 0.24);
  return h;
}

/** Raptor: four blades raked forward into an X, tips reaching for the corners. */
function raptor() {
  const h = new Hull();
  const rake = (x: number, y: number) =>
    Math.min(0, (Math.max(Math.abs(x), Math.abs(y)) - 0.5) * 1.1); // tips lead, roots trail
  h.mirror((m) => {
    wing(
      h,
      m([
        [0.15, 0.03],
        [0.5, 0.37],
        [0.5, 0.5],
        [0.4, 0.5],
        [0.03, 0.17],
      ]),
      rake,
      0.6,
    );
    wing(
      h,
      m([
        [0.03, -0.17],
        [0.4, -0.5],
        [0.5, -0.5],
        [0.5, -0.37],
        [0.15, -0.03],
      ]),
      rake,
      0.6,
    );
  });
  h.loft(
    [
      [disc(0, 0, 0.07, 6), -0.95],
      [disc(0, 0, 0.15, 6, 1.35), -0.4],
      [disc(0, 0, 0.12, 6, 1.35), 0.05],
      [disc(0, 0.01, 0.05, 6, 1.3), 0.38],
    ],
    [1, 0, 0],
    0,
  );
  eye(h, 0, -0.13, 0.06, 0.12, 6);
  return h;
}

/** Crescent: a scythe-shaped wing, thick at the crown, horns down, open notch between them. */
function crescent() {
  const h = new Hull();
  const END = (150 * Math.PI) / 180,
    STEPS = 10; // 15 degrees each, so one rib lands exactly on the widest point
  const rib = (side: number, k: number) => {
    const a = END * k;
    const ox = Math.sin(a) * 0.5 * side,
      oy = Math.cos(a) * 0.5 * (a > Math.PI / 2 ? 1 / 0.8660254 : 1);
    const t = 0.6 * (1 - k ** 1.6) + 0.015;
    const on = (f: number, z: number): Vec3 => [ox * (1 - t * f), oy * (1 - t * f), z];
    const lift = 0.16 * (1 - k * 0.8);
    return [on(0, 0), on(0.24, lift), on(0.76, lift), on(1, 0), on(0.5, -0.45 * (1 - k * 0.7))];
  };
  const mats = [1, 0, 1, 0, 0]; // lit leading and trailing edges, dark plate between
  for (const side of [1, -1])
    for (let s = 0; s < STEPS; s++) {
      if (s === 0) h.parts++;
      const A = rib(side, s / STEPS),
        B = rib(side, (s + 1) / STEPS);
      for (let e = 0; e < 5; e++) {
        const f = (e + 1) % 5;
        const q = side > 0 ? [A[e], A[f], B[f], B[e]] : [A[e], B[e], B[f], A[f]];
        h.tri(q[0], q[1], q[2], mats[e]);
        h.tri(q[0], q[2], q[3], mats[e]);
      }
    }
  // cockpit dart hangs from the crown into the notch
  h.loft(
    [
      [plate(0, 0.16, 0.06, 0.1, 0.03), -0.6],
      [plate(0, 0.12, 0.12, 0.23, 0.07), -0.05],
      [plate(0, 0.12, 0.09, 0.18, 0.05), 0.2],
    ],
    [1, 0],
    0,
  );
  eye(h, 0.01, -0.02, 0.06, 0.24, 6);
  return h;
}

/** Carrier for the space bar: bow command block, gun decks and wingtip nacelles. */
function carrier() {
  const h = new Hull();
  const L = CARRIER_HALF;
  h.loft(
    [
      [plate(0, 0, L * 0.62, 0.2, 0.1), -1.6],
      [plate(0, 0, L - 0.2, 0.36, 0.16), -0.2],
      [plate(0, 0, L - 0.22, 0.4, 0.18), 0],
      [plate(0, 0, L - 0.42, 0.24, 0.1), 0.18],
    ],
    [0, 1, 3],
    0,
  );
  // keel light runs the length of the ship
  h.loft(
    [
      [plate(0, -0.05, L - 0.7, 0.05, 0.02), 0.16],
      [plate(0, -0.05, L - 0.74, 0.026, 0.012), 0.24],
    ],
    [0],
    1,
  );
  // command block
  h.loft(
    [
      [plate(0, 0, 0.72, 0.5, 0.14), -0.3],
      [plate(0, 0, 0.7, 0.5, 0.14), 0],
      [plate(0, 0.02, 0.5, 0.36, 0.12), 0.42],
    ],
    [0, 0],
    0,
  );
  h.loft(
    [
      [plate(0, -0.08, 0.36, 0.12, 0.05), 0.4],
      [plate(0, -0.08, 0.33, 0.09, 0.04), 0.5],
      [plate(0, -0.08, 0.27, 0.045, 0.02), 0.46],
    ],
    [0, 1],
    2,
  );
  h.mirror((m) => {
    // nacelle
    h.loft(
      [
        [m(plate(L - 0.26, 0, 0.18, 0.4, 0.12)), -0.9],
        [m(plate(L - 0.24, 0, 0.24, 0.5, 0.12)), 0],
        [m(plate(L - 0.26, 0, 0.18, 0.4, 0.1)), 0.2],
      ],
      [0, 1],
      0,
    );
    h.loft(
      [
        [m(disc(L - 0.28, 0, 0.15, 8)), 0.18],
        [m(disc(L - 0.28, 0, 0.12, 8)), 0.27],
        [m(disc(L - 0.28, 0, 0.075, 8)), 0.22],
      ],
      [0, 1],
      2,
    );
    // gun decks
    for (const x of [1.18, 2.02]) {
      h.loft(
        [
          [m(plate(x, 0.04, 0.32, 0.42, 0.12)), -0.1],
          [m(plate(x, 0.04, 0.3, 0.4, 0.12)), 0.1],
          [m(plate(x, 0.08, 0.2, 0.24, 0.08)), 0.32],
        ],
        [0, 0],
        0,
      );
      h.loft(
        [
          [m(plate(x, -0.2, 0.18, 0.05, 0.02)), 0.1],
          [m(plate(x, -0.2, 0.15, 0.03, 0.01)), 0.28],
        ],
        [0],
        1,
      );
    }
  });
  return h;
}

/** Each ship whole and, as `wreck`, in pieces. A wreck is in key heights both ways, not stretched to its key. */
export function buildHulls(): { small: HullShapes[]; wide: HullShapes } {
  const both = (h: Hull, limit: number, scaleX?: number) => {
    const wreck = h.wreck(limit);
    return { whole: h.geometry(scaleX), wreck };
  };
  return {
    small: [talon(), raptor(), crescent()].map((h) => both(h, 0.7)),
    wide: both(carrier(), 1.15, 0.5 / CARRIER_HALF),
  };
}
