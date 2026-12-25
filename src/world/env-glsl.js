// Shared by every scenery shader. All colours are linear; the composer tone-maps.

/** Distance haze is the sky evaluated behind the fragment, so far scenery dissolves without a seam. */
export const COMMON = /* glsl */ `
float fall(float a, float b, float x) { return 1. - smoothstep(a, b, x); } // 1 to 0; smoothstep itself needs a < b
precision highp float;
uniform float uAspect, uAxis, uTime, uSpeed, uHeat, uDawn, uLift;
uniform vec3 uEcho; // light left in the mist by the last hits
varying vec4 vClip;
const vec2 SUN = vec2(0., .21);

float hash1(float n) { return fract(sin(n * 91.3458) * 47453.5453); }
float hash2(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(hash2(i), hash2(i + vec2(1, 0)), f.x), mix(hash2(i + vec2(0, 1)), hash2(i + vec2(1, 1)), f.x), f.y);
}

/** Screen position with the vanishing point at 0,0, in half screen heights. uAxis is where that point sits in clip space. */
vec2 aheadPos() { return (vClip.xy / vClip.w - vec2(0., uAxis)) * vec2(uAspect, 1.); }
/** The same with the horizon at y = 0. The two part when the nose lifts: uLift is how far the horizon has dropped. */
vec2 screenPos() { return aheadPos() + vec2(0., uLift); }

/** Keeps everything behind the keyboard and around the tiny far ships quiet. */
float quiet(vec2 q) {
  float low = mix(.26, 1., smoothstep(-.62, .06, q.y - uLift));
  float side = .62 * smoothstep(uAspect * .74, uAspect * .98, abs(q.x));
  return max(max(low, side), smoothstep(0., .4, uLift)); // no keyboard to protect on the way up
}

// The city is close to neutral on purpose. Saturated colour belongs to keys, ships and lasers.
const vec3 PALE = vec3(.62, .74, .86);
const vec3 WARM = vec3(.92, .76, .58);

/** Breaks up banding in the long dark gradients. */
vec3 grain(vec3 c) { return c * (1. + .10 * (hash2(gl_FragCoord.xy * .71 + fract(uTime) * 7.) - .5)); }

vec3 haze(vec2 q) {
  float r = length(q * vec2(.72, 1.));
  vec3 c = mix(vec3(.016, .018, .029), vec3(.068, .080, .114), exp(-r * 1.35));
  // light trapped in the mist at the end of the street, mostly above the vanishing point
  vec2 g = (q - vec2(0., .10)) * vec2(1.05, 1.9);
  float glow = exp(-dot(g, g) * 4.2);
  c += vec3(.180, .203, .234) * glow * mix(.22, 1., smoothstep(-.06, .16, q.y)) * (.80 + .55 * uHeat);
  c += uEcho * exp(-dot(q * vec2(.8, 1.5), q * vec2(.8, 1.5)) * 2.2) * mix(.25, 1., smoothstep(-.06, .16, q.y)) * .32;
  c += vec3(.012, .016, .021) * exp(-abs(q.y - .06) * 3.6);
  // dawn: soft gold at the sun, rose-grey above it, slate overhead and out at the sides
  vec2 sq = q - SUN;
  float far = length(sq * vec2(.72, 1.));
  vec3 d = mix(vec3(.72, .36, .17), vec3(.27, .15, .15), smoothstep(.05, .60, far));
  d = mix(d, vec3(.055, .062, .088), smoothstep(.40, 1.25, far));
  d += vec3(.42, .24, .11) * exp(-far * far * 9.);
  d *= mix(.14, 1., smoothstep(-.42, .10, q.y));
  // The sun is part of the mist, so far scenery melts into it instead of cutting it into blocks.
  float r2 = length(sq + vec2(0., .22 * (1. - uDawn)));
  d += (vec3(1.0, .72, .42) * (1. - smoothstep(.115, .175, r2)) + vec3(.55, .30, .14) * exp(-r2 * 6.)) * smoothstep(-.02, .16, q.y);
  return mix(c, d, uDawn * .9);
}
`;

export const CLIP = /* glsl */ `vClip = gl_Position;`;
