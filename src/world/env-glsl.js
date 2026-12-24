// Shared by every scenery shader. All colours are linear; the composer tone-maps.

/** Distance haze is the sky evaluated behind the fragment, so far scenery dissolves without a seam. */
export const COMMON = /* glsl */ `
precision highp float;
uniform float uAspect, uTime, uSpeed, uHeat, uDawn;
varying vec4 vClip;

float hash1(float n) { return fract(sin(n * 91.3458) * 47453.5453); }
float hash2(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(hash2(i), hash2(i + vec2(1, 0)), f.x), mix(hash2(i + vec2(0, 1)), hash2(i + vec2(1, 1)), f.x), f.y);
}

/** Screen position with the vanishing point at 0,0 and the top edge at y = 1. */
vec2 screenPos() { return vClip.xy / vClip.w * vec2(uAspect, 1.); }

/** Keeps everything behind the keyboard and around the tiny far ships quiet. */
float quiet(vec2 q) {
  float low = mix(.26, 1., smoothstep(-.10, .20, q.y));
  float side = .62 * smoothstep(uAspect * .74, uAspect * .98, abs(q.x));
  return max(low, side);
}

vec3 haze(vec2 q) {
  float r = length(q * vec2(.72, 1.));
  vec3 c = mix(vec3(.0065, .0055, .024), vec3(.034, .012, .082), exp(-r * 2.1));
  // city glow over the end of the street, sitting mostly above the vanishing point
  vec2 g = q - vec2(0., .035);
  float glow = exp(-dot(g * vec2(1.5, 2.6), g * vec2(1.5, 2.6)) * 5.);
  c += vec3(.165, .022, .150) * glow * mix(.45, 1., smoothstep(-.09, .07, q.y)) * (.85 + .55 * uHeat);
  c += vec3(.012, .016, .070) * exp(-abs(q.y - .12) * 4.5);
  // dawn
  float up = max(q.y, 0.);
  vec3 d = mix(vec3(.62, .22, .10), vec3(.26, .06, .20), smoothstep(0., .5, up));
  d = mix(d, vec3(.05, .045, .17), smoothstep(.35, 1.1, up));
  d += vec3(.75, .32, .12) * exp(-r * r * 9.);
  d *= mix(.34, 1., smoothstep(-.30, .08, q.y));
  return mix(c, d, uDawn * .9);
}
`;

export const CLIP = /* glsl */ `vClip = gl_Position;`;
