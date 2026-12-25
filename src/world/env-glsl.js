// Shared by every scenery shader. All colours are linear; the composer tone-maps.

/** Distance haze is the sky evaluated behind the fragment, so far scenery dissolves without a seam. */
export const COMMON = /* glsl */ `
float fall(float a, float b, float x) { return 1. - smoothstep(a, b, x); } // 1 to 0; smoothstep itself needs a < b
precision highp float;
uniform float uAspect, uAxis, uTime, uSpeed, uHeat, uDawn;
varying vec4 vClip;
const vec2 SUN = vec2(0., .155);

float hash1(float n) { return fract(sin(n * 91.3458) * 47453.5453); }
float hash2(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(hash2(i), hash2(i + vec2(1, 0)), f.x), mix(hash2(i + vec2(0, 1)), hash2(i + vec2(1, 1)), f.x), f.y);
}

/** Screen position with the vanishing point at 0,0, in half screen heights. uAxis is where that point sits in clip space. */
vec2 screenPos() { return (vClip.xy / vClip.w - vec2(0., uAxis)) * vec2(uAspect, 1.); }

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
  c += vec3(.165, .022, .150) * glow * mix(.20, 1., smoothstep(-.03, .10, q.y)) * (.85 + .55 * uHeat);
  c += vec3(.012, .016, .070) * exp(-abs(q.y - .12) * 4.5);
  // dawn: gold at the sun, rose above it, indigo overhead and out at the sides
  vec2 sq = q - SUN;
  float far = length(sq * vec2(.72, 1.));
  vec3 d = mix(vec3(.80, .27, .10), vec3(.34, .075, .20), smoothstep(.05, .55, far));
  d = mix(d, vec3(.055, .035, .15), smoothstep(.40, 1.25, far));
  d += vec3(.95, .42, .14) * exp(-far * far * 11.);
  d *= mix(.12, 1., smoothstep(-.42, .10, q.y));
  return mix(c, d, uDawn * .9);
}
`;

export const CLIP = /* glsl */ `vClip = gl_Position;`;
