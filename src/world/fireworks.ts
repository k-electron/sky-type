import * as THREE from 'three';
import type { Ascent } from '../ascent.ts';
import { FINGER_COLORS } from '../layout.ts';
import { Pool } from './pool.ts';

// The fireworks at the end, hung in the sky ahead so that the ship flies through them. Everything is
// in view space: a shell stays where it burst while the ship closes on it, by the distance travelled
// since. The GPU works out every spark from its age, as in weapons.ts.

const GLOWS = 24,
  SPARKS = 3000;
const NEAR = 9; // sparks are gone before they reach the cockpit
const { pinky, ring, middle, index, thumb } = FINGER_COLORS,
  PALE = 0xffe2b0;

type Shell = [
  time: number, // seconds after the last shot
  x: number,
  y: number,
  ahead: number, // how far ahead
  radius: number,
  // hoop: square to our path, to fly through. willow: slow, falling. double: a ball in a ball.
  ...burst:
    | [kind: 'ball' | 'hoop' | 'willow', hue: number]
    | [kind: 'double', hue: number, inner: number],
];

/** A shell going off: where to hear it from, and how big it is. */
export interface Burst {
  pan: number;
  size: number;
}

const SHOW: Shell[] = [
  [0.75, -46, 34, 330, 50, 'ball', index],
  [1.0, 58, 52, 340, 54, 'ball', pinky],
  [1.3, -14, 60, 330, 58, 'double', middle, thumb],
  [1.65, 36, 18, 330, 52, 'ball', ring],
  [1.95, -40, 6, 320, 56, 'ball', thumb],
  [2.25, 0, 0, 330, 40, 'hoop', index],
  [2.6, 30, -22, 330, 62, 'double', pinky, PALE],
  [2.95, -34, 24, 330, 60, 'ball', middle],
  [3.25, 0, 0, 320, 42, 'hoop', pinky],
  [3.5, 44, 20, 310, 64, 'willow', PALE],
  [3.75, -30, -20, 300, 62, 'double', index, middle],
  [4.05, 0, 0, 290, 44, 'hoop', ring],
  [4.3, -46, 30, 270, 62, 'ball', pinky],
  [4.55, 40, -8, 260, 60, 'double', thumb, index],
  [4.85, 4, 22, 250, 74, 'willow', PALE],
  [5.15, -62, 40, 260, 52, 'ball', index],
  [5.4, 66, 34, 260, 54, 'ball', middle],
];

const PLACE = /* glsl */ `
uniform float uNow, uTravel, uPitch, uRate;
/** A point of the sky at birth, brought closer by our flight and turned as the nose moves. */
vec3 seen(vec3 p, vec2 born, float back) { // born: distance travelled and pitch at birth
  p.z += uTravel - uRate * back - born.x;
  float a = born.y - uPitch, c = cos(a), s = sin(a);
  return vec3(p.x, c * p.y - s * p.z, s * p.y + c * p.z);
}`;

const sparkVert = /* glsl */ `
attribute vec3 aAt, aOut; attribute vec4 aHue, aLife; attribute vec4 aSky; // life: born, seconds, width, drag. sky: travel, pitch, fall, seed
varying vec3 vCol; varying vec2 vUv;
${PLACE}
vec3 at(float s) { return aAt + aOut * (1. - exp(-aLife.w * s)) + vec3(0., -aSky.z * s * s, 0.); }
void main() {
  float s = uNow - aLife.x, k = s / aLife.y;
  gl_Position = vec4(2., 2., 2., 1.);
  if (k < 0. || k >= 1.) return;
  float back = min(s, .05 + .10 * k);
  vec3 head = seen(at(s), aSky.xy, 0.), tail = seen(at(s - back), aSky.xy, back);
  if (head.z > -${NEAR.toFixed(1)}) return;
  float along = position.y + .5, side = position.x * 2.;
  vec4 a = projectionMatrix * vec4(tail, 1.), b = projectionMatrix * vec4(head, 1.), c = mix(a, b, along);
  float aspect = projectionMatrix[1][1] / projectionMatrix[0][0];
  vec2 d = (b.xy / b.w - a.xy / a.w) * vec2(aspect, 1.);
  d = length(d) > 1e-5 ? normalize(d) : vec2(0., 1.);
  float wide = clamp(aLife.z * projectionMatrix[1][1] / c.w, .0016, .0070) * mix(.25, 1., along);
  c.xy += vec2(-d.y / aspect, d.x) * side * wide * c.w;
  vUv = vec2(side, along);
  // white at the burst, then its own colour, then a few glimmers as it dies
  float glint = mix(1., step(.45, fract(sin(aSky.w * 91.7 + floor(uNow * 14.) * 7.1) * 4375.5)), smoothstep(.62, .85, k));
  vCol = mix(aHue.rgb, vec3(1.), exp(-s * 5.) * .75) * (1. - k * k) * glint * aHue.a * smoothstep(${NEAR.toFixed(1)}, 34., -head.z);
  gl_Position = c;
}`;
const sparkFrag = /* glsl */ `
varying vec3 vCol; varying vec2 vUv;
void main() { gl_FragColor = vec4(vCol * max(0., 1. - vUv.x * vUv.x) * vUv.y * vUv.y, 1.); }`;

// the flash of a shell, and the light it leaves in its own smoke
const glowVert = /* glsl */ `
attribute vec3 aAt; attribute vec4 aHue, aLife, aSky; // life: born, seconds, radius
varying vec2 vP; varying vec4 vHue; varying float vAge;
${PLACE}
void main() {
  vAge = (uNow - aLife.x) / aLife.y; vHue = aHue; vP = position.xy * 2.;
  vec3 c = seen(aAt, aSky.xy, 0.);
  gl_Position = vAge < 0. || vAge >= 1. || c.z > -40. ? vec4(2., 2., 2., 1.) : projectionMatrix * vec4(c + vec3(vP * aLife.z, 0.), 1.);
  vHue.a = smoothstep(40., 130., -c.z);
}`;
const glowFrag = /* glsl */ `
varying vec2 vP; varying vec4 vHue; varying float vAge;
void main() {
  float r = length(vP), left = clamp(1. - vAge, 0., 1.), edge = max(0., 1. - r);
  float flash = exp(-r * r * 60.) * exp(-vAge * 14.) * 1.6, smoke = edge * edge * left * left * .16;
  gl_FragColor = vec4((mix(vHue.rgb, vec3(1.), .5) * flash + vHue.rgb * smoke) * vHue.a, 1.);
}`;

/** onBurst: a shell has gone off. */
export function createFireworks({
  scene,
  onBurst = () => {},
}: {
  scene: THREE.Object3D;
  onBurst?: (burst: Burst) => void;
}) {
  const u = {
    uNow: { value: 0 },
    uTravel: { value: 0 },
    uPitch: { value: 0 },
    uRate: { value: 0 },
  };
  const mat = (vertexShader: string, fragmentShader: string) =>
    new THREE.ShaderMaterial({
      vertexShader,
      fragmentShader,
      uniforms: u,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
  const quad = new THREE.PlaneGeometry(1, 1);
  const glows = new Pool(
    scene,
    quad,
    GLOWS,
    { aAt: 3, aHue: 4, aLife: 4, aSky: 4 },
    mat(glowVert, glowFrag),
    8,
  );
  const sparks = new Pool(
    scene,
    quad,
    SPARKS,
    { aAt: 3, aOut: 3, aHue: 4, aLife: 4, aSky: 4 },
    mat(sparkVert, sparkFrag),
    9,
  );
  const c = new THREE.Color();
  let now = 0,
    next = SHOW.length,
    travel = 0,
    pitch = 0;

  function spark(
    x: number,
    y: number,
    z: number,
    ox: number,
    oy: number,
    oz: number,
    hue: number,
    bright: number,
    life: number,
    wide: number,
    drag: number,
    fall: number,
  ) {
    const i = sparks.take(now + life),
      a = sparks.a;
    c.setHex(hue);
    a.aAt.setXYZ(i, x, y, z);
    a.aOut.setXYZ(i, ox, oy, oz);
    a.aHue.setXYZW(i, c.r, c.g, c.b, bright);
    a.aLife.setXYZW(i, now, life, wide, drag);
    a.aSky.setXYZW(i, travel, pitch, fall, Math.random());
  }

  function shell([, x, y, ahead, size, kind, hue, second]: Shell, calm?: boolean) {
    const z = -ahead,
      few = calm ? 0.45 : 1;
    if (calm) {
      const away = Math.hypot(x, y) || 1;
      x += ((x || 1) / away) * 70;
      y += 20;
    } // to the sides, not over us
    const i = glows.take(now + 1.5);
    c.setHex(hue);
    glows.a.aAt.setXYZ(i, x, y, z);
    glows.a.aHue.setXYZW(i, c.r, c.g, c.b, 1);
    glows.a.aLife.setXYZW(i, now, 1.5, size * 1.7, 0);
    glows.a.aSky.setXYZW(i, travel, pitch, 0, 0);
    const ball = (
      count: number,
      r: number,
      color: number,
      life: number,
      drag: number,
      fall: number,
    ) => {
      for (let k = 0; k < count * few; k++) {
        // evenly over a sphere, a little ragged
        const h = 1 - (2 * (k + 0.5)) / (count * few),
          a = k * 2.39996 + Math.random() * 0.25,
          f = Math.sqrt(1 - h * h),
          v = r * (0.9 + 0.16 * Math.random());
        spark(
          x,
          y,
          z,
          Math.cos(a) * f * v,
          h * v,
          Math.sin(a) * f * v,
          color,
          1.5,
          life * (0.75 + 0.35 * Math.random()),
          0.34,
          drag,
          fall,
        );
      }
    };
    if (kind === 'hoop') {
      const count = 96 * few;
      for (let k = 0; k < count; k++) {
        const a = (k / count) * Math.PI * 2,
          v = size * (0.97 + 0.06 * Math.random());
        spark(
          x,
          y,
          z,
          Math.cos(a) * v,
          Math.sin(a) * v,
          (Math.random() - 0.5) * 5,
          hue,
          1.7,
          2.3,
          0.42,
          2.6,
          0,
        );
      }
    } else if (kind === 'willow') ball(150, size, hue, 2.7, 1.5, 5);
    else {
      ball(kind === 'double' ? 130 : 160, size, hue, 2.2, 2.4, 2.2);
      if (kind === 'double') ball(60, size * 0.5, second as number, 1.9, 2.4, 2.2);
    }
    onBurst({ pan: Math.max(-1, Math.min(1, x / 60)), size: size / 60 });
  }

  /** The climb of a shell from the city, for the first few, while there is still a city to see. */
  const rocket = ([, x, y, ahead]: Shell) => {
    const rise = 120,
      up = 0.5;
    spark(x, y - rise, -ahead + 115, 0, rise / (1 - Math.exp(-1.1)), 0, PALE, 0.9, up, 0.5, 2.2, 0);
  };
  let lit = SHOW.length;

  return {
    start() {
      next = lit = 0;
    },
    /** No sparks left, as if long ago. */
    clear() {
      next = lit = SHOW.length;
      now += 100;
      sparks.until = glows.until = 0;
    },
    update(dt: number, ascent: Ascent, calm?: boolean) {
      now += dt;
      u.uRate.value = dt > 0 ? (ascent.travel - travel) / dt : u.uRate.value;
      travel = u.uTravel.value = ascent.travel;
      pitch = u.uPitch.value = ascent.pitch;
      u.uNow.value = now;
      while (lit < 4 && ascent.t >= SHOW[lit][0] - 0.5) rocket(SHOW[lit++]);
      while (next < SHOW.length && ascent.t >= SHOW[next][0]) shell(SHOW[next++], calm);
      glows.flush(now);
      sparks.flush(now);
    },
    resize() {},
  };
}
