import * as THREE from 'three';
import { KEYS, type Layout } from '../layout.ts';
import type { ShaderOf, Value } from '../world/types.ts';
import { createHands, type HandsFrame } from './hands.ts';

type KeyUniforms = {
  uAtlas: Value<THREE.CanvasTexture | null>;
  uTime: Value;
  uBoot: Value;
  uDim: Value;
  uPower: Value;
  uMid: Value;
};

/** How keys are marked on the results: by key code, a colour and its strength from 0 to 1. */
export type Heat = Record<string, [color: number, strength: number] | undefined>;

/** What the keyboard is asked to show: see `update`. */
export interface KeyboardFrame {
  targetCode?: string | null;
  nearCode?: string | null;
  nearness?: number;
  boot?: number;
  dim?: number;
  power?: number;
  hands?: HandsFrame;
}

// The holographic keyboard. Drawn in its own canvas above the world at full pixel
// density, so bloom never touches the legends. 1 unit = 1 CSS px, y down.

const PAD = 14; // px of room around each cap for its glow

const vert = /* glsl */ `
attribute vec4 aRect; attribute vec3 aColor; attribute vec4 aUv; attribute vec4 aState; attribute vec4 aHeat;
varying vec2 vP; varying vec2 vHalf; varying vec3 vColor; varying vec4 vUv4; varying vec4 vState; varying vec4 vHeat; varying vec2 vScreen; varying float vPower; uniform float uPower;
void main() {
  // failing, the weakest keys drop out first; at full power every key is whole
  vPower = uPower * step(fract(sin(dot(aUv.xy, vec2(41.3, 289.1))) * 43758.5453) * .6, uPower);
  vec2 size = aRect.zw + ${(PAD * 2).toFixed(1)};
  vP = position.xy * size; vHalf = aRect.zw * .5;
  vColor = aColor; vUv4 = aUv; vState = aState; vHeat = aHeat;
  vec2 p = aRect.xy + vP; vScreen = p;
  gl_Position = projectionMatrix * vec4(p, 0., 1.);
}`;

// aState: x press flash, y target (in range), z approach (next up), w wrong-key flash
const frag = /* glsl */ `
precision highp float;
uniform sampler2D uAtlas; uniform float uTime, uBoot, uDim, uMid;
varying vec2 vP; varying vec2 vHalf; varying vec3 vColor; varying vec4 vUv4; varying vec4 vState; varying vec4 vHeat; varying vec2 vScreen; varying float vPower;
float box(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.)) + min(max(q.x, q.y), 0.) - r; }
void main() {
  float d = box(vP, vHalf, 5.);
  float aa = .75;
  float inside = 1. - smoothstep(-aa, aa, d);
  float press = vState.x, target = vState.y, near = vState.z, err = vState.w;
  vec3 hue = mix(vColor, vec3(1., .08, .12), smoothstep(0., .1, err)); // stays red while it fades: a half-red key reads as another finger
  hue = mix(hue, vHeat.rgb, step(.01, vHeat.a));

  float line = 1. - smoothstep(.55, 1.55, abs(d + 1.));
  float edge = line * (.30 + .42 * near + 1. * max(target, max(press, err)) + .4 * vHeat.a);

  // At rest a key is an outline and a letter, so the ships behind it are the brightest thing there.
  // glass: just enough to settle the city behind the legends, clear once a ship sits behind it
  float glass = inside * mix(mix(.20, .85, smoothstep(0., .3, err)), .08, target);
  vec3 col = vec3(.016, .021, .030) * glass;
  float a = glass;

  float fill = inside * (.022 + .10 * near * (1. - target) + .10 * press + .5 * err + .42 * vHeat.a);
  col += hue * fill; a += fill * .5;

  col += hue * edge; a += edge * .8;

  float glow = exp(-max(d, 0.) * .32) * (1. - inside) * (.015 + .16 * near + .55 * target + .6 * press + .9 * err);
  col += hue * glow; a += glow * .3;

  // lock-on brackets hug the outside of the cap so they never hide the ship
  if (target > .01) {
    float o = 4.5 + 5. * (1. - target) + .8 * sin(uTime * 7.);
    float ring = 1. - smoothstep(.7, 1.6, abs(box(vP, vHalf + o, 7.)));
    vec2 q = abs(vP) - (vHalf + o - 11.);
    ring *= step(0., min(q.x, q.y));
    col += vec3(1.) * ring * target; a += ring * target;
  }

  // legend: r = glyph, g = soft dark halo that keeps it readable on a ship
  vec2 uv = (vP / (vHalf * 2.) + .5);
  if (uv.x > 0. && uv.x < 1. && uv.y > 0. && uv.y < 1.) {
    vec4 g = texture2D(uAtlas, mix(vUv4.xy, vUv4.zw, uv));
    float halo = g.g * (.22 + .7 * target);
    col = mix(col, vec3(0.), halo); a = mix(a, 1., halo * .8);
    float lift = max(max(target, near), max(press, max(err, step(.01, vHeat.a))));
    float ink = g.r * mix(.66, 1., lift);
    vec3 inkCol = mix(mix(hue, vec3(1.), .55), vec3(1.), max(target, press));
    col = mix(col, inkCol, ink); a = max(a, ink);
  }

  float boot = smoothstep(0., .25, uBoot * 1.6 - abs(vScreen.x - uMid) / uMid);
  gl_FragColor = vec4(col, clamp(a, 0., 1.)) * boot * uDim * vPower;
}`;

export async function createKeyboardHud({ canvas }: { canvas: HTMLCanvasElement }) {
  const font = '"Saira"';
  const symbols = '"Geist Mono"'; // clearer brackets and asterisk at this size
  await Promise.all([
    document.fonts.load(`500 20px ${font}`),
    document.fonts.load(`500 12px ${font}`),
    document.fonts.load(`20px ${symbols}`),
  ]).catch(() => {});

  const renderer = new THREE.WebGLRenderer({
    canvas,
    alpha: true,
    antialias: false,
    premultipliedAlpha: true,
  });
  renderer.setClearColor(0, 0);
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace; // colours here are authored as display values
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(0, 1, 0, 1, -1, 1);

  const n = KEYS.length;
  const geo = new THREE.InstancedBufferGeometry();
  const quad = new THREE.PlaneGeometry(1, 1);
  geo.index = quad.index;
  geo.setAttribute('position', quad.attributes.position);
  geo.instanceCount = n;
  const attr = (name: string, size: number) => {
    const a = new THREE.InstancedBufferAttribute(new Float32Array(n * size), size);
    geo.setAttribute(name, a);
    return a;
  };
  const rect = attr('aRect', 4),
    color = attr('aColor', 3),
    uv = attr('aUv', 4),
    state = attr('aState', 4),
    heat = attr('aHeat', 4);
  const c = new THREE.Color();
  KEYS.forEach((k, i) => {
    c.setHex(k.color, THREE.LinearSRGBColorSpace);
    color.setXYZ(i, c.r, c.g, c.b);
  });

  const atlasCanvas = document.createElement('canvas');
  let atlas: THREE.CanvasTexture | null = null;
  const mat = new THREE.ShaderMaterial({
    vertexShader: vert,
    fragmentShader: frag,
    transparent: true,
    depthTest: false,
    side: THREE.DoubleSide,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    uniforms: {
      uAtlas: { value: null },
      uTime: { value: 0 },
      uBoot: { value: 0 },
      uDim: { value: 1 },
      uPower: { value: 1 },
      uMid: { value: 1 },
    } satisfies KeyUniforms,
  }) as ShaderOf<KeyUniforms>;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  scene.add(mesh);
  const hands = createHands();
  scene.add(hands.group);

  const live = KEYS.map(() => ({ press: 0, target: 0, near: 0, err: 0 }));
  const index: Record<string, number | undefined> = Object.fromEntries(
    KEYS.map((k, i): [string, number] => [k.code, i]),
  );

  function drawAtlas(layout: Layout, dpr: number) {
    const { left, top, w, h } = layout.board;
    atlasCanvas.width = Math.ceil(w * dpr);
    atlasCanvas.height = Math.ceil(h * dpr);
    const g = atlasCanvas.getContext('2d') as CanvasRenderingContext2D;
    g.setTransform(dpr, 0, 0, dpr, -left * dpr, -top * dpr);
    g.fillStyle = '#000';
    g.fillRect(left, top, w, h);
    g.globalCompositeOperation = 'lighter';
    g.textBaseline = 'middle';
    const u = layout.u;
    const glyph = (
      text: string,
      x: number,
      y: number,
      size: number,
      align: CanvasTextAlign,
      weight = 500,
      face = font,
    ) => {
      g.font = `${weight} ${size}px ${face}`;
      g.textAlign = align;
      g.lineJoin = 'round';
      g.lineWidth = Math.max(size * 0.24, u * 0.1);
      g.strokeStyle = '#0f0';
      g.strokeText(text, x, y);
      g.fillStyle = '#f00';
      g.fillText(text, x, y);
    };
    for (const k of KEYS) {
      const r = layout.rects[k.code];
      if (k.label.length > 1) {
        glyph(k.label, r.left + u * 0.14, r.top + r.h - u * 0.2, Math.max(8, u * 0.2), 'left', 500);
      } else if (k.shifted) {
        const digit = k.row < 2; // tall glyphs need the smaller size to clear the one above
        glyph(k.shifted, r.left + u * 0.15, r.top + u * 0.27, u * 0.33, 'left', 400, symbols);
        glyph(
          k.label,
          r.left + u * 0.16,
          r.top + u * (digit ? 0.66 : 0.64),
          u * (digit ? 0.36 : 0.46),
          'left',
          digit ? 500 : 600,
        );
      } else if (k.label) {
        glyph(k.label, r.left + u * 0.16, r.top + u * 0.34, u * 0.42, 'left');
      }
      // homing bars, same place as on a real board
      if (k.code === 'KeyF' || k.code === 'KeyJ') {
        g.fillStyle = '#f00';
        g.fillRect(r.cx - u * 0.14, r.top + r.h - u * 0.13, u * 0.28, Math.max(1.5, u * 0.035));
      }
    }
    atlas?.dispose();
    atlas = new THREE.CanvasTexture(atlasCanvas);
    atlas.flipY = false;
    atlas.generateMipmaps = false;
    atlas.minFilter = THREE.LinearFilter;
    mat.uniforms.uAtlas.value = atlas;
    KEYS.forEach((k, i) => {
      const r = layout.rects[k.code];
      uv.setXYZW(
        i,
        (r.left - left) / w,
        (r.top - top) / h,
        (r.left + r.w - left) / w,
        (r.top + r.h - top) / h,
      );
    });
    uv.needsUpdate = true;
  }

  const hud = {
    renderer,
    hands,
    resize(layout: Layout) {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      renderer.setPixelRatio(dpr);
      renderer.setSize(layout.width, layout.height, false);
      camera.right = layout.width;
      camera.bottom = layout.height;
      camera.updateProjectionMatrix();
      mat.uniforms.uMid.value = layout.width / 2;
      KEYS.forEach((k, i) => {
        const r = layout.rects[k.code];
        rect.setXYZW(i, r.cx, r.cy, r.w, r.h);
      });
      rect.needsUpdate = true;
      drawAtlas(layout, dpr);
      hands.resize(layout);
    },
    press(code: string) {
      // a code off the board has no index, and so no key
      const l = live[index[code] as number] as (typeof live)[number] | undefined;
      if (l) l.press = 1;
    },
    wrong(code: string) {
      const l = live[index[code] as number] as (typeof live)[number] | undefined;
      if (l) l.err = 1;
    },
    /** map of code -> [cssColorHex, strength 0..1], or null to clear */
    setHeat(map: Heat | null) {
      KEYS.forEach((k, i) => {
        const h = map?.[k.code];
        if (h) {
          c.setHex(h[0], THREE.LinearSRGBColorSpace);
          heat.setXYZW(i, c.r, c.g, c.b, h[1]);
        } else heat.setXYZW(i, 0, 0, 0, 0);
      });
      heat.needsUpdate = true;
    },
    /** power: 1 lit, 0 gone. targetCode: key whose ship is in range. nearCode: key of the ship on its way in. */
    update(
      dt: number,
      t: number,
      {
        targetCode = null,
        nearCode = null,
        nearness = 0,
        boot = 1,
        dim = 1,
        power = 1,
        hands: pose = {},
      }: KeyboardFrame,
    ) {
      live.forEach((l, i) => {
        const code = KEYS[i].code;
        l.press = Math.max(0, l.press - dt / 0.16);
        l.err = Math.max(0, l.err - dt / 0.35);
        l.target =
          code === targetCode
            ? Math.min(1, l.target + dt / 0.05)
            : Math.max(0, l.target - dt / 0.07);
        const near = code === nearCode ? nearness : 0;
        l.near += (near - l.near) * Math.min(1, dt * 24);
        state.setXYZW(i, l.press * l.press, l.target, l.near, l.err);
      });
      state.needsUpdate = true;
      mat.uniforms.uTime.value = t;
      mat.uniforms.uBoot.value = boot;
      mat.uniforms.uDim.value = dim;
      mat.uniforms.uPower.value = power;
      mesh.visible = power > 0;
      hands.update(dt, { nearness, ...pose, show: (pose.show ?? 1) * boot * boot * dim });
      renderer.render(scene, camera);
    },
  };
  return hud;
}
