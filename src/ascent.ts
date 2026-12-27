// The victory flight, as numbers over time: the nose lifts, the city falls away, through the cloud
// and out into space. No rendering here; the scenery, cockpit, fireworks and sound all read it.

export const RESULTS_AT = 6.2; // seconds after the last shot
export const SKIP_AFTER = 2; // Enter goes straight to the results from here on, never by accident before
export const LINGER = 0.7; // the results stay at least this long, so an Enter meant for the flight cannot throw them away

/** Where the flight stands at one moment. */
export interface Flight {
  pitch: number;
  speed: number;
  cloud: number;
  space: number;
  thrust: number;
  drift: number;
}

export interface Ascent extends Flight {
  /** Seconds since the last shot. */
  t: number;
  altitude: number;
  travel: number;
  reset(gentle?: boolean): void;
  update(dt: number): void;
  finish(): void;
}

const DEG = Math.PI / 180;
const ease = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Where the flight stands t seconds after the last shot. calm: a gentle rise for reduced motion. */
export function flightAt(t: number, calm = false): Flight {
  const up = calm ? 11 : 25,
    level = 20;
  return {
    pitch:
      DEG * (up * ease(0.35, 2.3, t) + (level - up) * ease(calm ? 2.9 : 3.5, calm ? 3.4 : 6, t)), // calm: settles inside the cloud
    speed: 430 + 520 * ease(0.4, 2, t), // units a second along the nose, in city units
    cloud: ease(2.65, 3.1, t) * (1 - ease(3.35, 4.1, t)), // 1: nothing but mist, which hides the change of sky
    space: ease(3.11, 3.34, t),
    thrust: ease(0.3, 1.4, t) * (1 - ease(3.4, 5.4, t)),
    drift: 0.12 + 0.88 * (1 - ease(4.6, 6.6, t)), // how fast the fireworks and stars go by, coasting at the end
  };
}

export function createAscent(): Ascent {
  let calm = false; // settled as the flight begins: changing it half way would jolt the nose
  const self: Ascent = {
    t: 0,
    altitude: 0,
    travel: 0,
    ...flightAt(0),
    reset(gentle = false) {
      calm = gentle;
      Object.assign(self, { t: 0, altitude: 0, travel: 0 }, flightAt(0));
    },
    update(dt) {
      self.t += dt;
      Object.assign(self, flightAt(self.t, calm));
      const lift = calm ? 120 * ease(0.35, 1.6, self.t) : 0; // with so little pitch, rise straight up as well, or the city never drops away
      self.altitude += (self.speed * Math.sin(self.pitch) + lift) * dt;
      self.travel += (calm ? 110 : 230) * self.drift * dt;
    },
    /** Straight to the end of the flight. */
    finish() {
      while (self.t < RESULTS_AT) self.update(1 / 30);
    },
  };
  return self;
}
